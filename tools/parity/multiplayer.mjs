// Opt-in loopback test. Two account clients exercise private and shared state while a
// separate process drives guest movement. Never opens an operator database or endpoint.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { Connection } from '../../client/lib/net.js';
import { mergeRpg } from '../../client/gameplay/api.js';
import { CharacterDraft } from '../../client/gameplay/character/draft.js';
import { EIGHT_TOWNS, sendAndWait } from '../profile-server-capacity.mjs';
import { accountSession, LiveClient, localArena2, readPersisted, startLiveWorld, tempDir,
  discoverFeatures, withWorldClock, ROOT } from '../../test/support/rpg-session.mjs';

const total = Number(process.argv.find(arg => arg.startsWith('--players='))?.slice(10) ?? 202);
assert.ok(Number.isInteger(total) && total >= 3 && total <= 2000, 'use --players=3..2000');
const drill = process.argv.includes('--active-accounts');
const additional = drill ? ['Cerys', 'Daria', 'Esmond'] : [];
const guestCount = total - 2 - additional.length;
assert.ok(guestCount > 0, 'use at least six players with --active-accounts');
const arena2Dir = localArena2();
assert.ok(arena2Dir, 'installed ARENA2 required');
const { features, errors } = await discoverFeatures();
assert.deepEqual(errors, []);
const out = join(ROOT, 'progress/parity/multiplayer');
mkdirSync(out, { recursive: true });
rmSync(join(out, 'report.json'), { force: true });
const tmp = tempDir('dfw-multiplayer-');
const wodPath = join(tmp.dir, 'empty');
mkdirSync(wodPath);
const config = { dir: tmp.dir, arena2Dir, wodPath, allowGuests: true,
  features: withWorldClock(features, { epochMs: Date.now() }) };
const clients = new Set();
const child = fork(new URL('../profile-server-capacity.mjs', import.meta.url), ['--role=clients']);
const request = (cmd, reply, fields) => sendAndWait(child, { cmd, ...fields }, reply, 180_000);
const lag = monitorEventLoopDelay({ resolution: 5 });
let world;
const round = value => Math.round(value * 100) / 100;
const actions = [];
async function act(c, verb, args, expected = true) {
  const start = performance.now();
  const r = await c.act(verb, args);
  actions.push(performance.now() - start);
  assert.equal(r.ok, expected, verb + ' ' + (r.error ?? 'unexpectedly succeeded'));
  return r;
}
async function connect(username, register = false) {
  const jar = await accountSession(world.base, username, undefined, register ? '/api/register' : '/api/login');
  assert.ok(jar.cookie, 'account HTTP ' + jar.status);
  const c = new LiveClient(world.port, { cookie: jar.cookie, origin: world.base });
  clients.add(c);
  await c.opened;
  c.send({ type: 'join', name: username, account: true });
  c.welcome = await c.next(m => m.type === 'welcome', 'welcome', 20_000);
  await c.stateWhere(m => !!m.character);
  if (register) {
    const draft = new CharacterDraft(username);
    draft.race = 'Breton';
    draft.gender = 'Female';
    draft.chooseClass('Warrior');
    await act(c, 'character.roll', draft.rollRequest());
    draft.syncRoll((await c.stateWhere(m => m.character.character.draft)).character.character.draft);
    for (const k of ['attributes', 'skills']) draft.autoDistribute(k);
    await act(c, 'character.create', draft.createRequest());
    const made = await c.stateWhere(m => m.character.character.created);
    c.send({ type: 'arrived' });
    const tutor = made.character.quests.active.find(q => q.name === '_TUTOR__');
    await act(c, 'quest.answer', { uid: tutor.uid, yes: false });
  }
  return c;
}
// Replace the registration socket with the actual Play client protocol, including
// the arrival handshake and compact decoder. The three observers stay in the
// giver's tavern during the delivery and change their public stance together.
async function takeover(name, previous) {
  const { cookie } = await accountSession(world.base, name, undefined, '/api/login');
  assert.ok(cookie);
  class LocalSocket extends WebSocket {
    constructor(url) { super(url, { headers: { Cookie: cookie, Origin: world.base } }); }
  }
  const conn = new Connection('ws://127.0.0.1:' + world.port + '/ws', { WebSocketImpl: LocalSocket });
  clients.add(conn);
  const c = { name, id: previous.welcome.id, conn, leaks: 0, poses: 0, gold: previous.state.character.gold };
  conn.onRpg = msg => { c.state = mergeRpg(c.state, msg); };
  conn.onState = players => { if (players.some(p => p.id === String(c.id))) c.poses++; };
  const joined = conn.connect({ name, account: true });
  conn.ws.on('message', data => { if (data.includes('A0C00Y14-')) c.leaks++; });
  assert.equal((await joined).id, String(c.id));
  assert.equal((await previous.closed).code, 4000, 'old session replaced');
  assert.equal(conn.sendArrived(), true);
  return c;
}

