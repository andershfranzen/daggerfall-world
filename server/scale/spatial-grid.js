// O(1)-cell spatial hash grid and deterministic Area-of-Interest (AOI) culling.
//
// Bounds each nearest-neighbor result and candidate heap. A dense cell can still
// require scanning every player, even when only a few results are retained.
//
// Priority order for any viewer:
//   1. Priority peers in the same scene (party members, active trade/duel/combat partners),
//      always included regardless of distance or crowd cap.
//   2. Nearest non-priority peers within `viewRadius`, up to `maxVisiblePeers` total.
// Ties break deterministically by peer id so crowd culling never flickers between ticks.

export const DEFAULT_CELL_SIZE = 32; // meters
export const DEFAULT_VIEW_RADIUS = 128; // meters
export const DEFAULT_MAX_VISIBLE_PEERS = 64;

// Encode 2D integer cell coordinates (cx, cz) into a single safe JS integer key (zero string allocations).
// Supports cell coordinates in [-4_194_304, +4_194_303] (~134 million meters at 32 m cell size).
const CELL_BIAS = 0x400000; // 4,194,304
const CELL_STRIDE = 0x800000; // 8,388,608

function cellKey(cx, cz) {
  return (cx + CELL_BIAS) * CELL_STRIDE + (cz + CELL_BIAS);
}

