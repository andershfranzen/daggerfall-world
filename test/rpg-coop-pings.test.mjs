// Unit + protocol tests for In-World Co-op Pings (server + client pure helpers).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PING_KINDS,
  PING_COOLDOWN_MS,
  MAX_ACTIVE_PINGS_PER_PLAYER,
  PING_TTL_MS,
  validatePingInput,
  checkPingCooldown,
  pruneExpiredPings,
  enforcePlayerPingCap,
  selectPingRecipients,
} from '../server/rpg/social/pings.js';
import { install } from '../server/rpg/social.js';
import { createRpgRuntime } from '../server/rpg/runtime.js';
import * as socialFeature from '../server/rpg/social.js';
import {
  parsePingCommand,
  raycastCrosshair,
  resolvePingPlacement,
  describePingRelative,
  buildCompassMarkers,
  formatPingHudText,
  hasReadiedSpell,
} from '../client/gameplay/coop-pings.js';

function makeRuntime({ sameScene } = {}) {
  let clock = 10_000;
  const players = new Map();
  const actions = new Map();
  const hooks = { join: [], leave: [], tick: [], events: new Map() };
  const inbox = new Map();

  const ctx = {
    players,
    entities: new Map(),
    services: {},
    now: () => clock,
    dirty: () => {},
    sameScene: sameScene ?? ((a, b) => (a.sceneId ?? 'public') === (b.sceneId ?? 'public')),
    notify: (p, event) => (inbox.get(p.id) ?? inbox.set(p.id, []).get(p.id)).push(event),
    nearby: () => {},
    onJoin: (fn) => hooks.join.push(fn),
    onLeave: (fn) => hooks.leave.push(fn),
    onTick: (fn) => hooks.tick.push(fn),
    onAction: (verb, fn) => actions.set(verb, fn),
    on: (name, fn) => (hooks.events.get(name) ?? hooks.events.set(name, []).get(name)).push(fn),
    emit: (name, payload) => {
      for (const fn of hooks.events.get(name) ?? []) fn(payload);
    },
  };

  const feature = install(ctx);

  function act(p, verb, args = {}) {
    const fn = actions.get(verb);
    if (!fn) throw new Error(`no action ${verb}`);
    fn(p, args);
  }

  function join(id, name, { location = 'town:Daggerfall/Gothway Garden', sceneId = 'public', ...rest } = {}) {
    const p = {
      id,
      name,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      moving: false,
      sceneId,
      rpg: { location, gold: 100, inventory: [], equipment: {}, ...rest },
    };
    players.set(id, p);
    for (const fn of hooks.join) fn(p);
    return p;
  }

  function leave(p) {
    players.delete(p.id);
    for (const fn of hooks.leave) fn(p);
  }

  function advance(ms) {
    clock += ms;
    for (const fn of hooks.tick) fn(ms / 1000, clock);
  }

  const events = (p) => inbox.get(p.id) ?? [];
  const pingEvents = (p) => events(p).filter((e) => e.kind === 'social.ping');
  const clearEvents = (p) => events(p).filter((e) => e.kind === 'social.ping.clear');

  return { ctx, feature, act, join, leave, advance, events, pingEvents, clearEvents };
}

test('pure helpers: validatePingInput accepts all kinds, rounds coordinates, cleans labels, and rejects invalid inputs', () => {
  assert.deepEqual(PING_KINDS, ['rally', 'enemy', 'door', 'loot']);

  const def = validatePingInput({ x: 1.23456, y: 2.5, z: -8.9999 });
  assert.deepEqual(def, { kind: 'rally', x: 1.235, y: 2.5, z: -9, label: '' });

  const enemy = validatePingInput({ kind: ' ENEMY ', x: 10, y: 0, z: -4, label: '  Skeleton\u202e  Archer\n ' });
  assert.deepEqual(enemy, { kind: 'enemy', x: 10, y: 0, z: -4, label: 'Skeleton Archer' });

  for (const kind of PING_KINDS) {
    assert.equal(validatePingInput({ kind, x: 0, y: 0, z: 0 }).kind, kind);
  }

  assert.throws(() => validatePingInput(null), /Invalid ping/);
  assert.throws(() => validatePingInput({ kind: 'invalid', x: 0, y: 0, z: 0 }), /ping kind/);
  assert.throws(() => validatePingInput({ kind: '', x: 0, y: 0, z: 0 }), /ping kind/);
  assert.throws(() => validatePingInput({ kind: 42, x: 0, y: 0, z: 0 }), /ping kind/);
  assert.throws(() => validatePingInput({ kind: 'rally', x: NaN, y: 0, z: 0 }), /finite/);
  assert.throws(() => validatePingInput({ kind: 'rally', x: 0, y: Infinity, z: 0 }), /finite/);
  assert.throws(() => validatePingInput({ kind: 'rally', x: '1', y: 0, z: 0 }), /finite/);
  assert.throws(() => validatePingInput({ kind: 'rally', x: 0, y: 0 }), /finite/);
  assert.throws(() => validatePingInput({ kind: 'rally', x: 2_000_000, y: 0, z: 0 }), /finite/);
  assert.throws(() => validatePingInput({ kind: 'rally', x: 0, y: 0, z: 0, label: 123 }), /text/);
});

