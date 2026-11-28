// Seamless world streaming coordinator: pure, DOM-free LRU warm-cache, velocity-weighted
// wilderness & city-gate neighbor prediction, doorway proximity prefetching, idle-scheduled
// concurrency-throttled loading with teleport cancellation, and live read-only telemetry.

export const DEFAULT_PIXEL_SIZE = 819.2;
export const DEFAULT_PREFETCH_EDGE = 300;
export const DEFAULT_DOOR_RADIUS = 18;
export const DEFAULT_MAX_CONCURRENT = 2;
export const DEFAULT_MAX_ENTRIES = 32;
export const DEFAULT_MAX_BYTES = 128 * 1024 * 1024;
export const MAP_WIDTH_PIXELS = 1000;
export const MAP_HEIGHT_PIXELS = 500;

const IDLE_FALLBACK_MS = 16;
const NAME_RE = /^[^/:#\u0000-\u001f]{1,64}$/;

function parseWildernessLocation(id) {
  const m = /^wilderness:(\d{1,4}),(\d{1,3})$/.exec(String(id ?? ''));
  if (!m) return null;
  const px = Number(m[1]), py = Number(m[2]);
  return px < MAP_WIDTH_PIXELS && py < MAP_HEIGHT_PIXELS ? { px, py } : null;
}

const wildernessLocation = (px, py) => `wilderness:${px},${py}`;

function parseTownLocation(id) {
  if (typeof id !== 'string' || id.length > 200) return null;
  const m = /^town:([^/]+)\/([^/]+)$/.exec(id);
  if (!m || !NAME_RE.test(m[1]) || !NAME_RE.test(m[2])) return null;
  return { kind: 'town', region: m[1], location: m[2] };
}

const interiorLocation = (region, location, bx, by, record) => `interior:${region}/${location}/${bx},${by}/${record}`;
const dungeonLocation = (region, location) => `dungeon:${region}/${location}`;

function makeAbortError(message = 'Streaming prefetch cancelled') {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

/** Estimate memory footprint in bytes of a cached scene, block, or buffer. */
export function estimateByteSize(value, depth = 0, seen = null) {
  if (value == null) return 0;
  if (typeof value === 'string') return value.length * 2;
  if (typeof value === 'number' || typeof value === 'boolean') return 8;
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (typeof value !== 'object') return 0;
  if (depth > 3) return 64;

  const visited = seen ?? new Set();
  if (visited.has(value)) return 0;
  visited.add(value);

  // Fast path for renderer scene meshes and town/interior/wilderness payloads.
  if (value.positions || value.atlas || value.rmb) {
    let bytes = 256;
    if (value.positions?.byteLength) bytes += value.positions.byteLength;
    if (value.uv?.byteLength) bytes += value.uv.byteLength;
    if (value.colors?.byteLength) bytes += value.colors.byteLength;
    if (value.atlas?.pixels?.byteLength) bytes += value.atlas.pixels.byteLength;
    if (value.flats?.billboards?.vertices?.byteLength) bytes += value.flats.billboards.vertices.byteLength;
    if (value.flats?.atlas?.pixels?.byteLength) bytes += value.flats.atlas.pixels.byteLength;
    if (value.bytes?.byteLength) bytes += value.bytes.byteLength;
    if (Array.isArray(value.mechanisms)) {
      for (const m of value.mechanisms) {
        if (m?.alternate?.byteLength) bytes += m.alternate.byteLength;
        if (m?.alternateUv?.byteLength) bytes += m.alternateUv.byteLength;
      }
    }
    if (value.rmb?.groundTiles?.byteLength) bytes += value.rmb.groundTiles.byteLength;
    return bytes;
  }

  if (Array.isArray(value)) {
    let bytes = 32;
    const limit = Math.min(value.length, 64);
    for (let i = 0; i < limit; i++) bytes += estimateByteSize(value[i], depth + 1, visited);
    if (value.length > limit) bytes += (value.length - limit) * 16;
    return bytes;
  }

  let bytes = 64;
  const keys = Object.keys(value);
  const limit = Math.min(keys.length, 48);
  for (let i = 0; i < limit; i++) {
    bytes += keys[i].length * 2 + estimateByteSize(value[keys[i]], depth + 1, visited);
  }
  return bytes;
}

/**
 * Bounded LRU warm-cache with entry & byte limits, pinning, and hit/miss/eviction metrics.
 */
export function createStreamCache({
  maxEntries = DEFAULT_MAX_ENTRIES,
  maxBytes = DEFAULT_MAX_BYTES,
  onEvict = null,
  now = () => (globalThis.performance?.now?.() ?? Date.now()),
} = {}) {
  const entries = new Map(); // key -> { key, value, bytes, meta, insertedAt, lastUsed }
  const pinned = new Set();
  let totalBytes = 0;
  let hits = 0;
  let misses = 0;
  let evictions = 0;

  function evictExcess(protectKey = null) {
    if (maxEntries <= 0) {
      for (const [k, entry] of [...entries]) {
        if (pinned.has(k)) continue;
        entries.delete(k);
        totalBytes = Math.max(0, totalBytes - entry.bytes);
        evictions++;
        onEvict?.(k, entry.value, entry.meta);
      }
      return;
    }
    for (const [k, entry] of [...entries]) {
      const overCount = entries.size > maxEntries;
      const overBytes = maxBytes > 0 && totalBytes > maxBytes;
      if (!overCount && !overBytes) break;
      if (k === protectKey || pinned.has(k)) continue;
      entries.delete(k);
      totalBytes = Math.max(0, totalBytes - entry.bytes);
      evictions++;
      onEvict?.(k, entry.value, entry.meta);
    }
  }

  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) {
        misses++;
        return undefined;
      }
      hits++;
      entry.lastUsed = now();
      // Refresh recency (move to MRU tail).
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },

    peek(key) {
      return entries.get(key)?.value;
    },

    has(key) {
      return entries.has(key);
    },

    set(key, value, { bytes, pinned: pinEntry, meta = null } = {}) {
      const existing = entries.get(key);
      if (existing) {
        totalBytes = Math.max(0, totalBytes - existing.bytes);
        entries.delete(key);
      }
      const size = Number.isFinite(bytes) && bytes >= 0 ? Math.trunc(bytes) : estimateByteSize(value);
      const t = now();
      const entry = { key, value, bytes: size, meta, insertedAt: t, lastUsed: t };
      if (pinEntry === true) pinned.add(key);
      else if (pinEntry === false) pinned.delete(key);

      if (maxEntries > 0) {
        entries.set(key, entry);
        totalBytes += size;
        evictExcess(key);
      } else {
        evictions++;
        onEvict?.(key, value, meta);
      }
      return value;
    },

    delete(key, { invokeEvict = false } = {}) {
      const entry = entries.get(key);
      if (!entry) return false;
      entries.delete(key);
      pinned.delete(key);
      totalBytes = Math.max(0, totalBytes - entry.bytes);
      if (invokeEvict) onEvict?.(key, entry.value, entry.meta);
      return true;
    },

    pin(key) {
      pinned.add(key);
    },

    unpin(key) {
      pinned.delete(key);
      evictExcess(null);
    },

    setPinned(keys) {
      pinned.clear();
      for (const k of keys ?? []) pinned.add(k);
      evictExcess(null);
    },

    clear({ invokeEvict = false, resetStats = false } = {}) {
      if (invokeEvict && onEvict) {
        for (const [k, entry] of entries) onEvict(k, entry.value, entry.meta);
      }
      entries.clear();
      pinned.clear();
      totalBytes = 0;
      if (resetStats) {
        hits = 0;
        misses = 0;
        evictions = 0;
      }
    },

    keys() {
      return [...entries.keys()];
    },

    get size() {
      return entries.size;
    },

    get bytes() {
      return totalBytes;
    },

    stats() {
      const total = hits + misses;
      return Object.freeze({
        hits,
        misses,
        evictions,
        cachedEntries: entries.size,
        cachedBytes: totalBytes,
        maxEntries,
        maxBytes,
        hitRate: total > 0 ? +(hits / total).toFixed(4) : 0,
      });
    },
  };
}