function compareId(a, b) {
  if (a === b) return 0;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function compareCandidate(a, b) {
  return a.distSq - b.distSq || compareId(a.entry.id, b.entry.id);
}

// Keep the farthest accepted candidate at the root of a bounded max heap.
// In a plaza with N occupants this limits temporary storage to the peer budget.
function consider(heap, cap, entry, distSq) {
  if (heap.length < cap) {
    let i = heap.length;
    const candidate = { entry, distSq };
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (compareCandidate(heap[parent], candidate) >= 0) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = candidate;
    return;
  }
  const root = heap[0];
  if (!root || distSq > root.distSq || (distSq === root.distSq && compareId(entry.id, root.entry.id) >= 0)) return;
  root.entry = entry;
  root.distSq = distSq;
  let i = 0;
  while (2 * i + 1 < heap.length) {
    let child = 2 * i + 1;
    if (child + 1 < heap.length && compareCandidate(heap[child + 1], heap[child]) > 0) child++;
    if (compareCandidate(root, heap[child]) >= 0) break;
    heap[i] = heap[child];
    i = child;
  }
  heap[i] = root;
}

export class SpatialGrid {
  /**
   * @param {object} [options]
   * @param {number} [options.cellSize=32]
   * @param {number} [options.viewRadius=128]
   * @param {number} [options.maxVisiblePeers=64] 0 or Infinity disables the crowd cap.
   */
  constructor(options = {}) {
    const cellSize = Number(options.cellSize ?? DEFAULT_CELL_SIZE);
    if (!Number.isFinite(cellSize) || cellSize <= 0) {
      throw new RangeError(`SpatialGrid cellSize must be a positive finite number, got ${options.cellSize}`);
    }
    const viewRadius = Number(options.viewRadius ?? DEFAULT_VIEW_RADIUS);
    if (!Number.isFinite(viewRadius) || viewRadius < 0) {
      throw new RangeError(`SpatialGrid viewRadius must be a non-negative finite number, got ${options.viewRadius}`);
    }
    const rawCap = options.maxVisiblePeers ?? DEFAULT_MAX_VISIBLE_PEERS;
    const maxVisiblePeers = rawCap === 0 || rawCap === Infinity ? Infinity : Number(rawCap);
    if (maxVisiblePeers !== Infinity && (!Number.isInteger(maxVisiblePeers) || maxVisiblePeers < 0)) {
      throw new RangeError(`SpatialGrid maxVisiblePeers must be a non-negative integer or Infinity, got ${rawCap}`);
    }

    this.cellSize = cellSize;
    this.invCellSize = 1 / cellSize;
    this.viewRadius = viewRadius;
    this.maxVisiblePeers = maxVisiblePeers;

    /** @type {Map<string|number, { id: string|number, x: number, z: number, cx: number, cz: number, key: number, ref: any }>} */
    this.entries = new Map();
    /** @type {Map<number, Set<object>>} */
    this.cells = new Map();
  }

  get size() {
    return this.entries.size;
  }

  get cellCount() {
    return this.cells.size;
  }

  /** Insert or update an entity's 2D position in O(1) time. */
  upsert(entity, x = entity?.x ?? 0, z = entity?.z ?? 0) {
    if (!entity || entity.id === undefined || entity.id === null) {
      throw new TypeError('SpatialGrid.upsert requires an entity with an id');
    }
    const nx = Number.isFinite(x) ? x : 0;
    const nz = Number.isFinite(z) ? z : 0;
    const cx = Math.floor(nx * this.invCellSize);
    const cz = Math.floor(nz * this.invCellSize);
    const key = cellKey(cx, cz);

    let entry = this.entries.get(entity.id);
    if (entry) {
      entry.x = nx;
      entry.z = nz;
      entry.ref = entity;
      if (entry.key !== key) {
        const oldBucket = this.cells.get(entry.key);
        if (oldBucket) {
          oldBucket.delete(entry);
          if (oldBucket.size === 0) this.cells.delete(entry.key);
        }
        entry.cx = cx;
        entry.cz = cz;
        entry.key = key;
        let bucket = this.cells.get(key);
        if (!bucket) this.cells.set(key, (bucket = new Set()));
        bucket.add(entry);
      }
      return entry;
    }

    entry = { id: entity.id, x: nx, z: nz, cx, cz, key, ref: entity };
    this.entries.set(entity.id, entry);
    let bucket = this.cells.get(key);
    if (!bucket) this.cells.set(key, (bucket = new Set()));
    bucket.add(entry);
    return entry;
  }

  /** Remove an entity by id or entity object in O(1) time. */
  remove(idOrEntity) {
    const id = idOrEntity && typeof idOrEntity === 'object' ? idOrEntity.id : idOrEntity;
    const entry = this.entries.get(id);
    if (!entry) return false;
    this.entries.delete(id);
    const bucket = this.cells.get(entry.key);
    if (bucket) {
      bucket.delete(entry);
      if (bucket.size === 0) this.cells.delete(entry.key);
    }
    return true;
  }

  has(id) {
    return this.entries.has(id);
  }

  /** Ids of every indexed entity (server/game.js prunes players no longer in the scene). */
  ids() {
    return this.entries.keys();
  }

  clear() {
    this.entries.clear();
    this.cells.clear();
  }

  /** Replace grid contents from an iterable of entities. */
  rebuild(entities) {
    this.clear();
    for (const entity of entities) {
      if (entity && entity.id !== undefined && entity.id !== null) {
        this.upsert(entity, entity.x, entity.z);
      }
    }
    return this;
  }

  /**
   * Query visible peers for `viewer` in deterministic priority order:
   *   1. Priority peers (party members, trade/duel/combat partners) in this grid,
   *      sorted by distance then id. Always included regardless of crowd cap or radius.
   *   2. Nearest non-priority peers within `viewRadius`, sorted by distance then id,
   *      filling remaining slots up to `maxVisiblePeers`.
   *
   * @param {object} viewer - `{ id, x, z }`
   * @param {object} [options]
   * @param {number} [options.viewRadius]
   * @param {number} [options.maxVisiblePeers]
   * @param {Iterable<string|number>|Set<string|number>} [options.priorityIds]
   * @param {(peer: any, viewer: any) => boolean} [options.isPriority]
   * @param {(peer: any, viewer: any) => boolean} [options.filter]
   * @param {boolean} [options.unordered=false] Skip distance ordering when the caller provides its own order.
   * @param {boolean} [options.includeSelf=false]
   * @param {boolean} [options.includeArriving=false]
   * @returns {any[]} Ordered list of peer entity references.
   */
  query(viewer, options = {}) {
    if (!viewer) return [];
    const viewerId = viewer.id;
    const vx = Number.isFinite(viewer.x) ? viewer.x : 0;
    const vz = Number.isFinite(viewer.z) ? viewer.z : 0;
    const radius = options.viewRadius ?? this.viewRadius;
    const radiusSq = radius * radius;
    const rawCap = options.maxVisiblePeers ?? this.maxVisiblePeers;
    const cap = rawCap === 0 || rawCap === Infinity ? Infinity : rawCap;
    const includeSelf = options.includeSelf === true;
    const includeArriving = options.includeArriving === true;
    const filter = typeof options.filter === 'function' ? options.filter : null;
    const isPriority = typeof options.isPriority === 'function' ? options.isPriority : null;

    const prioritySet = options.priorityIds
      ? (options.priorityIds instanceof Set ? options.priorityIds : new Set(options.priorityIds))
      : null;

    const eligible = (entry) => {
      if (!includeSelf && entry.id === viewerId) return false;
      if (!includeArriving && entry.ref?.arriving === true && entry.id !== viewerId) return false;
      if (filter && !filter(entry.ref, viewer)) return false;
      return true;
    };

    // 1. Collect explicit priority peers (O(|priorityIds|) — never missed even outside viewRadius).
    const seenPriority = new Set();
    const priorityCandidates = [];
    if (prioritySet && prioritySet.size > 0) {
      for (const pid of prioritySet) {
        if (!includeSelf && pid === viewerId) continue;
        const entry = this.entries.get(pid);
        if (!entry || !eligible(entry)) continue;
        seenPriority.add(pid);
        const dx = entry.x - vx;
        const dz = entry.z - vz;
        priorityCandidates.push({ entry, distSq: dx * dx + dz * dz });
      }
    }

    // 2. Scan overlapping grid cells within viewRadius.
    const minCx = Math.floor((vx - radius) * this.invCellSize);
    const maxCx = Math.floor((vx + radius) * this.invCellSize);
    const minCz = Math.floor((vz - radius) * this.invCellSize);
    const maxCz = Math.floor((vz + radius) * this.invCellSize);

    const nearbyCandidates = [];
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const bucket = this.cells.get(cellKey(cx, cz));
        if (!bucket) continue;
        for (const entry of bucket) {
          if (seenPriority.has(entry.id)) continue;
          if (!eligible(entry)) continue;
          const dx = entry.x - vx;
          const dz = entry.z - vz;
          const distSq = dx * dx + dz * dz;
          if (isPriority && isPriority(entry.ref, viewer)) {
            seenPriority.add(entry.id);
            priorityCandidates.push({ entry, distSq });
            continue;
          }
          if (distSq <= radiusSq) {
            consider(nearbyCandidates, cap, entry, distSq);
          }
        }
      }
    }

    if (!options.unordered && priorityCandidates.length > 1) priorityCandidates.sort(compareCandidate);

    const result = [];
    for (let i = 0; i < priorityCandidates.length; i++) {
      result.push(priorityCandidates[i].entry.ref);
    }

    const remaining = cap === Infinity ? nearbyCandidates.length : Math.max(0, cap - result.length);
    if (remaining > 0 && nearbyCandidates.length > 0) {
      // When the priority tier consumes part of the budget, distance still
      // decides which candidates fit even if the caller will reorder them.
      if (nearbyCandidates.length > 1 && (!options.unordered || remaining < nearbyCandidates.length)) {
        nearbyCandidates.sort(compareCandidate);
      }
      const take = Math.min(remaining, nearbyCandidates.length);
      for (let i = 0; i < take; i++) {
        result.push(nearbyCandidates[i].entry.ref);
      }
    }

    return result;
  }
}