test('pure helpers: cooldown, TTL expiry, per-player cap, and recipient filtering', () => {
  assert.deepEqual(checkPingCooldown(undefined, 5_000), { ok: true, retryAfterMs: 0 });
  assert.equal(checkPingCooldown(5_000, 6_000, PING_COOLDOWN_MS).ok, false);
  assert.equal(checkPingCooldown(5_000, 6_000, PING_COOLDOWN_MS).retryAfterMs, 500);
  assert.deepEqual(checkPingCooldown(5_000, 6_500, PING_COOLDOWN_MS), { ok: true, retryAfterMs: 0 });

  const { active, expired } = pruneExpiredPings([
    { id: 'a', expiresAt: 10_000 },
    { id: 'b', expiresAt: 10_001 },
  ], 10_000);
  assert.deepEqual(active.map((x) => x.id), ['b']);
  assert.deepEqual(expired.map((x) => x.id), ['a']);

  const capped = enforcePlayerPingCap([
    { id: 'p1', fromId: 1 },
    { id: 'o1', fromId: 2 },
    { id: 'p2', fromId: 1 },
    { id: 'p3', fromId: 1 },
    { id: 'p4', fromId: 1 },
  ], 1, MAX_ACTIVE_PINGS_PER_PLAYER);
  assert.deepEqual(capped.evicted.map((x) => x.id), ['p1']);
  assert.deepEqual(capped.kept.map((x) => x.id), ['o1', 'p2', 'p3', 'p4']);

  const a = { id: 1, rpg: { location: 'town:Daggerfall/Gothway Garden' }, sceneId: 'inst-1' };
  const b = { id: 2, rpg: { location: 'town:Daggerfall/Gothway Garden' }, sceneId: 'inst-1' };
  const c = { id: 3, rpg: { location: 'town:Daggerfall/Gothway Garden' }, sceneId: 'inst-2' };
  const d = { id: 4, rpg: { location: 'town:Wayrest/Wayrest' }, sceneId: 'inst-1' };
  const e = { id: 5, rpg: { location: 'town:Daggerfall/Gothway Garden' }, sceneId: 'inst-1' };
  const players = new Map([a, b, c, d, e].map((p) => [p.id, p]));
  const party = { id: 'party_1', members: new Map([[1, a], [2, b], [3, c], [4, d]]) };

  assert.deepEqual(selectPingRecipients(players, a, null).map((p) => p.id), [1]);
  assert.deepEqual(
    selectPingRecipients(players, a, party, {
      locationOf: (p) => p.rpg.location,
      sameScene: (x, y) => x.sceneId === y.sceneId,
    }).map((p) => p.id),
    [1, 2],
  );
});

test('protocol: solo ping broadcasts only to sender and party ping broadcasts only to same-location same-scene party members', () => {
  const rt = makeRuntime();
  const ada = rt.join(1, 'Ada');
  const bram = rt.join(2, 'Bram');
  const cyra = rt.join(3, 'Cyra', { location: 'town:Wayrest/Wayrest' });
  const dain = rt.join(4, 'Dain', { sceneId: 'dungeon-inst-2' });
  const bystander = rt.join(5, 'Bystander');

  // Solo self-marking: only Ada gets the ping.
  rt.act(ada, 'social.ping', { kind: 'loot', x: 5.5, y: 0, z: -12.25, label: 'Hidden chest' });
  assert.equal(rt.pingEvents(ada).length, 1);
  assert.equal(rt.pingEvents(ada)[0].ping.kind, 'loot');
  assert.equal(rt.pingEvents(ada)[0].ping.label, 'Hidden chest');
  assert.equal(rt.pingEvents(bystander).length, 0);
  assert.equal(rt.pingEvents(bram).length, 0);

  // Form party: Ada + Bram (same scene) + Cyra (other town) + Dain (other instance/scene).
  rt.act(ada, 'party.invite', { targetId: bram.id });
  rt.act(bram, 'party.accept', { fromId: ada.id });
  rt.act(ada, 'party.invite', { targetId: cyra.id });
  rt.act(cyra, 'party.accept', { fromId: ada.id });
  rt.act(ada, 'party.invite', { targetId: dain.id });
  rt.act(dain, 'party.accept', { fromId: ada.id });

  rt.advance(PING_COOLDOWN_MS);
  rt.act(ada, 'social.ping', { kind: 'enemy', x: 14, y: 1.5, z: -6, label: 'Skeleton' });

  assert.equal(rt.pingEvents(ada).length, 2);
  assert.equal(rt.pingEvents(bram).length, 1);
  assert.equal(rt.pingEvents(bram)[0].ping.kind, 'enemy');
  assert.equal(rt.pingEvents(bram)[0].ping.fromName, 'Ada');
  assert.equal(rt.pingEvents(cyra).length, 0, 'party member in another location does not get ping');
  assert.equal(rt.pingEvents(dain).length, 0, 'party member in another scene/instance does not get ping');
  assert.equal(rt.pingEvents(bystander).length, 0, 'non-party bystander in same location does not get ping');
});