async function exerciseAccounts(group) {
  if (!group.length) return;
  const times = [];
  for (let round = 0; round < 12; round++) {
    await Promise.all(group.map(async (c, i) => {
      c.ready = (round + i) % 2 === 0;
      const start = performance.now();
      const result = await c.conn.sendAction('combat.ready', { ready: c.ready });
      times.push(performance.now() - start);
      assert.equal(result.ok, true, result.error);
    }));
    const current = () => group.every(c => c.state?.character?.readied === c.ready &&
      group.every(other => other === c || c.state.peers.some(p => p.id === other.id && p.readied === other.ready)));
    const deadline = performance.now() + 4000;
    while (!current() && performance.now() < deadline) await delay(20);
    assert.ok(current(), 'every observer received all three public stances');
    await delay(250);
  }
  times.sort((a, b) => a - b);
  return { actions: times.length, p95Ms: round(times[Math.ceil(times.length * 0.95) - 1]) };
}

async function closeWorld() {
  await Promise.all([...clients].map(c => c.close()));
  clients.clear();
  await world?.close();
  world = null;
}
async function exercise() {
  world = await startLiveWorld(config);
  const { runtime } = world.server;
  const { services: s, players } = runtime.ctx;
  await s.quests.openingReady;
  let a = await connect('Aldora', true);
  const b = await connect('Brannoc', true);
  const player = c => players.get(c.welcome.id);
  const town = EIGHT_TOWNS[0];
  const towns = EIGHT_TOWNS.slice(0, guestCount);
  await Promise.all(towns.map(async id => {
    const [area] = await Promise.all([s.collision.whenSettled(id), s.npcs.ready(id)]);
    assert.equal(area.status, 'ready', id);
    assert.equal(s.npcs.status(id).status, 'ready', id);
  }));
  await s.interiors.survey(town);
  const jobs = await s.npcs.workAt(town, a.welcome.id);
  const tavern = jobs.find(j => j.group === 'Commoners' && s.portals.into(j.interior)?.meta?.buildingType === 15)?.interior;
  assert.ok(tavern, 'Gothway Garden tavern with Commoners work');
  // Stage travel, leaving the offer list, private recipients and payouts under server control.
  async function visit(location, at = s.portals.into(location).entrances[0].enter) {
    const portal = s.portals.into(location);
    await Promise.all([s.collision.whenSettled(location), s.npcs.ready(location)]);
    const spot = s.collision.nearestClear(location, at.x, at.z + 0.6, 2, at.y) ?? at;
    const y = s.collision.groundAt(location, spot.x, spot.z, at.y) ?? at.y;
    for (const c of [a, b]) {
      s.portals.transfer(player(c), { location, x: spot.x, z: spot.z, y, yaw: 0 }, { portal });
      c.send({ type: 'arrived' });
    }
    runtime.sync([player(a), player(b)]);
    await Promise.all([a, b].map(c => c.stateWhere(m => m.character.location === location &&
      m.peers.some(p => p.id === (c === a ? b : a).welcome.id), 'both in ' + location)));
  }
  await visit(tavern);
  const findGiver = m => m.entities.find(e => e.questGiver && e.questGroup === 'Commoners');
  const giver = findGiver(await a.stateWhere(findGiver, 'commoner on duty'));
  await visit(tavern, giver);
  const group = [];
  for (const name of additional) {
    const observer = await connect(name, true);
    const portal = s.portals.into(tavern);
    s.portals.transfer(player(observer), { location: tavern, ...portal.entrances[0].enter }, { portal });
    group.push(await takeover(name, observer));
  }
  console.log('Joining ' + (guestCount) + ' guests');
  await request('connect', 'connected', { port: world.port, count: guestCount });
  assert.equal(players.size, total);
  const guestIds = [];
  let i = 0;
  for (const p of players.values()) {
    if (p.accountId != null) continue;
    guestIds.push(p.id);
    p.rpg.location = towns[i % towns.length];
    p.x = Math.cos(i) * (4 + i % 20);
    p.z = Math.sin(i) * (4 + i % 20);
    p.dirty = true;
    i++;
  }
  assert.equal(i, guestCount);
  await request('start-moving', 'moving');
  await delay(3000);
  assert.equal(players.size, total);
  const tick = runtime.tick;
  let ticks = 0;
  runtime.tick = function (...args) { ticks++; return tick.apply(this, args); };
  actions.length = 0;
  await request('begin-measure', 'measuring', { privateMarker: 'A0C00Y14-' });
  const start = performance.now();
  lag.enable();
  const gold = c => c.state.character.gold;
  const initialA = gold(a), initialB = gold(b);
  let uid, dest;
  for (let n = 1; n <= 500; n++) {
    a.cursor = a.messages.length;
    await act(a, 'quest.request', { targetId: giver.id });
    const { offerId } = (await a.next(m => m.event?.kind === 'questOffer')).event;
    if (offerId.startsWith('A0C00Y14-')) {
      const { places, people } = player(a).rpg.quests.offer.inst;
      dest = places[people['p.01'].place]?.interior;
      if (dest && dest !== tavern) { uid = offerId; break; }
    }
    await act(a, 'quest.refuse', { offerId });
    await delay(240);
  }
  assert.ok(uid, 'no cross-building delivery in 500 draws');
  await act(b, 'quest.accept', { offerId: uid }, false);
  await act(a, 'quest.accept', { offerId: uid });
  const active = m => m.character.quests.active.find(q => q.uid === uid);
  const q = active(await a.stateWhere(active));
  const paid = q.items['i.08'].gold;
  assert.ok(paid > 0);
  const old = a;
  a = await connect('Aldora');
  await old.closed;
  assert.ok(Object.values(active(a.state).items).some(item => item.held), 'parcel after session takeover');
  await visit(dest);
  const recipient = m => m.entities.find(e => e.quest && e.kind === 'npc' && e.name === q.people['p.01'].name);
  const npc = recipient(await a.stateWhere(recipient, 'private recipient'));
  await visit(dest, npc);
  await act(b, 'npc.talk', { targetId: npc.id }, false);
  await act(a, 'npc.talk', { targetId: npc.id });
  await a.stateWhere(m => m.character.gold === initialA + paid, 'delivery payment');
  await act(a, 'rest.start', { mode: 'loiter', hours: 1 });
  const done = m => m.character.quests.done.filter(d => d.uid === uid).map(d => d.result);
  await a.stateWhere(m => done(m).length, 'journal');
  await act(a, 'quest.accept', { offerId: uid }, false);
  assert.deepEqual(done(a.state), ['success']);
  const rewards = [...old.messages, ...a.messages].filter(m => m.event?.uid === uid && m.event.kind === 'questReward');
  assert.deepEqual(rewards.map(m => m.event.gold).filter(Boolean), [paid]);
  assert.equal(gold(a), initialA + paid);
  assert.equal(gold(b), initialB);
  assert.ok(!b.messages.some(m => m.entities?.some(e => e.id === npc.id) ||
    m.event?.uid === uid || m.event?.offerId === uid || m.character?.quests?.active.some(x => x.uid === uid)));
  console.log('Private delivery paid once, observer excluded');
  // Stage the enemy, both damage contributions and a known drop. The competing
  // claims go through real sockets, including the eligibility and distance checks.
  const p = player(a);
  const foe = s.createEnemy(dest, 1, p.x, p.z, { y: p.rpg.portal.footY, origin: 'fixture' });
  assert.ok(foe?.hp > 1);
  const see = async predicate => Promise.all([a, b].map(c => c.stateWhere(m =>
    m.entities.some(e => e.id === foe.id && predicate(e)), 'shared enemy')));
  await see(e => !e.dead);
  const hp = foe.hp;
  s.damageEntity(player(a), foe, 1);
  await see(e => e.hp === hp - 1);
  s.damageEntity(player(b), foe, foe.hp);
  foe._loot = [{ template: 'gold', quantity: 17 }];
  foe.lootable = true;
  await see(e => e.dead && e.lootable);
  const claims = await Promise.all([a, b].map(c => c.act('combat.loot', { targetId: foe.id })));
  assert.equal(claims.filter(r => r.ok).length, 1, JSON.stringify(claims));
  assert.match(claims.find(r => !r.ok).error, /already been searched/);
  const finalGold = [initialA + paid, initialB].map((v, j) => v + (claims[j].ok ? 17 : 0));
  await Promise.all([a, b].map((c, j) => c.stateWhere(m => m.character.gold === finalGold[j])));
  const activity = await exerciseAccounts(group);
  for (const c of group) {
    assert.equal(c.leaks, 0, 'no private marker in any observer packet');
    assert.ok(c.poses && c.conn.joined);
    assert.equal(c.state.character.gold, c.gold);
    assert.equal(readPersisted(world.dbPath, c.id).rpg.readied, c.ready);
  }
  await delay(Math.max(0, 12_000 - (performance.now() - start)));
  const seconds = (performance.now() - start) / 1000;
  const tickHz = round(ticks / seconds);
  lag.disable();
  const { metrics: guests } = await request('end-measure', 'metrics');
  assert.equal(guests.disconnects, 0);
  assert.equal(guests.privateMessages, 0, 'private quest marker leaked to a guest');
  assert.equal(players.size, total);
  assert.equal(guests.clients, guestCount);
  assert.ok(guests.byTypeMsgPerSec.stateDelta > 0, 'movement reached the guest process');
  const rssMiB = round(process.memoryUsage().rss / 2 ** 20);
  actions.sort((a, b) => a - b);
  const metrics = { node: process.version, players: total, accounts: group.length + 2, activity, towns: towns.length, seconds: round(seconds), tickHz,
    eventLoopP99Ms: round(lag.percentile(99) / 1e6), rssMiB, questActions: actions.length,
    questActionP95Ms: round(actions[Math.ceil(actions.length * 0.95) - 1]), guests };
  const ids = [a, b].map(c => c.welcome.id);
  for (const [j, id] of ids.entries()) assert.equal(readPersisted(world.dbPath, id).rpg.gold, finalGold[j]);
  // Require a periodic save of the background movement before shutdown can flush it.
  const savedYaw = [];
  for (const id of new Set([guestIds[0], guestIds.at(-1)])) {
    const row = readPersisted(world.dbPath, id);
    assert.equal(row?.rpg.location, players.get(id).rpg.location);
    savedYaw.push(row.yaw);
  }
  assert.ok(savedYaw.some(yaw => yaw !== 0), 'guest movement saved');
  console.log('One shared loot claim, saved balances. Restarting on the same SQLite files');
  await request('stop', 'stopped');
  await closeWorld();
  world = await startLiveWorld(config);
  const restored = [await connect('Aldora'), await connect('Brannoc')];
  assert.deepEqual(restored.map(c => c.welcome.id), ids);
  assert.deepEqual(restored.map(gold), finalGold);
  assert.deepEqual(restored.map(c => done(c.state)), [['success'], []]);
  assert.ok(!restored.some(c => active(c.state)));
  for (const c of group) {
    const back = await connect(c.name);
    assert.equal(back.welcome.id, c.id);
    assert.equal(back.state.character.readied, c.ready);
    assert.equal(gold(back), c.gold);
    assert.deepEqual(done(back.state), []);
  }
  return { metrics, quest: 'A0C00Y14', reward: paid, lootClaims: 1, coldRestart: true };
}
try {
  const report = await exercise();
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} finally {
  lag.disable();
  if (child.connected) child.kill();
  try { await closeWorld(); } finally { tmp.remove(); }
}