export function createSpatialGrid(options) {
  return new SpatialGrid(options);
}

/**
 * Multi-scene spatial index: maintains one SpatialGrid per presence scene (town, dungeon, interior,
 * wilderness pixel, ship deck) and moves entities seamlessly when they change scenes.
 */
export function createSceneSpatialIndex(options = {}) {
  const scenes = new Map(); // sceneId -> SpatialGrid
  const entityScene = new Map(); // entityId -> sceneId

  function getOrCreate(sceneId) {
    let grid = scenes.get(sceneId);
    if (!grid) {
      grid = new SpatialGrid(options);
      scenes.set(sceneId, grid);
    }
    return grid;
  }

  return {
    upsert(sceneId, entity) {
      if (!entity || entity.id === undefined || entity.id === null) {
        throw new TypeError('SceneSpatialIndex.upsert requires an entity with an id');
      }
      const prevScene = entityScene.get(entity.id);
      if (prevScene !== undefined && prevScene !== sceneId) {
        const oldGrid = scenes.get(prevScene);
        if (oldGrid) {
          oldGrid.remove(entity.id);
          if (oldGrid.size === 0) scenes.delete(prevScene);
        }
      }
      entityScene.set(entity.id, sceneId);
      return getOrCreate(sceneId).upsert(entity, entity.x, entity.z);
    },
    remove(idOrEntity) {
      const id = idOrEntity && typeof idOrEntity === 'object' ? idOrEntity.id : idOrEntity;
      const prevScene = entityScene.get(id);
      if (prevScene === undefined) return false;
      entityScene.delete(id);
      const grid = scenes.get(prevScene);
      if (!grid) return false;
      const removed = grid.remove(id);
      if (grid.size === 0) scenes.delete(prevScene);
      return removed;
    },
    query(sceneId, viewer, queryOptions) {
      const grid = scenes.get(sceneId);
      return grid ? grid.query(viewer, queryOptions) : [];
    },
    gridOf(sceneId) {
      return scenes.get(sceneId) ?? null;
    },
    sceneCount() {
      return scenes.size;
    },
    size() {
      return entityScene.size;
    },
    clear() {
      scenes.clear();
      entityScene.clear();
    },
  };
}

// A k-d tree for the read-only, capped snapshot path. The grid above also
// supports incremental updates, filters and non-numeric IDs. Here all viewers
// share the same positions and numeric ID ranks until the frame is discarded.
const SNAPSHOT_LEAF_SIZE = 24;