test('protocol: rate limiting (1.5s cooldown), max active cap (3), TTL expiry (18s), and social.ping.clear', () => {
  const rt = makeRuntime();
  const ada = rt.join(1, 'Ada');
  const bram = rt.join(2, 'Bram');
  rt.act(ada, 'party.invite', { targetId: bram.id });
  rt.act(bram, 'party.accept', { fromId: ada.id });

  // 1st ping succeeds; immediate 2nd ping is rejected by 1.5s cooldown.
  rt.act(ada, 'social.ping', { kind: 'rally', x: 1, y: 0, z: 1 });
  assert.throws(() => rt.act(ada, 'social.ping', { kind: 'door', x: 2, y: 0, z: 2 }), /Slow down/);

  // Wait 1.49s -> still blocked; wait 0.02s more -> allowed.
  rt.advance(PING_COOLDOWN_MS - 10);
  assert.throws(() => rt.act(ada, 'social.ping', { kind: 'door', x: 2, y: 0, z: 2 }), /Slow down/);
  rt.advance(10);
  rt.act(ada, 'social.ping', { kind: 'door', x: 2, y: 0, z: 2 });

  // Place 3rd and 4th pings -> active cap stays 3, 1st ping evicted.
  rt.advance(PING_COOLDOWN_MS);
  rt.act(ada, 'social.ping', { kind: 'loot', x: 3, y: 0, z: 3 });
  const firstId = rt.pingEvents(ada)[0].ping.id;
  assert.equal(rt.feature.coopPings.getActivePings().length, 3);

  rt.advance(PING_COOLDOWN_MS);
  rt.act(ada, 'social.ping', { kind: 'enemy', x: 4, y: 0, z: 4 });
  assert.equal(rt.feature.coopPings.getActivePings().length, 3);
  const fourthEvent = rt.pingEvents(bram).at(-1);
  assert.deepEqual(fourthEvent.removedIds, [firstId], 'oldest ping evicted and reported');
  assert.ok(!rt.feature.coopPings.getActivePings().some((p) => p.id === firstId));

  // Bram cannot clear Ada's ping by id.
  const latestAdaId = fourthEvent.ping.id;
  assert.throws(() => rt.act(bram, 'social.ping.clear', { id: latestAdaId }), /no longer active/);

  // Ada clears one specific ping -> broadcast to both Ada and Bram.
  rt.act(ada, 'social.ping.clear', { id: latestAdaId });
  assert.equal(rt.feature.coopPings.getActivePings().length, 2);
  assert.deepEqual(rt.clearEvents(bram).at(-1).ids, [latestAdaId]);

  // Remaining pings expire after 18s TTL.
  rt.advance(PING_TTL_MS + 100);
  assert.equal(rt.feature.coopPings.getActivePings().length, 0);
  assert.equal(rt.feature.coopPings.listForPlayer(bram).length, 0);
});

