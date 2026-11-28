// In-world Co-op Pings: typed 3D tactical beacons shared with party members in the same
// location & scene (or solo self-marking). Live-only ephemeral state: rate-limited, capped
// per player, and automatically expired on TTL or disconnect.
import { randomBytes } from 'node:crypto';

export const PING_KINDS = Object.freeze(['rally', 'enemy', 'door', 'loot']);
export const PING_COOLDOWN_MS = 1_500;
export const MAX_ACTIVE_PINGS_PER_PLAYER = 3;
export const PING_TTL_MS = 18_000;
export const PING_LABEL_MAX = 48;
export const PING_COORD_LIMIT = 1_000_000;

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const newId = () => `wping_${randomBytes(6).toString('hex')}`;
const round3 = (v) => Math.round(v * 1000) / 1000;

export function cleanPingLabel(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') throw new Error('Ping label must be text.');
  return raw.normalize('NFC').replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, PING_LABEL_MAX);
}

/**
 * Pure input validator for `social.ping`.
 * Accepts `{ kind?, x, y, z, label? }` (kind defaults to `'rally'` only when omitted).
 */
export function validatePingInput(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('Invalid ping payload.');
  }
  const rawKind = args.kind === undefined ? 'rally' : args.kind;
  if (typeof rawKind !== 'string') {
    throw new Error('Choose a ping kind: rally, enemy, door, or loot.');
  }
  const kind = rawKind.trim().toLowerCase();
  if (!PING_KINDS.includes(kind)) {
    throw new Error('Choose a ping kind: rally, enemy, door, or loot.');
  }

  for (const axis of ['x', 'y', 'z']) {
    const v = args[axis];
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > PING_COORD_LIMIT) {
      throw new Error('Ping coordinates must be finite world numbers.');
    }
  }

  const label = cleanPingLabel(args.label);
  return {
    kind,
    x: round3(args.x),
    y: round3(args.y),
    z: round3(args.z),
    label,
  };
}

/** Pure cooldown check for per-player ping rate limiting. */
export function checkPingCooldown(lastAt, nowMs, cooldownMs = PING_COOLDOWN_MS) {
  if (!Number.isFinite(lastAt)) return { ok: true, retryAfterMs: 0 };
  const elapsed = nowMs - lastAt;
  if (elapsed >= cooldownMs) return { ok: true, retryAfterMs: 0 };
  return { ok: false, retryAfterMs: Math.max(1, Math.ceil(cooldownMs - elapsed)) };
}

/** Pure TTL filter partitioning active vs expired pings. */
export function pruneExpiredPings(pings, nowMs) {
  const active = [];
  const expired = [];
  for (const ping of pings ?? []) {
    if (ping && Number.isFinite(ping.expiresAt) && ping.expiresAt > nowMs) active.push(ping);
    else if (ping) expired.push(ping);
  }
  return { active, expired };
}

/**
 * Pure per-player active cap enforcement (FIFO eviction of oldest pings by `playerId`).
 * Preserves ordering of remaining pings.
 */
export function enforcePlayerPingCap(pings, playerId, maxPerPlayer = MAX_ACTIVE_PINGS_PER_PLAYER) {
  const mine = [];
  for (const ping of pings ?? []) {
    if (ping && ping.fromId === playerId) mine.push(ping);
  }
  const excess = Math.max(0, mine.length - Math.max(0, maxPerPlayer));
  if (excess === 0) return { kept: [...(pings ?? [])], evicted: [] };
  const evictedSet = new Set(mine.slice(0, excess).map((p) => p.id));
  const kept = [];
  const evicted = [];
  for (const ping of pings ?? []) {
    if (evictedSet.has(ping.id)) evicted.push(ping);
    else kept.push(ping);
  }
  return { kept, evicted };
}

/**
 * Pure recipient selector:
 * - Solo player -> `[sender]` only (self-marking).
 * - Party member -> online party members in the same location & same scene (always includes `sender`).
 */
export function selectPingRecipients(players, sender, party, { locationOf = (p) => p?.rpg?.location ?? '', sameScene = null } = {}) {
  if (!sender) return [];
  if (!party || !party.members) return [sender];

  const senderLoc = locationOf(sender);
  const byId = players instanceof Map
    ? players
    : new Map(Array.from(players ?? [], (p) => [p.id, p]));

  const out = [];
  const seen = new Set();
  const add = (member) => {
    if (!member || seen.has(member.id)) return;
    seen.add(member.id);
    out.push(member);
  };

  add(sender);
  const memberIds = party.members instanceof Map ? party.members.keys() : party.members;
  for (const id of memberIds) {
    if (id === sender.id) continue;
    const member = byId.get(id);
    if (!member) continue;
    if (locationOf(member) !== senderLoc) continue;
    if (typeof sameScene === 'function' && sameScene(member, sender) === false) continue;
    add(member);
  }
  return out;
}