export class SnapshotIndex {
  constructor(visible, radius, cap) {
    this.peers = [...visible].sort((a, b) => a.id - b.id);
    this.ranks = new Map();
    const points = this.peers.map((p, rank) => {
      this.ranks.set(p.id, rank);
      return { rank, x: Number.isFinite(p.x) ? p.x : 0, z: Number.isFinite(p.z) ? p.z : 0 };
    });
    this.root = partition(points, true);
    this.radiusSq = radius * radius;
    this.cap = Math.min(cap, visible.length);
    // Reuse a bounded max heap and bitset across synchronous queries. Rank
    // breaks distance ties and lets us emit results in ID order without sorting.
    this.distances = new Float64Array(this.cap + 1);
    this.heap = new Uint32Array(this.cap + 1);
    this.selected = new Uint32Array(Math.ceil(visible.length / 32));
  }

  /** Return peers in numeric ID order. Priority IDs are a deduplicated Set. */
  query(viewer, priorityIds) {
    const { peers, ranks, selected, heap } = this;
    let count = 0;
    for (const id of priorityIds) {
      const rank = ranks.get(id);
      if (rank === undefined || id === viewer.id || peers[rank].arriving === true) continue;
      selected[rank >>> 5] |= 1 << rank;
      count++;
    }
    this.limit = this.cap - count;
    this.length = 0;
    this.cutoff = this.radiusSq;
    this.self = ranks.get(viewer.id);
    this.x = Number.isFinite(viewer.x) ? viewer.x : 0;
    this.z = Number.isFinite(viewer.z) ? viewer.z : 0;
    if (this.limit > 0) this.visit(this.root);
    for (let i = 1; i <= this.length; i++) selected[heap[i] >>> 5] |= 1 << heap[i];
    const result = [];
    // Enumerate the least significant set bit first in each 32-rank word.
    for (let i = 0; i < selected.length; i++) {
      let bits = selected[i];
      while (bits) {
        const bit = 31 - Math.clz32(bits & -bits);
        result.push(peers[i * 32 + bit]);
        bits &= bits - 1;
      }
      selected[i] = 0;
    }
    return result;
  }

  visit(node) {
    if (node.points) {
      const { points } = node;
      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        const dx = p.x - this.x, dz = p.z - this.z;
        const d = dx * dx + dz * dz;
        if (node.coincident && this.length === this.limit &&
          (d > this.cutoff || (d === this.cutoff && p.rank >= this.heap[1]))) break;
        if (d > this.cutoff || p.rank === this.self) continue;
        if ((this.selected[p.rank >>> 5] & (1 << p.rank)) || this.peers[p.rank].arriving === true) continue;
        this.offer(p.rank, d);
      }
      return;
    }
    const delta = (node.splitX ? this.x : this.z) - node.split;
    this.visit(delta <= 0 ? node.left : node.right);
    // Equal distances on the far side may still win by ID.
    if (delta * delta <= this.cutoff) this.visit(delta <= 0 ? node.right : node.left);
  }

  offer(rank, distance) {
    const { heap, distances } = this;
    let i;
    if (this.length < this.limit) {
      i = ++this.length;
      while (i > 1) {
        const parent = i >>> 1;
        if (distances[parent] > distance || (distances[parent] === distance && heap[parent] >= rank)) break;
        heap[i] = heap[parent];
        distances[i] = distances[parent];
        i = parent;
      }
    } else {
      if (distance === distances[1] && rank >= heap[1]) return;
      i = 1;
      while (2 * i <= this.length) {
        let c = 2 * i;
        if (c < this.length && (distances[c] < distances[c + 1] ||
          (distances[c] === distances[c + 1] && heap[c] < heap[c + 1]))) c++;
        if (distance > distances[c] || (distance === distances[c] && rank >= heap[c])) break;
        heap[i] = heap[c];
        distances[i] = distances[c];
        i = c;
      }
    }
    heap[i] = rank;
    distances[i] = distance;
    if (this.length === this.limit) this.cutoff = distances[1];
  }
}

function partition(points, splitX) {
  if (points.length <= SNAPSHOT_LEAF_SIZE) return { points };
  // Crowded spawn points can contain hundreds of identical coordinates.
  // Stable sorts preserve ID order among coincident points.
  if (points.every(p => p.x === points[0].x && p.z === points[0].z)) return { points, coincident: true };
  points.sort(splitX ? (a, b) => a.x - b.x : (a, b) => a.z - b.z);
  const mid = points.length >>> 1;
  const split = splitX ? points[mid].x : points[mid].z;
  return { splitX, split, left: partition(points.slice(0, mid), !splitX),
    right: partition(points.slice(mid), !splitX) };
}