function resolveHeading(vx, vz, yaw, minSpeed) {
  const speed = Number.isFinite(vx) && Number.isFinite(vz) ? Math.hypot(vx, vz) : 0;
  if (speed >= minSpeed) {
    return { hx: vx / speed, hz: vz / speed, speed, hasHeading: true, source: 'velocity' };
  }
  if (Number.isFinite(yaw)) {
    // Daggerfall World convention: yaw 0 faces north (0, -1), +PI/2 faces east (+1, 0).
    return { hx: Math.sin(yaw), hz: -Math.cos(yaw), speed: 0, hasHeading: true, source: 'yaw' };
  }
  return { hx: 0, hz: 0, speed: 0, hasHeading: false, source: 'none' };
}

function classifyCone(alignment, hasHeading) {
  if (!hasHeading) return 'lateral';
  if (alignment >= 0.5) return 'forward';
  if (alignment >= -0.25) return 'lateral';
  return 'rear';
}

/**
 * Velocity- and heading-weighted predictor for wilderness neighbor cells and approaching city gates.
 * Coordinates follow client/world/exterior/frame.js: east +x, south +z, pixel centre at (0, 0).
 */
export function predictWildernessNeighbors(state = {}, options = {}) {
  const {
    pixelSize = DEFAULT_PIXEL_SIZE,
    prefetchEdge = DEFAULT_PREFETCH_EDGE,
    gateApproachRadius = 220,
    minSpeed = 0.25,
    maxResults = 8,
    includeRear = false,
  } = options;

  let px = state.px;
  let py = state.py;
  if ((!Number.isInteger(px) || !Number.isInteger(py)) && typeof state.location === 'string') {
    const parsed = parseWildernessLocation(state.location);
    if (parsed) {
      px = parsed.px;
      py = parsed.py;
    }
  }
  if (!Number.isInteger(px) || !Number.isInteger(py)) return [];

  const half = pixelSize / 2;
  const x = Number.isFinite(state.x) ? state.x : 0;
  const z = Number.isFinite(state.z) ? state.z : 0;
  const heading = resolveHeading(state.vx, state.vz, state.yaw, minSpeed);
  const velocityBoost = Math.min(1.5, heading.speed / 8);

  const candidates = [];

  // 1. Surrounding 8 wilderness neighbor pixels.
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dz === 0) continue;
      const nx = px + dx;
      const ny = py + dz;
      if (nx < 0 || ny < 0 || nx >= MAP_WIDTH_PIXELS || ny >= MAP_HEIGHT_PIXELS) continue;

      const dirLen = Math.hypot(dx, dz);
      const ux = dx / dirLen;
      const uz = dz / dirLen;
      const alignment = heading.hasHeading ? heading.hx * ux + heading.hz * uz : 0;
      const cone = classifyCone(alignment, heading.hasHeading);

      const distX = dx === 1 ? Math.max(0, half - x) : dx === -1 ? Math.max(0, half + x) : 0;
      const distZ = dz === 1 ? Math.max(0, half - z) : dz === -1 ? Math.max(0, half + z) : 0;
      const edgeDistance = Math.hypot(distX, distZ);
      const nearEdge = edgeDistance <= prefetchEdge;

      if (cone === 'rear' && !includeRear && !nearEdge) continue;

      const proximity = Math.max(0, 1 - edgeDistance / (pixelSize * 0.85));
      const edgeUrgency = nearEdge ? (1 - edgeDistance / prefetchEdge) * 28 : 0;
      const cardinalBonus = dx === 0 || dz === 0 ? 6 : 0;

      let score;
      let priority;
      if (cone === 'forward') {
        score = 100 + alignment * 48 + velocityBoost * 24 + proximity * 32 + edgeUrgency + cardinalBonus;
        priority = +(0.9 + Math.min(0.6, (alignment - 0.5) * 0.6 + proximity * 0.35 + (nearEdge ? 0.15 : 0))).toFixed(3);
      } else if (cone === 'lateral') {
        score = 40 + (alignment + 0.25) * 20 + proximity * 30 + edgeUrgency * 0.7 + cardinalBonus;
        priority = +(0.45 + Math.min(0.35, proximity * 0.25 + (nearEdge ? 0.1 : 0))).toFixed(3);
      } else {
        score = proximity * 18 + edgeUrgency * 0.5;
        priority = +(0.15 + Math.min(0.2, proximity * 0.15)).toFixed(3);
      }

      candidates.push({
        key: wildernessLocation(nx, ny),
        kind: 'wilderness',
        px: nx,
        py: ny,
        dx,
        dz,
        cone,
        alignment: +alignment.toFixed(4),
        edgeDistance: +edgeDistance.toFixed(2),
        nearEdge,
        score: +score.toFixed(3),
        priority,
      });
    }
  }

  // 2. Approaching city gate exterior cell when leaving a town boundary.
  if (state.inTown && state.townBounds) {
    const b = state.townBounds;
    const gateMargins = [
      { dx: 1, dz: 0, dist: Number.isFinite(b.maxX) ? Math.max(0, b.maxX - x) : Infinity },
      { dx: -1, dz: 0, dist: Number.isFinite(b.minX) ? Math.max(0, x - b.minX) : Infinity },
      { dx: 0, dz: 1, dist: Number.isFinite(b.maxZ) ? Math.max(0, b.maxZ - z) : Infinity },
      { dx: 0, dz: -1, dist: Number.isFinite(b.minZ) ? Math.max(0, z - b.minZ) : Infinity },
    ];
    let bestGate = null;
    for (const g of gateMargins) {
      const alignment = heading.hasHeading ? heading.hx * g.dx + heading.hz * g.dz : 0;
      if (g.dist <= gateApproachRadius && (!heading.hasHeading || alignment >= 0.25)) {
        if (!bestGate || g.dist < bestGate.dist) bestGate = { ...g, alignment };
      }
    }
    if (bestGate) {
      const closeness = Math.max(0, 1 - bestGate.dist / gateApproachRadius);
      const surroundKey = wildernessLocation(px, py);
      candidates.push({
        key: surroundKey,
        kind: 'wilderness',
        px,
        py,
        dx: 0,
        dz: 0,
        cone: 'forward',
        gateApproach: true,
        alignment: +bestGate.alignment.toFixed(4),
        edgeDistance: +bestGate.dist.toFixed(2),
        nearEdge: true,
        score: +(175 + closeness * 35 + velocityBoost * 18).toFixed(3),
        priority: +(1.6 + closeness * 0.25).toFixed(3),
      });
    }
  }

  // 3. Approaching towns / city gates from wilderness.
  if (Array.isArray(state.towns)) {
    for (const t of state.towns) {
      if (!t?.id) continue;
      let tx = Number.isFinite(t.gateX) ? t.gateX : Number.isFinite(t.x) ? t.x : null;
      let tz = Number.isFinite(t.gateZ) ? t.gateZ : Number.isFinite(t.z) ? t.z : null;
      if (tx === null && t.rect) {
        tx = (t.rect.minX + t.rect.maxX) / 2;
        tz = (t.rect.minZ + t.rect.maxZ) / 2;
      }
      if (tx === null && Number.isInteger(t.px) && Number.isInteger(t.py)) {
        tx = (t.px - px) * pixelSize;
        tz = (t.py - py) * pixelSize;
      }
      if (!Number.isFinite(tx) || !Number.isFinite(tz)) continue;

      const rx = tx - x;
      const rz = tz - z;
      const dist = Math.hypot(rx, rz);
      const alignment = dist < 1 ? 1 : heading.hasHeading ? (heading.hx * rx + heading.hz * rz) / dist : 0;
      const cone = classifyCone(alignment, heading.hasHeading);
      if (dist > gateApproachRadius * 2 && cone !== 'forward') continue;
      if (cone === 'rear' && dist > gateApproachRadius * 0.5 && !includeRear) continue;

      const closeness = Math.max(0, 1 - dist / (gateApproachRadius * 2));
      const approachingGate = dist <= gateApproachRadius && (!heading.hasHeading || alignment >= 0.35);
      const score = (approachingGate ? 165 : cone === 'forward' ? 115 : 55)
        + alignment * 40 + closeness * 45 + velocityBoost * 20;
      const priority = approachingGate ? +(1.45 + closeness * 0.35).toFixed(3) : +(0.75 + closeness * 0.4).toFixed(3);

      candidates.push({
        key: t.id,
        kind: 'town',
        px: Number.isInteger(t.px) ? t.px : px,
        py: Number.isInteger(t.py) ? t.py : py,
        dx: (Number.isInteger(t.px) ? t.px : px) - px,
        dz: (Number.isInteger(t.py) ? t.py : py) - py,
        cone,
        gateApproach: approachingGate,
        alignment: +alignment.toFixed(4),
        edgeDistance: +dist.toFixed(2),
        nearEdge: approachingGate,
        score: +score.toFixed(3),
        priority,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.edgeDistance - b.edgeDistance || a.key.localeCompare(b.key));
  return maxResults > 0 ? candidates.slice(0, maxResults) : candidates;
}

/** Resolve a town door's interior/dungeon target location id when not already attached. */
export function resolveDoorTarget(door, townLocationId) {
  if (door?.target && typeof door.target === 'string') return door.target;
  if (!door?.portalId || typeof townLocationId !== 'string') return null;
  const parsed = parseTownLocation(townLocationId);
  if (!parsed) return null;
  if (door.portalId === 'dungeon' || door.kind === 'dungeon') {
    return dungeonLocation(parsed.region, parsed.location);
  }
  const m = /^b:(\d{1,2}),(\d{1,2}):(\d{1,2})$/.exec(door.portalId);
  if (!m) return null;
  return interiorLocation(parsed.region, parsed.location, Number(m[1]), Number(m[2]), Number(m[3]));
}

/**
 * Predict and rank nearby town doors within approach radius by distance + look/velocity alignment.
 */
export function predictNearbyDoors(doors, pose = {}, options = {}) {
  if (!doors || !Number.isFinite(pose?.x) || !Number.isFinite(pose?.z)) return [];
  const {
    radius = DEFAULT_DOOR_RADIUS,
    maxCount = 4,
    floorTolerance = 1.25,
    lookWeight = 0.45,
    velocityWeight = 0.2,
    townLocation = null,
    includeDungeons = true,
    dungeonRadius = radius,
  } = options;

  const hasYaw = Number.isFinite(pose.yaw);
  const lookX = hasYaw ? Math.sin(pose.yaw) : 0;
  const lookZ = hasYaw ? -Math.cos(pose.yaw) : 0;
  const speed = Number.isFinite(pose.vx) && Number.isFinite(pose.vz) ? Math.hypot(pose.vx, pose.vz) : 0;
  const hasVel = speed >= 0.25;
  const velX = hasVel ? pose.vx / speed : 0;
  const velZ = hasVel ? pose.vz / speed : 0;

  const bestByTarget = new Map();

  for (const door of doors) {
    if (!door || !Number.isFinite(door.x) || !Number.isFinite(door.z)) continue;
    if (door.kind === 'dungeon' && !includeDungeons) continue;
    if (Number.isFinite(door.floor) && Number.isFinite(pose.y)) {
      if (Math.abs(pose.y - 1.6 - door.floor) > floorTolerance) continue;
    }

    const effectiveRadius = door.kind === 'dungeon' ? Math.min(radius, dungeonRadius) : radius;
    const dx = door.x - pose.x;
    const dz = door.z - pose.z;
    const distance = Math.hypot(dx, dz);
    if (distance > effectiveRadius) continue;

    const target = resolveDoorTarget(door, townLocation);
    if (!target) continue;

    const dirX = distance > 1e-4 ? dx / distance : lookX;
    const dirZ = distance > 1e-4 ? dz / distance : lookZ;
    const lookAlignment = distance < 0.4 ? 1 : hasYaw ? lookX * dirX + lookZ * dirZ : 0;
    const velAlignment = distance < 0.4 ? 1 : hasVel ? velX * dirX + velZ * dirZ : 0;

    const distNorm = Math.max(0, 1 - distance / effectiveRadius);
    const lookNorm = hasYaw ? (lookAlignment + 1) * 0.5 : 0.5;
    const velNorm = hasVel ? (velAlignment + 1) * 0.5 : 0;
    const imminentBonus = distance <= 3.5 ? 0.35 : 0;
    const score = distNorm * (1 - lookWeight) + lookNorm * lookWeight + (hasVel ? velNorm * velocityWeight : 0) + imminentBonus;
    const priority = +(1 + score * 2).toFixed(3);

    const candidate = {
      portalId: door.portalId,
      target,
      label: door.label ?? '',
      kind: door.kind ?? 'building',
      distance: +distance.toFixed(3),
      alignment: +lookAlignment.toFixed(4),
      score: +score.toFixed(4),
      priority,
      door,
    };

    const prev = bestByTarget.get(target);
    if (!prev || candidate.score > prev.score || (candidate.score === prev.score && candidate.distance < prev.distance)) {
      bestByTarget.set(target, candidate);
    }
  }

  const ranked = [...bestByTarget.values()];
  ranked.sort((a, b) => b.score - a.score || a.distance - b.distance || a.target.localeCompare(b.target));
  return maxCount > 0 ? ranked.slice(0, maxCount) : ranked;
}

function defaultScheduleIdle(fn, timeoutMs) {
  if (typeof globalThis.requestIdleCallback === 'function') {
    const id = globalThis.requestIdleCallback(() => fn(), { timeout: timeoutMs });
    return { kind: 'ric', id };
  }
  const id = setTimeout(() => fn(), IDLE_FALLBACK_MS);
  return { kind: 'timeout', id };
}

function defaultCancelIdle(handle) {
  if (!handle) return;
  if (handle.kind === 'ric' && typeof globalThis.cancelIdleCallback === 'function') {
    globalThis.cancelIdleCallback(handle.id);
  } else if (handle.kind === 'timeout') {
    clearTimeout(handle.id);
  }
}

/**
 * Concurrency-throttled, idle-scheduled background prefetch scheduler backed by an LRU warm-cache.
 */
export function createStreamingScheduler({
  cache = null,
  maxEntries = DEFAULT_MAX_ENTRIES,
  maxBytes = DEFAULT_MAX_BYTES,
  onEvict = null,
  maxConcurrent = DEFAULT_MAX_CONCURRENT,
  idleTimeoutMs = 250,
  scheduleIdle = null,
  cancelIdle = null,
  now = () => (globalThis.performance?.now?.() ?? Date.now()),
} = {}) {
  const store = cache ?? createStreamCache({ maxEntries, maxBytes, onEvict, now });
  const limit = Math.max(1, Math.trunc(maxConcurrent));
  const schedIdle = scheduleIdle ?? ((fn) => defaultScheduleIdle(fn, idleTimeoutMs));
  const cancelIdleFn = cancelIdle ?? defaultCancelIdle;

  const jobs = new Map(); // key -> job
  const queue = []; // queued background jobs
  const inFlight = new Set(); // running jobs
  let idleHandle = null;

  let prefetched = 0;
  let cancelled = 0;
  let failed = 0;
  let totalPrefetchMs = 0;
  let prefetchSamples = 0;

  function sortQueue() {
    queue.sort((a, b) => b.priority - a.priority || a.enqueuedAt - b.enqueuedAt);
  }

  function scheduleDrain() {
    if (idleHandle || !queue.length || inFlight.size >= limit) return;
    idleHandle = schedIdle(() => {
      idleHandle = null;
      drain();
    });
  }

  function cancelIdleDrain() {
    if (!idleHandle) return;
    cancelIdleFn(idleHandle);
    idleHandle = null;
  }

  function runJob(job) {
    if (job.controller.signal.aborted) {
      if (jobs.get(job.key) === job) jobs.delete(job.key);
      return;
    }
    job.state = 'loading';
    inFlight.add(job);
    const started = now();
    Promise.resolve()
      .then(() => job.loader({ signal: job.controller.signal, key: job.key }))
      .then(
        (value) => {
          inFlight.delete(job);
          if (jobs.get(job.key) === job) jobs.delete(job.key);
          if (job.controller.signal.aborted) {
            job.reject(makeAbortError());
            drain();
            return;
          }
          const elapsed = Math.max(0, now() - started);
          if (value !== undefined) {
            store.set(job.key, value, { bytes: job.bytes, meta: job.meta });
          }
          if (!job.demand) {
            prefetched++;
            totalPrefetchMs += elapsed;
            prefetchSamples++;
          }
          job.resolve(value);
          drain();
        },
        (err) => {
          inFlight.delete(job);
          if (jobs.get(job.key) === job) jobs.delete(job.key);
          if (job.controller.signal.aborted || err?.name === 'AbortError') {
            if (!job.countedCancel) {
              job.countedCancel = true;
              cancelled++;
            }
            job.reject(err?.name === 'AbortError' ? err : makeAbortError());
          } else {
            failed++;
            job.reject(err);
          }
          drain();
        },
      );
  }

  function drain() {
    while (inFlight.size < limit && queue.length > 0) {
      const next = queue.shift();
      if (!next || next.controller.signal.aborted) continue;
      runJob(next);
    }
    if (queue.length > 0 && inFlight.size < limit) scheduleDrain();
  }

  function abortJob(job, reason) {
    if (!job || job.controller.signal.aborted) return false;
    job.controller.abort(reason);
    if (!job.countedCancel) {
      job.countedCancel = true;
      cancelled++;
    }
    if (jobs.get(job.key) === job) jobs.delete(job.key);
    if (job.state === 'queued') {
      const idx = queue.indexOf(job);
      if (idx >= 0) queue.splice(idx, 1);
      job.reject(makeAbortError(reason));
    }
    return true;
  }

  function createJob(key, loader, { priority = 1, scope = 'global', category = 'generic', bytes, meta = null, demand = false } = {}) {
    let resolve, reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    // Background prefetches should not cause unhandledRejection when aborted.
    if (!demand) promise.catch(() => {});
    return {
      key,
      loader,
      priority,
      scope,
      category,
      bytes,
      meta,
      demand,
      state: 'queued',
      enqueuedAt: now(),
      controller: new AbortController(),
      countedCancel: false,
      promise,
      resolve,
      reject,
    };
  }

  return {
    cache: store,

    get(key) {
      return store.get(key);
    },

    peek(key) {
      return store.peek(key);
    },

    has(key) {
      return store.has(key);
    },

    set(key, value, opts) {
      return store.set(key, value, opts);
    },

    prefetch(key, loader, { priority = 1, scope = 'global', category = 'generic', bytes, meta = null, immediate = false } = {}) {
      if (store.has(key)) return Promise.resolve(store.peek(key));
      const existing = jobs.get(key);
      if (existing) {
        if (priority > existing.priority) {
          existing.priority = priority;
          if (existing.state === 'queued') sortQueue();
        }
        return existing.promise;
      }
      const job = createJob(key, loader, { priority, scope, category, bytes, meta, demand: false });
      jobs.set(key, job);
      queue.push(job);
      sortQueue();
      if (immediate) drain();
      else scheduleDrain();
      return job.promise;
    },

    load(key, loader, { priority = 10, scope = 'global', category = 'generic', bytes, meta = null } = {}) {
      const cached = store.get(key);
      if (cached !== undefined) return Promise.resolve(cached);

      const existing = jobs.get(key);
      if (existing) {
        existing.demand = true;
        existing.priority = Math.max(existing.priority, priority);
        if (existing.state === 'queued') {
          const idx = queue.indexOf(existing);
          if (idx >= 0) queue.splice(idx, 1);
          runJob(existing);
        }
        return existing.promise;
      }

      const job = createJob(key, loader, { priority, scope, category, bytes, meta, demand: true });
      jobs.set(key, job);
      runJob(job);
      return job.promise;
    },

    cancel(key, reason = 'cancelled') {
      const job = jobs.get(key);
      if (!job) return false;
      const did = abortJob(job, reason);
      if (!queue.length) cancelIdleDrain();
      return did;
    },

    cancelScope(scope, reason = 'scope-changed') {
      let count = 0;
      for (const job of [...jobs.values()]) {
        if (job.scope === scope && !job.demand) {
          if (abortJob(job, reason)) count++;
        }
      }
      if (!queue.length) cancelIdleDrain();
      return count;
    },

    cancelExceptScopes(keepScopes, reason = 'teleport', keepKeys = null) {
      const keep = keepScopes instanceof Set ? keepScopes : new Set(keepScopes ?? []);
      const keys = keepKeys instanceof Set ? keepKeys : new Set(keepKeys ?? []);
      let count = 0;
      for (const job of [...jobs.values()]) {
        if (!keep.has(job.scope) && !keys.has(job.key) && !job.demand) {
          if (abortJob(job, reason)) count++;
        }
      }
      if (!queue.length) cancelIdleDrain();
      return count;
    },

    onTeleport(newScope = null, { keepKeys = null } = {}) {
      const keep = newScope ? new Set([newScope]) : new Set();
      const keys = new Set(keepKeys ?? []);
      if (newScope) keys.add(newScope);
      return this.cancelExceptScopes(keep, 'teleport', keys);
    },

    cancelAll(reason = 'cancelled') {
      let count = 0;
      for (const job of [...jobs.values()]) {
        if (abortJob(job, reason)) count++;
      }
      cancelIdleDrain();
      return count;
    },

    clear({ invokeEvict = false, resetStats = false } = {}) {
      this.cancelAll('cleared');
      store.clear({ invokeEvict, resetStats });
      if (resetStats) {
        prefetched = 0;
        cancelled = 0;
        failed = 0;
        totalPrefetchMs = 0;
        prefetchSamples = 0;
      }
    },

    stats() {
      const c = store.stats();
      return Object.freeze({
        hits: c.hits,
        misses: c.misses,
        prefetched,
        inFlight: inFlight.size,
        queued: queue.length,
        cancelled,
        failed,
        cachedEntries: c.cachedEntries,
        cachedBytes: c.cachedBytes,
        evictions: c.evictions,
        avgPrefetchMs: prefetchSamples > 0 ? +(totalPrefetchMs / prefetchSamples).toFixed(2) : 0,
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Unified read-only telemetry bridge for globalThis.dfwGame.streamingStats

const telemetrySources = new Map(); // name -> () => statsSnapshot

export function registerStreamingSource(name, getStats) {
  if (!name || typeof getStats !== 'function') return () => {};
  telemetrySources.set(name, getStats);
  if (globalThis.dfwGame) exposeStreamingStats(globalThis.dfwGame);
  return () => {
    if (telemetrySources.get(name) === getStats) telemetrySources.delete(name);
  };
}

export function collectStreamingStats() {
  let hits = 0;
  let misses = 0;
  let prefetched = 0;
  let inFlight = 0;
  let queued = 0;
  let cancelled = 0;
  let failed = 0;
  let cachedEntries = 0;
  let cachedBytes = 0;
  let evictions = 0;
  let weightedMs = 0;
  let totalPrefetchSamples = 0;
  const subsystems = {};

  for (const [name, fn] of telemetrySources) {
    let s;
    try { s = fn(); } catch { continue; }
    if (!s || typeof s !== 'object') continue;
    subsystems[name] = Object.freeze({ ...s });
    hits += Number(s.hits) || 0;
    misses += Number(s.misses) || 0;
    prefetched += Number(s.prefetched) || 0;
    inFlight += Number(s.inFlight) || 0;
    queued += Number(s.queued) || 0;
    cancelled += Number(s.cancelled) || 0;
    failed += Number(s.failed) || 0;
    cachedEntries += Number(s.cachedEntries) || 0;
    cachedBytes += Number(s.cachedBytes) || 0;
    evictions += Number(s.evictions) || 0;
    const count = Number(s.prefetched) || 0;
    const avg = Number(s.avgPrefetchMs) || 0;
    if (count > 0 && avg > 0) {
      weightedMs += avg * count;
      totalPrefetchSamples += count;
    }
  }

  return Object.freeze({
    hits,
    misses,
    prefetched,
    inFlight,
    queued,
    cancelled,
    failed,
    cachedEntries,
    cachedBytes,
    evictions,
    avgPrefetchMs: totalPrefetchSamples > 0 ? +(weightedMs / totalPrefetchSamples).toFixed(2) : 0,
    subsystems: Object.freeze(subsystems),
  });
}

/**
 * Expose live read-only `streamingStats` getter on `target` (e.g. `globalThis.dfwGame`).
 */
export function exposeStreamingStats(target = globalThis.dfwGame, getStats = collectStreamingStats) {
  if (!target || typeof target !== 'object') return false;
  const desc = Object.getOwnPropertyDescriptor(target, 'streamingStats');
  if (desc && desc.get && !desc.configurable) return true;
  Object.defineProperty(target, 'streamingStats', {
    configurable: true,
    enumerable: true,
    get() {
      return getStats();
    },
  });
  return true;
}
