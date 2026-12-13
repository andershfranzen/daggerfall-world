// Shared online RPG runtime (docs/gameplay-protocol.md, docs/rpg-runtime.md).
//
// Owns the feature registry and the server-authoritative action transaction:
//   - features register handlers through `ctx` once per server instance;
//   - an action runs synchronously; every affected player's `rpg` is snapshotted, all affected
//     players are saved in ONE store transaction, and on any failure (handler error or save error)
//     their `rpg` is restored and buffered events are discarded;
//   - private `{type:'rpg'}` snapshots are diffed per client and only sent when their content changes.
import { performance } from 'node:perf_hooks';
import { isAbsolute, relative, resolve } from 'node:path';
import { sheetEncoder, snapshotEncoder } from '../scale/snapshot-json.js';
import { visibilityFrame } from '../scale/visibility.js';
import { peerSlot } from '../../client/lib/snapshot-wire.js';
import { projectPeerFigure } from './peerAppearance.js';

export const DEFAULT_LOCATION = 'town:Daggerfall/Gothway Garden';

export const ARG_LIMITS = Object.freeze({
  maxDepth: 6,
  maxNodes: 256,
  maxKeys: 64,
  maxKeyLength: 64,
  maxStringLength: 1000,
});

// Lower-case dotted verbs: `combat.attack`, `inventory.equip`, `npc.talk`.
const VERB_RE = /^[a-z][A-Za-z0-9]{0,31}(?:\.[a-z][A-Za-z0-9]{0,31}){1,3}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/** An Error whose message is safe and meant for the player. Plain `Error`s are treated the same. */
export class ActionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ActionError';
    this.expose = true;
  }
}

const r3 = (v) => Math.round(v * 1000) / 1000;

/** Fields of `rpg.character` copied into public peers (browser actor appearance). */
export const PUBLIC_CHARACTER_FIELDS = Object.freeze(['race', 'gender', 'className']);

/** Only plain `Error`/`ActionError` (or `err.expose === true`) messages reach the player. */
export function userMessage(err) {
  const exposed = err instanceof Error && (err.constructor === Error || err.expose === true);
  if (!exposed || typeof err.message !== 'string' || !err.message.trim()) return 'action failed';
  return err.message.replace(CONTROL_RE, ' ').trim().slice(0, 200);
}

export function isValidVerb(verb) {
  return typeof verb === 'string' && VERB_RE.test(verb);
}

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * Validates untrusted action args (already JSON-parsed). Returns `{}` for null/undefined.
 * Rejects non-objects, prototype-polluting keys, deep/large structures, non-finite numbers.
 */
export function validateArgs(args, limits = ARG_LIMITS) {
  if (args === undefined || args === null) return {};
  if (!isPlainObject(args)) throw new ActionError('action args must be an object');
  let nodes = 0;
  const walk = (v, depth) => {
    if (++nodes > limits.maxNodes) throw new ActionError('action args too large');
    if (depth > limits.maxDepth) throw new ActionError('action args nested too deeply');
    if (v === null || typeof v === 'boolean') return;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new ActionError('action args must contain finite numbers');
      return;
    }
    if (typeof v === 'string') {
      if (v.length > limits.maxStringLength) throw new ActionError('action argument text too long');
      return;
    }
    if (Array.isArray(v)) {
      if (v.length > limits.maxKeys) throw new ActionError('action args too large');
      for (const x of v) walk(x, depth + 1);
      return;
    }
    if (!isPlainObject(v)) throw new ActionError('invalid action args');
    const keys = Object.keys(v);
    if (keys.length > limits.maxKeys) throw new ActionError('action args too large');
    for (const k of keys) {
      if (FORBIDDEN_KEYS.has(k) || k.length > limits.maxKeyLength) throw new ActionError('invalid action argument name');
      walk(v[k], depth + 1);
    }
  };
  walk(args, 0);
  return args;
}

/** Replaces the contents of `target` with `source`, keeping the object identity of `target`. */
function restoreInto(target, source) {
  for (const k of Object.keys(target)) delete target[k];
  Object.assign(target, source);
}

function normalizeFeature(entry, i) {
  if (typeof entry === 'function') return { name: entry.featureName || entry.name || `feature${i}`, install: entry };
  if (entry && typeof entry.install === 'function') {
    return { name: entry.name || entry.featureName || `feature${i}`, install: entry.install };
  }
  throw new TypeError(`RPG feature #${i} must be an install(ctx) function or a module exporting install`);
}