test('protocol: real RPG runtime integration + disconnect clears player pings for party', () => {
  const players = new Map();
  const sent = new Map();
  const rt = createRpgRuntime({
    players,
    features: [socialFeature],
    log: { error() {}, warn() {}, log() {} },
    save() {},
    send(p, msg) {
      (sent.get(p.id) ?? sent.set(p.id, []).get(p.id)).push(msg);
    },
  });

  const a = { id: 1, name: 'Ada', x: 0, y: 0, z: 0, yaw: 0, moving: false, rpg: {} };
  const b = { id: 2, name: 'Bram', x: 2, y: 0, z: -2, yaw: 0, moving: false, rpg: {} };
  players.set(1, a);
  players.set(2, b);
  rt.join(a);
  rt.join(b);

  assert.equal(rt.act(a, 'party.invite', { targetId: 2 }).error, undefined);
  assert.equal(rt.act(b, 'party.accept', { fromId: 1 }).error, undefined);
  assert.equal(rt.act(a, 'social.ping', { kind: 'door', x: 8, y: 0, z: -5, label: 'North Gate' }).error, undefined);

  const bPings = (sent.get(2) ?? []).filter((m) => m.type === 'gameEvent' && m.event.kind === 'social.ping');
  assert.equal(bPings.length, 1);
  assert.equal(bPings[0].event.ping.label, 'North Gate');

  // Invalid ping returns a clean runtime error without throwing.
  const bad = rt.act(a, 'social.ping', { kind: 'bogus', x: 0, y: 0, z: 0 });
  assert.match(bad.error, /ping kind/);

  // Leaving clears active pings and notifies party.
  rt.leave(a);
  players.delete(1);
  const bClears = (sent.get(2) ?? []).filter((m) => m.type === 'gameEvent' && m.event.kind === 'social.ping.clear');
  assert.equal(bClears.length, 1);
  assert.deepEqual(bClears[0].event.ids, [bPings[0].event.ping.id]);
});

test('client helpers: /ping command parsing, smart placement, raycast, compass markers, and HUD text', () => {
  assert.equal(parsePingCommand('hello world'), null);
  assert.equal(parsePingCommand('/p rally'), null);
  assert.deepEqual(parsePingCommand('/ping'), { action: 'ping', kind: null, label: '' });
  assert.deepEqual(parsePingCommand('/ping enemy Watch the archway'), { action: 'ping', kind: 'enemy', label: 'Watch the archway' });
  assert.deepEqual(parsePingCommand('/ping gate North'), { action: 'ping', kind: 'door', label: 'North' });
  assert.deepEqual(parsePingCommand('/ping chest Gold pile'), { action: 'ping', kind: 'loot', label: 'Gold pile' });
  assert.deepEqual(parsePingCommand('/ping Regroup at inn'), { action: 'ping', kind: 'rally', label: 'Regroup at inn' });
  assert.deepEqual(parsePingCommand('/ping clear'), { action: 'clear' });

  // Crosshair raycast hits wall when canSee turns false at z = -10.
  const wallHit = raycastCrosshair({
    camera: { x: 0, y: 1.7, z: 0, yaw: 0, pitch: 0 },
    canSee: (_x1, _z1, _x2, z2) => z2 > -10,
    groundAt: () => 0,
  });
  assert.ok(wallHit.z <= -9.5 && wallHit.z >= -10.2, `expected wall near z=-10, got ${wallHit.z}`);

  // Smart placement targets monster -> 'enemy'.
  const smartEnemy = resolvePingPlacement({
    target: 'm1',
    entity: () => ({ id: 'm1', kind: 'monster', name: 'Skeleton', x: 6, y: 0, z: -8, hp: 20 }),
    camera: { x: 0, y: 1.7, z: 0, yaw: 0, pitch: 0 },
  });
  assert.deepEqual(smartEnemy, { kind: 'enemy', x: 6, y: 0, z: -8, label: 'Skeleton' });

  // Relative direction arrow + distance.
  assert.deepEqual(describePingRelative({ x: 0, z: 0, yaw: 0 }, { x: 0, z: -18 }), { distance: 18, arrow: '↑' });
  assert.deepEqual(describePingRelative({ x: 0, z: 0, yaw: 0 }, { x: 10, z: 0 }), { distance: 10, arrow: '→' });
  assert.deepEqual(describePingRelative({ x: 0, z: 0, yaw: 0 }, { x: 0, z: 12 }), { distance: 12, arrow: '↓' });

  // Compass marker payload + HUD text.
  const payload = buildCompassMarkers([
    { id: 'w1', kind: 'rally', x: 4, y: 0, z: -14, label: 'Gate', fromName: 'Bram', expiresAt: 50_000 },
    { id: 'w2', kind: 'loot', x: 1, y: 0, z: -2, label: '', fromName: 'Ada', expiresAt: 10_000 },
  ], 20_000);
  assert.equal(payload.source, 'coop-pings');
  assert.equal(payload.markers.length, 1);
  assert.equal(payload.markers[0].id, 'w1');
  assert.equal(payload.markers[0].label, 'Rally: Gate');

  assert.equal(
    formatPingHudText({ kind: 'rally', fromName: 'Ally', label: '' }, 18),
    '[Ally] marked Rally · 18m',
  );
  assert.equal(
    formatPingHudText({ kind: 'enemy', fromName: 'Bram', label: 'Skeleton' }, 12),
    '[Bram] marked Enemy (Skeleton) · 12m',
  );

  assert.equal(hasReadiedSpell({ character: { magic: { selected: null, readySpell: null } } }), false);
  assert.equal(hasReadiedSpell({ character: { magic: { selected: 'std:1' } } }), true);
});