export function createCoopPingsService(ctx, { now = () => Date.now(), online, partyOfPlayer, locationOf }) {
  let activePings = []; // oldest -> newest
  const lastPingAt = new Map(); // playerId -> timestamp

  const cooldownMs = () => (Number.isFinite(ctx.config?.coopPingCooldownMs) ? ctx.config.coopPingCooldownMs : PING_COOLDOWN_MS);
  const ttlMs = () => (Number.isFinite(ctx.config?.coopPingTtlMs) ? ctx.config.coopPingTtlMs : PING_TTL_MS);
  const maxPerPlayer = () => (Number.isFinite(ctx.config?.coopPingMaxPerPlayer) ? ctx.config.coopPingMaxPerPlayer : MAX_ACTIVE_PINGS_PER_PLAYER);

  function prune(t = now()) {
    const { active } = pruneExpiredPings(activePings, t);
    activePings = active;
    return activePings;
  }

  function recipientsFor(p) {
    const party = partyOfPlayer(p);
    return selectPingRecipients(ctx.players, p, party, {
      locationOf,
      sameScene: ctx.sameScene,
    });
  }

  function createPing(p, args = {}) {
    if (!p) throw new Error('Player is not connected.');
    const clean = validatePingInput(args);
    const t = now();
    const rate = checkPingCooldown(lastPingAt.get(p.id), t, cooldownMs());
    if (!rate.ok) {
      throw new Error('Slow down before placing another ping.');
    }

    prune(t);
    const party = partyOfPlayer(p);
    const loc = locationOf(p);
    const ttl = ttlMs();
    const ping = {
      id: newId(),
      kind: clean.kind,
      x: clean.x,
      y: clean.y,
      z: clean.z,
      label: clean.label,
      fromId: p.id,
      fromName: p.name,
      location: loc,
      partyId: party?.id ?? null,
      createdAt: t,
      expiresAt: t + ttl,
      ttlMs: ttl,
    };

    activePings.push(ping);
    const capped = enforcePlayerPingCap(activePings, p.id, maxPerPlayer());
    activePings = capped.kept;
    const removedIds = capped.evicted.map((x) => x.id);
    lastPingAt.set(p.id, t);

    const recipients = recipientsFor(p);
    const event = {
      kind: 'social.ping',
      ping,
      ...(removedIds.length ? { removedIds } : {}),
    };
    for (const r of recipients) ctx.notify(r, event);
    return { ping, recipients, removedIds };
  }

  function clearPings(p, args = {}) {
    if (!p) throw new Error('Player is not connected.');
    const t = now();
    prune(t);

    const targetId = args?.id !== undefined && args?.id !== null ? String(args.id).trim() : null;
    const cleared = [];
    const remaining = [];
    for (const ping of activePings) {
      const owned = ping.fromId === p.id;
      const matches = owned && (targetId === null ? true : ping.id === targetId);
      if (matches) cleared.push(ping);
      else remaining.push(ping);
    }

    if (targetId !== null && !cleared.length) {
      throw new Error('That ping is no longer active.');
    }

    activePings = remaining;
    const ids = cleared.map((x) => x.id);
    if (ids.length) {
      const recipients = recipientsFor(p);
      const event = {
        kind: 'social.ping.clear',
        fromId: p.id,
        fromName: p.name,
        location: locationOf(p),
        ids,
      };
      for (const r of recipients) ctx.notify(r, event);
    }
    return { ids };
  }

  function listForPlayer(p, t = now()) {
    if (!p) return [];
    prune(t);
    const loc = locationOf(p);
    const party = partyOfPlayer(p);
    const out = [];
    for (const ping of activePings) {
      if (ping.location !== loc) continue;
      if (ping.fromId === p.id) {
        out.push(ping);
        continue;
      }
      if (!party || !ping.partyId || ping.partyId !== party.id || !party.members.has(ping.fromId)) continue;
      const owner = online?.(ping.fromId);
      if (owner && typeof ctx.sameScene === 'function' && ctx.sameScene(owner, p) === false) continue;
      out.push(ping);
    }
    return out;
  }

  function onLeave(p) {
    if (!p) return;
    lastPingAt.delete(p.id);
    const t = now();
    prune(t);
    const cleared = [];
    const remaining = [];
    for (const ping of activePings) {
      if (ping.fromId === p.id) cleared.push(ping);
      else remaining.push(ping);
    }
    activePings = remaining;
    if (!cleared.length) return;
    const party = partyOfPlayer(p);
    if (!party) return;
    const ids = cleared.map((x) => x.id);
    const loc = locationOf(p);
    for (const memberId of party.members.keys()) {
      if (memberId === p.id) continue;
      const member = online?.(memberId);
      if (!member || locationOf(member) !== loc) continue;
      ctx.notify(member, {
        kind: 'social.ping.clear',
        fromId: p.id,
        fromName: p.name,
        location: loc,
        ids,
      });
    }
  }

  function tick() {
    prune(now());
  }

  function getActivePings() {
    prune(now());
    return [...activePings];
  }

  return {
    createPing,
    clearPings,
    listForPlayer,
    onLeave,
    tick,
    getActivePings,
  };
}