/**
 * @param {object} opts
 * @param {Map<number, object>} opts.players  live joined players (shared with game.js)
 * @param {Array} [opts.features]             installers: functions or `{name?, install}` / module namespaces
 * @param {(players: object[]) => void} opts.save  persists players atomically; throws on failure
 * @param {(player: object, msg: object) => void} opts.send
 * @param {(player: object, data: string) => boolean|void} [opts.sendSnapshot]  optional JSON transport
 * @param {() => number} [opts.now]           monotonic ms
 * @param {string|null} [opts.dataPath]       operator-provided ARENA2 directory (never served)
 * @param {string} [opts.defaultLocation]
 * @param {object} [opts.log]
 * @param {object} [opts.config]              read-only server config exposed as ctx.config
 * @param {object} [opts.services]            initial ctx.services (features may add or replace entries)
 */
export function createRpgRuntime(opts) {
  const {
    players,
    features = [],
    save,
    send,
    worldStore = null,
    now = () => performance.now(),
    dataPath = null,
    defaultLocation = DEFAULT_LOCATION,
    log = console,
    config = {},
    services = {},
  } = opts;
  if (!(players instanceof Map)) throw new TypeError('players must be a Map');
  if (typeof save !== 'function' || typeof send !== 'function') throw new TypeError('save and send are required');

  // Most actions never change entity membership. Preserve insertion order on
  // rollback by copying the map only on its first structural edit.
  class EntityMap extends Map {
    rememberOrder() {
      if (txn?.entitySnaps && !txn.entityOrder) txn.entityOrder = [...this];
    }
    set(id, value) {
      if (this.get(id) !== value || !this.has(id)) this.rememberOrder();
      return super.set(id, value);
    }
    delete(id) {
      if (this.has(id)) this.rememberOrder();
      return super.delete(id);
    }
    clear() {
      if (this.size) this.rememberOrder();
      super.clear();
    }
  }
  const entities = new EntityMap();
  const pendingWorld = new Map(); // world-state rows changed outside actions, saved periodically
  const joinHandlers = [];
  const leaveHandlers = [];
  const tickHandlers = [];
  const actions = new Map();
  const events = new Map();
  const lastSent = new WeakMap();
  // Only the most recent projection lives with each object. IDs are unique across
  // reconnects and removals, so reusing a player or entity id cannot hide a change.
  const revisions = new WeakMap();
  let nextRevision = 0;
  function revision(owner, json) {
    const prev = revisions.get(owner);
    if (prev?.json === json) return prev.id;
    const id = ++nextRevision;
    revisions.set(owner, { json, id });
    return id;
  }
  // name -> (location) => {status:'loading'|'ready'|'failed', ...}: what the server still prepares for a place
  // (its people, ...). Sent with every snapshot as `readiness` so a joining client can wait for it.
  const readinessProviders = new Map();
  const privateReadinessProviders = new Map();
  // While an action runs: { snaps, entitySnaps, entityOrder, affected, events, undo, commit }.
  // While leave handlers run: same shape with null snapshots (nothing is rolled back).
  let txn = null;

  const locationOf = (p) => (p.rpg && typeof p.rpg.location === 'string' ? p.rpg.location : defaultLocation);
  // Presence scene: the location, partitioned where a feature scopes it (server/rpg/sailing.js: each crew on a shared
  // classic ship deck is its own scene). Players see, hear and reach only those in the same scene.
  const scopeOf = (p) => {
    try {
      return ctx.services.presenceScope?.(p) ?? null;
    } catch {
      return null;
    }
  };
  const sceneOf = (p) => {
    const s = scopeOf(p);
    return s ? `${locationOf(p)}#${s}` : locationOf(p);
  };

  function deliver(player, msg) {
    if (txn) txn.events.push([player, msg]);
    else send(player, msg);
  }

  function checkEvent(event) {
    if (!event || typeof event !== 'object' || typeof event.kind !== 'string' || !event.kind) {
      throw new TypeError('game events need a string kind');
    }
  }

  // Player fields restored on rollback besides `rpg`.
  const PLAYER_FIELDS = ['name', 'x', 'z', 'yaw', 'moving', 'animation'];

  function snap(p) {
    if (!txn?.snaps || txn.snaps.has(p)) return;
    const fields = {};
    for (const k of PLAYER_FIELDS) fields[k] = [Object.hasOwn(p, k), p[k]];
    txn.snaps.set(p, { rpg: structuredClone(p.rpg), fields });
  }

  function restorePlayer(p, { rpg, fields }) {
    if (isPlainObject(p.rpg)) restoreInto(p.rpg, rpg);
    else p.rpg = rpg;
    for (const [k, [had, v]] of Object.entries(fields)) {
      if (had) p[k] = v;
      else delete p[k];
    }
  }

  // Entities may hold values structuredClone rejects (functions, class instances); fall back to a
  // shallow copy so at least their own top-level fields (hp, location, x/z, loot lists) roll back.
  function cloneEntity(e) {
    try {
      return structuredClone(e);
    } catch {
      return { ...e };
    }
  }

  function snapEntity(e) {
    if (!txn?.entitySnaps || !e || typeof e !== 'object' || txn.entitySnaps.has(e)) return;
    txn.entitySnaps.set(e, cloneEntity(e));
  }

  const ctx = {
    players,
    entities,
    services: { ...services },
    config,
    dataPath,
    defaultLocation,
    log,
    /** Absolute path of a file inside the operator's ARENA2 directory; throws outside it or when unset. */
    dataFile(name) {
      if (!dataPath) throw new Error('game data is not configured on this server');
      const full = resolve(dataPath, String(name));
      const rel = relative(dataPath, full);
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('invalid game data path');
      return full;
    },
    location: locationOf,
    /** Presence scene of a player (location, or location#scope on a scoped deck). */
    sceneOf: (p) => sceneOf(p),
    /** True when a and b stand in the same place and can see each other (same location and presence scope). */
    sameScene: (a, b) => !!a && !!b && sceneOf(a) === sceneOf(b),
    now: () => now(),
    onJoin: (fn) => void joinHandlers.push(fn),
    onLeave: (fn) => void leaveHandlers.push(fn),
    onTick: (fn) => void tickHandlers.push(fn),
    /**
     * Reports what the server is still preparing for a location: `fn(location)` returns
     * `{status: 'loading'|'ready'|'failed', ...detail}` (or null when it has nothing to say). Snapshots carry
     * `readiness: {location, [name]: status}` so a joining client can hold its loading screen until the place is
     * complete, and tell a genuinely empty place from one whose occupants are still loading.
     * With `perPlayer`, fn(location, viewer) contributes only to that viewer's snapshot.
     */
    readiness(name, fn, { perPlayer = false } = {}) {
      if (typeof name !== 'string' || !name || typeof fn !== 'function') throw new TypeError('readiness needs a name and a function');
      (perPlayer ? privateReadinessProviders : readinessProviders).set(name, fn);
    },
    // Tracked handlers call dirty/touchEntity BEFORE any non-actor mutation,
    // including inside their event hooks. Other features retain the legacy contract.
    onAction(verb, fn, { tracked = false } = {}) {
      if (!isValidVerb(verb)) throw new TypeError(`invalid action verb ${JSON.stringify(verb)}`);
      if (actions.has(verb)) throw new Error(`action ${verb} is already registered`);
      if (typeof fn !== 'function') throw new TypeError('action handler must be a function');
      actions.set(verb, { fn, tracked });
    },
    /** Run a trusted, deferred feature callback with the same save and rollback as a player action. */
    runAtomic: (player, label, fn) => transact(player, label, fn),
    on(name, fn) {
      if (!events.has(name)) events.set(name, []);
      events.get(name).push(fn);
    },
    emit(name, payload) {
      for (const fn of events.get(name) || []) fn(payload);
    },
    notify(player, event) {
      checkEvent(event);
      deliver(player, { type: 'gameEvent', event });
    },
    nearby(location, event, opts = {}) {
      checkEvent(event);
      // A player's own event (event.playerId) reaches only that player's scene; a scoped scene (a crew's deck) never
      // hears another's. Shared-world events (no actor) reach the whole location as before. opts.scope overrides.
      let scope;
      if (opts && 'scope' in opts) scope = opts.scope ?? null;
      else {
        const actor = Number.isSafeInteger(event.playerId) ? players.get(event.playerId) : null;
        scope = actor ? scopeOf(actor) : undefined;
      }
      for (const p of players.values()) {
        if (locationOf(p) !== location) continue;
        if (scope !== undefined && scopeOf(p) !== scope) continue;
        deliver(p, { type: 'gameEvent', event });
      }
    },
    /**
     * Records current fields before an entity mutation. Tracked handlers call this for
     * every touched entity. Other handlers automatically snapshot the actor's location.
     * Membership is captured separately on the first structural edit.
     */
    touchEntity(entity) {
      snapEntity(entity);
    },
    /** True while an action transaction runs (rollback hooks and touchEntity are meaningful). */
    inAction: () => !!txn?.snaps,
    /**
     * Registers an undo step for feature-private mutable state (party maps, cooldown tables...).
     * Runs only if the current action fails, in reverse registration order. Outside actions: ignored.
     */
    onRollback(fn) {
      if (typeof fn !== 'function') throw new TypeError('onRollback needs a function');
      if (txn?.snaps) txn.undo.push(fn);
    },
    /**
     * Defers a side effect (timers, outside notifications) until the action has been saved. Outside
     * actions it runs immediately. Dropped when the action fails.
     */
    afterCommit(fn) {
      if (typeof fn !== 'function') throw new TypeError('afterCommit needs a function');
      if (txn?.snaps) txn.commit.push(fn);
      else fn();
    },
    /**
     * Shared world state (not owned by a player), e.g. a shop ledger. Inside an action the row is saved in the
     * same transaction as the affected players (and dropped if the action fails); outside actions it is queued
     * for the next periodic save. `value` must be JSON-serialisable at save time; null deletes the row.
     */
    dirtyWorld(key, value) {
      if (typeof key !== 'string' || !key) throw new TypeError('dirtyWorld needs a key');
      if (txn?.snaps) txn.world.set(key, value);
      else pendingWorld.set(key, value);
    },
    /** Saved world-state rows by key prefix: [[key, value]] (empty without a store). */
    loadWorld: (prefix) => (typeof worldStore?.load === 'function' ? worldStore.load(prefix) : []),
    /**
     * Marks a player as changed. Inside an action/leave the player joins the atomic save (call it
     * BEFORE mutating any non-actor in a tracked action, or anyone outside the location). Otherwise the
     * change is saved by the periodic save.
     */
    dirty(player) {
      if (!player || typeof player !== 'object') return;
      if (txn) {
        snap(player);
        txn.affected.add(player);
      } else {
        player.dirty = true;
      }
    },
  };

  const installed = [];
  features.forEach((entry, i) => {
    const f = normalizeFeature(entry, i);
    f.install(ctx);
    installed.push(f.name);
  });

  function runAll(handlers, args, what) {
    for (const fn of handlers) {
      try {
        fn(...args);
      } catch (err) {
        log.error(`[rpg] ${what} handler failed:`, err);
      }
    }
  }

  function flushEvents(list) {
    for (const [p, msg] of list) send(p, msg);
  }

  // ---- snapshots -------------------------------------------------------------------------------

  function canSee(e, viewer) {
    if (e.visibleTo == null) return true;
    return e.visibleTo instanceof Set ? e.visibleTo.has(viewer.id) : Array.isArray(e.visibleTo) && e.visibleTo.includes(viewer.id);
  }

  function publicEntity(e) {
    const out = {};
    for (const k of Object.keys(e)) {
      if (k.startsWith('_') || k === 'visibleTo' || typeof e[k] === 'function') continue;
      out[k] = e[k];
    }
    return out;
  }

  const encodeSheet = sheetEncoder();
  const appearances = new WeakMap();

  function publicPeer(p, concealment, form) {
    const peer = { id: p.id, name: p.name, x: r3(p.x), z: r3(p.z), yaw: r3(p.yaw), moving: !!p.moving };
    const rpg = p.rpg || {};
    if (rpg.portal?.to === rpg.location && Number.isFinite(rpg.portal?.footY)) peer.y = rpg.portal.footY;
    if (typeof rpg.readied === 'boolean') peer.readied = rpg.readied;
    if (rpg.defeated) peer.defeated = true;
    if (concealment) peer.concealment = concealment;
    if (form) peer.form = form;
    // server/rpg/mount.js: a horse rider shows the horse flat; a cart driver has no classic peer art.
    if (!form && rpg.mount?.riding === true && rpg.mount.mode === 'cart') peer.transport = 'cart';
    else if (!form && rpg.mount?.riding === true) { peer.mounted = true; peer.coat = rpg.mount.coat === 1 ? 1 : 0; }
    // Classic character figure & visible worn gear identifiers only (no private stats/pack contents).
    const hasCharacter = rpg.character && typeof rpg.character === 'object';
    if (hasCharacter) {
      const orderTag = typeof rpg.playerGuild?.tag === 'string' && rpg.playerGuild.tag ? rpg.playerGuild.tag : undefined;
      const fig = projectPeerFigure(p, { orderTag });
      if (fig) {
        for (const k of ['race', 'gender', 'className', 'faceIndex', 'level', 'archetype', 'orderTag', 'guildTitle']) {
          if (fig[k] !== undefined && fig[k] !== null) peer[k] = fig[k];
        }
        if (fig.figure) {
          peer.figure = fig.figure;
          peer.armorTier = fig.figure.armorTier;
          peer.wearingRobes = fig.figure.wearingRobes;
          peer.wearingHeavyArmor = fig.figure.wearingHeavyArmor;
          peer.hasShield = fig.figure.hasShield;
          peer.weaponKind = fig.figure.weaponKind;
          if (fig.figure.primaryDye) peer.primaryDye = fig.figure.primaryDye;
          if (fig.figure.worn && Object.keys(fig.figure.worn).length) peer.worn = fig.figure.worn;
        }
      }
    }
    const weaponId = rpg.equipment?.rightHand;
    if (!form && weaponId != null && Array.isArray(rpg.inventory)) {
      const item = rpg.inventory.find((it) => it && it.id === weaponId);
      if (item) peer.weapon = { template: item.template, name: item.name };
    }
    const animation = p.animation ?? rpg.animation;
    if (animation != null) peer.animation = animation;
    return peer;
  }

  const createFrame = () => visibilityFrame(players, sceneOf, ctx.services, config);

  function snapshotCache(frame) {
    const byLocation = new Map();
    for (const e of entities.values()) {
      if (!e) continue;
      let group = byLocation.get(e.location);
      if (!group) byLocation.set(e.location, group = []);
      group.push(e);
    }
    return { frame, byLocation, peers: new Map(), locations: new Map() };
  }

  function sheetOf(p, cache) {
    const prior = cache.sheets?.get(p);
    if (prior) return prior;
    // The client receives live foot height through movement snapshots. The
    // town resume point can change every step and stays on the server.
    let character = p.rpg;
    if (character?.townFloor) {
      const { townFloor, ...sheet } = character;
      character = sheet;
    }
    if (!cache.sheets) return { character, json: JSON.stringify(character) ?? 'null' };
    let result;
    try {
      const encoded = encodeSheet(p, character);
      result = { character, encoded, json: encoded.json };
    } catch (error) {
      // A malformed private sheet must not prevent other players from
      // receiving the owner's public appearance.
      result = { error };
    }
    cache.sheets?.set(p, result);
    return result;
  }

  function peerOf(q, cache) {
    let v = cache.peers.get(q);
    if (!v) {
      const concealment = ctx.services.peerConcealment?.(q);
      const form = ctx.services.conditionBeastForm?.(q);
      const sheet = cache.sheets && sheetOf(q, cache).encoded;
      // Only a full encoded pass can safely share a projection between frames.
      // Partial action syncs must not scan every nearby player's private sheet.
      const dynamic = sheet && JSON.stringify({ id: q.id, name: q.name, concealment, form, animation: q.animation });
      const old = sheet && appearances.get(q);
      if (old && old.sheet === sheet && old.dynamic === dynamic) {
        const peer = { ...old.peer, x: r3(q.x), z: r3(q.z), yaw: r3(q.yaw), moving: !!q.moving };
        v = { id: q.id, peer, rev: old.rev };
      } else {
        const peer = publicPeer(q, concealment, form);
        const { x, z, yaw, moving, ...rest } = peer; // positions stream through state
        v = { id: q.id, peer, rev: revision(q, JSON.stringify(rest)) };
        if (sheet) appearances.set(q, { sheet, dynamic, peer, rev: v.rev });
      }
      cache.peers.set(q, v);
    }
    return v;
  }

  function locationCache(loc, cache) {
    let c = cache.locations.get(loc);
    if (!c) {
      const readiness = { location: loc, ...readinessOf(readinessProviders, loc) };
      c = {
        entities: (cache.byLocation.get(loc) ?? []).map((e) => {
          const v = publicEntity(e);
          const json = JSON.stringify(v);
          return { e, v, json, rev: revision(e, json) };
        }),
        readiness,
        readinessJson: JSON.stringify(readiness),
      };
      // A town's public entities typically have identical membership for every
      // viewer. Only owners of a private entity need their own ordered list.
      c.privateEntities = c.entities.filter(x => x.e.visibleTo != null);
      c.shared = c.privateEntities.length ? c.entities.filter(x => x.e.visibleTo == null) : c.entities;
      c.sharedKey = c.shared.map(x => x.rev).join(',');
      c.deltas = new Map();
      cache.locations.set(loc, c);
    }
    return c;
  }

  function viewOf(p, cache) {
    const loc = locationOf(p);
    const c = locationCache(loc, cache);
    const shared = !c.privateEntities.some(({ e }) => canSee(e, p));
    const ents = shared ? c.shared : c.entities.filter(({ e }) => canSee(e, p));
    const visible = cache.frame.view(p);
    const peers = [];
    for (const q of visible.nearby) if (q !== p) peers.push(peerOf(q, cache));
    const across = [...visible.across]
      .sort((x, y) => x.player.id - y.player.id)
      .map((a) => ({ a, ...peerOf(a.player, cache) }));
    const readiness = privateReadinessProviders.size
      ? { ...c.readiness, ...readinessOf(privateReadinessProviders, loc, p) }
      : c.readiness;
    const locomotion = ctx.services.locomotionMods?.(p);
    // A negative revision distinguishes a projected peer from a same-scene peer.
    const peerKeys = peers.map((q) => q.rev);
    const peerIds = peers.map((q) => q.id);
    for (const q of across) {
      peerKeys.push(-q.rev);
      peerIds.push(q.id);
    }
    const sheet = sheetOf(p, cache);
    if (sheet.error) throw sheet.error;
    const { character, json } = sheet;
    const parts = [
      json,
      shared ? c.sharedKey : ents.map((x) => x.rev).join(','),
      peerKeys.join(','),
      readiness === c.readiness ? c.readinessJson : JSON.stringify(readiness),
      JSON.stringify(locomotion) ?? 'null',
    ];
    return { p, loc, ents, shared: shared ? c : null, peers, across, peerIds, peerKeys, readiness, locomotion, parts, character };
  }

  function entityMapOf(ents) {
    const map = new Map();
    for (const x of ents) {
      const id = x.v.id;
      if (id === undefined || id === null) return null;
      const key = String(id);
      if (map.has(key)) return null;
      map.set(key, { id, json: x.json });
    }
    return map;
  }

  /** Peer id -> diff key for a delta viewer, or null (duplicate ids) to always send full `peers`. */
  function peerMapOf(peerIds, peerKeys) {
    const map = new Map();
    for (let i = 0; i < peerIds.length; i++) {
      if (map.has(peerIds[i])) return null;
      map.set(peerIds[i], peerKeys[i]);
    }
    return map;
  }

  /**
   * Field-level change of one entity since the JSON the viewer last got: `{id, ...changed, $del?: [keys]}`,
   * or null when the whole record is as small. Memoized per sync: most viewers last got the same JSON.
   */
  function entityPatch(x, prevJson, cache) {
    let byPrev = cache.get(x);
    if (!byPrev) cache.set(x, (byPrev = new Map()));
    if (byPrev.has(prevJson)) return byPrev.get(prevJson);
    const old = JSON.parse(prevJson);
    const patch = { id: x.v.id };
    const del = [];
    let ok = true;
    for (const [k, v] of Object.entries(x.v)) {
      if (k[0] === '$') ok = false;
      if (v === undefined || v === old[k]) continue;
      const j = JSON.stringify(v);
      if (j !== undefined && j !== JSON.stringify(old[k])) patch[k] = v;
    }
    for (const k of Object.keys(old)) {
      const v = x.v[k];
      if (!Object.hasOwn(x.v, k) || v === undefined ||
          (v !== old[k] && JSON.stringify(v) === undefined)) del.push(k);
    }
    if (del.length) patch.$del = del;
    const out = ok && JSON.stringify(patch).length < x.json.length ? patch : null;
    byPrev.set(prevJson, out);
    return out;
  }

  /**
   * Per-entity delta `{ upsert?, patch?, remove? }` against the viewer's last-sent entities, or null to send
   * full `entities`. A changed entity goes as a field `patch` when that is smaller than the whole record.
   */
  function buildEntityDelta(ents, prevEntMap, cache) {
    // `cache` null: a client on the previous delta protocol (no `patch: true` at join). It gets changed entities
    // whole, and the full list on an order-only change, exactly as before.
    if (!prevEntMap) return null;
    const upsert = [];
    const patch = [];
    const seen = new Set();
    for (const x of ents) {
      const id = x.v.id;
      if (id === undefined || id === null) return null;
      const key = String(id);
      if (seen.has(key)) return null;
      seen.add(key);
      const prev = prevEntMap.get(key);
      if (prev && prev.json === x.json) continue;
      const pt = cache && prev && prev.id === id ? entityPatch(x, prev.json, cache) : null;
      if (pt) patch.push(pt);
      else upsert.push(x.v);
    }
    const remove = [];
    for (const [key, prev] of prevEntMap) {
      if (!seen.has(key)) remove.push(prev.id);
    }
    if (!cache && !upsert.length && !remove.length) return null;
    const delta = {};
    if (upsert.length) delta.upsert = upsert;
    if (patch.length) delta.patch = patch;
    if (remove.length) delta.remove = remove;
    return delta; // empty on an order-only change: `patch` clients keep entities keyed by id
  }

  /** Per-peer delta `{ upsert?, remove? }` against the viewer's last-sent peers, or null to send full `peers`. */
  function buildPeerDelta(view, prevPeerMap, slots) {
    if (!prevPeerMap) return null;
    const { peers, across, peerIds, peerKeys } = view;
    if (!view.peerMap) return null;
    const upsert = [];
    for (let i = 0; i < peerIds.length; i++) {
      if (prevPeerMap.get(peerIds[i]) === peerKeys[i]) continue;
      // Reuse a returning appearance only if the exact public projection
      // (including the sign for a projected peer) was delivered to this socket.
      if (slots && slots[peerSlot(peerIds[i])] === peerKeys[i]) {
        const { peer, a } = i < peers.length ? peers[i] : across[i - peers.length];
        upsert.push([peer.id, a ? r3(a.x) : peer.x, a ? r3(a.z) : peer.z, peer.yaw, peer.moving]);
      } else if (i < peers.length) upsert.push(peers[i].peer);
      else {
        const { a, peer } = across[i - peers.length];
        upsert.push({ ...peer, x: r3(a.x), z: r3(a.z), across: true });
      }
    }
    const remove = [];
    for (const id of prevPeerMap.keys()) if (!view.peerMap.has(id)) remove.push(id);
    const delta = {};
    if (upsert.length) delta.upsert = upsert;
    if (remove.length) delta.remove = remove;
    return delta;
  }

  /** The snapshot; with `prev` (a delta client) only changed fields, `entityDelta` and `peerDelta` within one location. */
  function messageOf(view, prev = null, cache = new Map()) {
    const { p, loc, ents, peers, across, readiness, locomotion, parts } = view;
    const prevParts = prev?.parts ?? null;
    const msg = { type: 'rpg', selfId: p.id };
    const want = (i) => !prevParts || prevParts[i] !== parts[i];
    const sameLoc = prev && prev.loc === loc;
    // `patch: true` at join: the client merges `peerDelta` and `entityDelta.patch`. A tab still running an older
    // client across a server reload joined without it and must keep getting what it understands.
    const patches = p.patch === true;
    if (want(0)) msg.character = view.character;
    if (want(1)) {
      // Skipped frames, older protocols and previous private lists may all
      // have different bases. Only reuse a patch against the same delivered map.
      const deltas = sameLoc && patches && prev.entMap ? view.shared?.deltas : null;
      let delta = deltas?.get(prev.entMap);
      if (delta === undefined) {
        delta = sameLoc ? buildEntityDelta(ents, prev.entMap, patches ? cache : null) : null;
        if (deltas) deltas.set(prev.entMap, delta);
      }
      if (delta) msg.entityDelta = delta;
      else msg.entities = ents.map((x) => x.v);
    }
    if (want(2)) {
      const delta = sameLoc && patches ? buildPeerDelta(view, prev.peerMap, prev.peerSlots) : null;
      if (delta) msg.peerDelta = delta;
      else {
        msg.peers = peers.map((q) => q.peer);
        for (const { a, peer } of across) msg.peers.push({ ...peer, x: r3(a.x), z: r3(a.z), across: true });
      }
    }
    if (want(3)) msg.readiness = readiness;
    if (want(4)) msg.locomotion = locomotion;
    return msg;
  }

  /** Builds the private snapshot for `p` (`cache` memoizes per-location work within one sync). */
  function rpgMessage(p) {
    return messageOf(viewOf(p, snapshotCache(createFrame())));
  }

  function readinessOf(providers, loc, viewer) {
    const out = {};
    for (const [name, fn] of providers) {
      try {
        const r = fn(loc, viewer);
        if (r && typeof r === 'object') out[name] = r;
      } catch (err) {
        out[name] = { status: 'failed', error: err?.message ?? String(err) };
      }
    }
    return out;
  }

  /** Sends rpg snapshots whose content changed. `list` defaults to every live player. */
  function sync(list, { force = false, frame = createFrame() } = {}) {
    const cache = snapshotCache(frame);
    const patchCache = new Map();
    const encode = opts.sendSnapshot ? snapshotEncoder() : null;
    if (encode && list === undefined) cache.sheets = new Map();
    for (const p of list ?? players.values()) {
      if (players.get(p.id) !== p) continue;
      const prev = lastSent.get(p);
      let view, msg;
      try {
        view = viewOf(p, cache);
        if (!force && prev && view.parts.every((part, i) => part === prev.parts[i])) continue;
        if (p.delta === true && p.patch === true) {
          view.peerMap = !force && prev?.parts[2] === view.parts[2]
            ? prev.peerMap : peerMapOf(view.peerIds, view.peerKeys);
        }
        msg = messageOf(view, !force && p.delta === true ? prev : null, patchCache);
      } catch (err) {
        log.error('[rpg] snapshot failed:', err);
        continue;
      }
      const accepted = encode ? opts.sendSnapshot(p, encode(msg, view.parts[0])) : send(p, msg);
      if (accepted === false) continue;
      let entMap = null;
      if (p.delta === true) {
        if (!force && prev?.parts[1] === view.parts[1]) entMap = prev.entMap;
        else if (view.shared) entMap = view.shared.entMap ??= entityMapOf(view.ents);
        else entMap = entityMapOf(view.ents);
      }
      // Never mutate a connection's appearance dictionary on a skipped send.
      let peerSlots;
      if (p.compact && view.peerMap) {
        peerSlots = msg.peers ? [] : prev?.peerSlots ?? [];
        for (const row of msg.peers ?? msg.peerDelta?.upsert ?? []) {
          const id = Array.isArray(row) ? row[0] : row.id;
          const slot = peerSlot(id);
          if (slot >= 0) peerSlots[slot] = view.peerMap.get(id);
        }
      }
      lastSent.set(p, {
        peerSlots,
        loc: view.loc,
        parts: view.parts,
        entMap,
        peerMap: view.peerMap ?? null,
      });
    }
  }

  function playersIn(locations) {
    return [...players.values()].filter((q) => locations.has(locationOf(q)));
  }

  // ---- lifecycle -------------------------------------------------------------------------------

  /** Prepares a freshly loaded player and runs join handlers (defaults for new/returning characters). */
  function join(p) {
    if (!isPlainObject(p.rpg)) p.rpg = {};
    if (typeof p.rpg.location !== 'string' || !p.rpg.location) p.rpg.location = defaultLocation;
    lastSent.delete(p);
    runAll(joinHandlers, [p], 'join');
    p.dirty = true;
  }

  /** Session replaced by a newer connection: the next snapshot must be sent in full. */
  function resetSync(p) {
    lastSent.delete(p);
    ctx.emit('connectionReset', { player: p });
  }

  /**
   * Runs leave handlers while `p` is still in `players`. Returns the players to save (p plus any
   * players the handlers marked dirty). Events are delivered after the handlers finish.
   */
  function leave(p) {
    if (txn) throw new Error('leave during an action');
    txn = { snaps: null, entitySnaps: null, affected: new Set([p]), events: [], undo: [], commit: [] };
    const t = txn;
    try {
      runAll(leaveHandlers, [p], 'leave');
    } finally {
      txn = null;
    }
    flushEvents(t.events.filter(([q]) => q !== p));
    return [...t.affected];
  }

  function tick(dtSeconds, nowMs = now()) {
    runAll(tickHandlers, [dtSeconds, nowMs], 'tick');
  }

  /**
   * Runs one action atomically. Returns `{ok:true}` or `{ok:false, error}` with a player-readable
   * message. On success all affected players are saved in one transaction and get fresh snapshots.
   */
  function act(p, verb, rawArgs) {
    if (!isValidVerb(verb)) return { ok: false, error: 'invalid action' };
    const handler = actions.get(verb);
    if (!handler) return { ok: false, error: `unknown action ${verb}` };
    if (txn) return { ok: false, error: 'another action is in progress' };
    let args;
    try {
      args = validateArgs(rawArgs);
    } catch (err) {
      return { ok: false, error: userMessage(err) };
    }
    return transact(p, verb, () => handler.fn(p, args), handler.tracked);
  }

  function transact(p, verb, run, tracked = false) {
    if (txn) return { ok: false, error: 'another action is in progress' };
    const loc = locationOf(p);
    txn = {
      snaps: new Map(),
      entitySnaps: new Map(),
      entityOrder: null,
      affected: new Set([p]),
      events: [],
      undo: [],
      commit: [],
      world: new Map(),
    };
    const t = txn;
    let error = null;
    let saveFailed = false;
    try {
      snap(p);
      if (!tracked) {
        for (const q of players.values()) if (q !== p && locationOf(q) === loc) snap(q);
        for (const e of entities.values()) if (e && e.location === loc) snapEntity(e);
      }
      run();
      saveFailed = true;
      save([...t.affected], [...t.world]);
      saveFailed = false;
      // A committed row supersedes a queued restock. A failed transaction must leave the restock queued.
      for (const k of t.world.keys()) pendingWorld.delete(k);
    } catch (err) {
      error = err;
    } finally {
      txn = null;
    }

    if (error) {
      for (let i = t.undo.length - 1; i >= 0; i--) {
        try {
          t.undo[i]();
        } catch (err) {
          log.error(`[rpg] rollback hook for ${verb} failed:`, err);
        }
      }
      for (const [q, snapshot] of t.snaps) restorePlayer(q, snapshot);
      for (const [e, clone] of t.entitySnaps) restoreInto(e, clone);
      if (t.entityOrder) {
        entities.clear();
        for (const [id, e] of t.entityOrder) entities.set(id, e);
      }
      if (saveFailed) {
        log.error(`[rpg] saving action ${verb} failed; rolled back:`, error);
        return { ok: false, error: 'could not save your progress; nothing changed, try again' };
      }
      if (!(error instanceof Error && (error.constructor === Error || error.expose))) {
        log.error(`[rpg] action ${verb} failed:`, error);
      }
      return { ok: false, error: userMessage(error) };
    }

    for (const q of t.affected) q.dirty = false; // full rows were just saved
    flushEvents(t.events);
    for (const fn of t.commit) {
      try {
        fn();
      } catch (err) {
        log.error(`[rpg] afterCommit for ${verb} failed:`, err);
      }
    }
    // The game loop coalesces observers on its next snapshot. Standalone
    // runtimes without a publisher still need to update the whole location.
    if (config.periodicSnapshots) sync(t.affected);
    else {
      const locs = new Set([loc]);
      for (const q of t.affected) locs.add(locationOf(q));
      sync(playersIn(locs));
    }
    return { ok: true };
  }

  return {
    ctx,
    entities,
    installed,
    /** Queued world-state rows (changed outside actions); `takePendingWorld()` hands them to a save. */
    takePendingWorld() {
      const rows = [...pendingWorld];
      pendingWorld.clear();
      return rows;
    },
    /** Puts rows back after a failed save, unless a newer value was queued meanwhile. */
    restorePendingWorld(rows) {
      for (const [k, v] of rows) if (!pendingWorld.has(k)) pendingWorld.set(k, v);
    },
    locationOf,
    sceneOf,
    join,
    leave,
    tick,
    act,
    sync,
    resetSync,
    createFrame,
    rpgMessage,
    hasAction: (verb) => actions.has(verb),
  };
}
