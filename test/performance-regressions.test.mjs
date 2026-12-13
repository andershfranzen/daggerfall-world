import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRpgRuntime, DEFAULT_LOCATION } from '../server/rpg/runtime.js';
import { createGeometryPool } from '../server/rpg/collision/geometry-pool.js';
import { arena2Files } from '../server/rpg/collision/arena2.js';
import { AreaCache } from '../server/rpg/collision/areas.js';
import { loadTown } from '../client/world/town.js';
import { loadDungeon, loadInterior, openWorldData } from '../client/world/interiors/index.js';
import { worldFromTown } from '../client/gameplay/collision/world.js';
import { createHiscoresService } from '../server/hiscores/index.js';
import { createGameplayApi, mergeRpg } from '../client/gameplay/api.js';

function player(id, x = 0) {
  return { id, name: 'Player' + id, x, z: 0, yaw: 0, delta: true, patch: true,
    rpg: { location: DEFAULT_LOCATION, gold: 10 } };
}

test('one frame shares visibility and skips arrivals, private scenes and far peers except priority contacts', () => {
  const people = [player(1), player(2, 1), player(3, 5), player(4, 200), player(5, 300), player(6), player(7)];
  people[5].arriving = true;
  const players = new Map(people.map(p => [p.id, p]));
  const rt = createRpgRuntime({
    players, send() {}, save() {}, config: { aoiThreshold: 2, aoiRadius: 2, maxVisiblePeers: 3 },
    services: {
      partyOf: () => ({ memberIds: [1, 4] }), tradePartnerOf: () => 5,
      presenceScope: p => p.id === 7 ? 'private' : null,
    },
  });
  const frame = rt.createFrame();
  const a = people[0];
  const view = frame.view(a);
  assert.strictEqual(frame.view(a), view);
  assert.deepEqual(view.nearby.map(p => p.id), [2, 4, 5]);
  assert.deepEqual(rt.rpgMessage(a).peers.map(p => Number(p.id)), [2, 4, 5]);
  for (const p of people.slice(1)) players.delete(p.id);
  const next = rt.createFrame();
  assert.equal(next.scenes.size, 1);
  assert.equal(next.view(a).culled, false);
  assert.deepEqual(rt.rpgMessage(a).peers, []);
});

test('a skipped RPG patch is retried against the last delivered revision', () => {
  const a = player(1), b = player(2);
  const sent = [];
  let blocked = false;
  const rt = createRpgRuntime({
    players: new Map([[1, a], [2, b]]), save() {},
    send(p, msg) { if (blocked) return false; sent.push(msg); },
  });
  rt.sync([a]);
  blocked = true;
  b.name = 'Changed';
  rt.sync([a]);
  blocked = false;
  rt.sync([a]);
  rt.sync([a]);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].peerDelta.upsert[0].name, 'Changed');
});

test('tracked action save failure restores touched players, entities and map order without cloning bystanders', () => {
  const a = player(1), b = player(2), bystander = player(3);
  bystander.rpg.uncloneable = () => {};
  const old = { id: 'one', location: DEFAULT_LOCATION, hp: 3 };
  let saved = false;
  const rt = createRpgRuntime({
    players: new Map([[1, a], [2, b], [3, bystander]]), send() {}, log: { error() {} },
    save() { saved = true; throw Error('disk full'); },
    features: [ctx => {
      ctx.entities.set(old.id, old);
      ctx.entities.set('two', { id: 'two' });
      ctx.onAction('test.move', () => {
        a.rpg.gold--;
        ctx.dirty(b);
        b.rpg.gold++;
        ctx.touchEntity(old);
        old.hp--;
        ctx.entities.delete(old.id);
        ctx.entities.set('three', { id: 'three' });
      }, { tracked: true });
    }],
  });
  assert.equal(rt.act(a, 'test.move', {}).ok, false);
  assert.equal(saved, true);
  assert.deepEqual([a.rpg.gold, b.rpg.gold, old.hp], [10, 10, 3]);
  assert.deepEqual([...rt.entities.keys()], ['one', 'two']);
  assert.strictEqual(rt.entities.get('one'), old);
});

test('score projections ignore motion, notice skill changes and remove newly hidden characters', async () => {
  let upserts = 0, removed = 0;
  const service = createHiscoresService({ hiscoresStore: {
    rebuildFromTables() {}, loadSnapshot: () => ({ characters: [], orders: [] }),
    upsertCharacters() { upserts++; }, removeCharacter() { removed++; },
  } });
  const p = player(1);
  p.rpg.character = { created: true, level: 1 };
  await service.syncPlayer(p);
  await service.getBoard();
  p.x++;
  p.rpg.townFloor = { y: 1 };
  await service.syncPlayer(p);
  assert.equal(service.getStats().stale, false);
  assert.equal(upserts, 1);
  p.rpg.character.level++;
  await service.syncPlayer(p);
  assert.equal(upserts, 2);
  p.rpg.chronicles = { hidden: true };
  await service.syncPlayer(p);
  assert.equal(removed, 1);
  await service.close();
});

test('a partially failed ranking batch cannot suppress a later privacy change', async () => {
  const visible = new Set();
  const service = createHiscoresService({ log: { error() {} }, hiscoresStore: {
    rebuildFromTables() {},
    upsertCharacters(rows) { for (const row of rows) visible.add(row.playerId); },
    removeCharacter(id) {
      if (id === 2) throw Error('removal failed after upsert');
      visible.delete(id);
    },
  } });
  const p = player(1);
  p.rpg.character = { created: true };
  p.rpg.chronicles = { hidden: true };
  await service.syncPlayer(p);
  p.rpg.chronicles.hidden = false;
  await service.syncPlayers([p, player(2)]);
  assert.equal(visible.has(1), true);
  p.rpg.chronicles.hidden = true;
  await service.syncPlayer(p);
  assert.equal(visible.has(1), false);
  await service.close();
});

test('interpolated peer index replaces old entries and accepts string and numeric ids', () => {
  const api = createGameplayApi();
  api.peers = [{ id: '7', x: 1 }];
  assert.equal(api.peer(7).x, 1);
  api.peers = [{ id: 8, x: 2 }];
  assert.equal(api.peer(7), null);
  assert.equal(api.peer('8').x, 2);
});

test('area loads honor concurrency and measure queue time separately', async () => {
  let now = 0;
  const pending = new Map();
  const cache = new AreaCache({ concurrency: 2, now: () => now,
    load: id => new Promise(resolve => pending.set(id, () => resolve({ world: { byteSize: 1 } }))),
  });
  const jobs = ['a', 'b', 'c'].map(id => cache.whenSettled(id));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...pending.keys()], ['a', 'b']);
  now = 10;
  pending.get('a')();
  await new Promise(resolve => setImmediate(resolve));
  now = 15;
  pending.get('b')();
  pending.get('c')();
  const areas = await Promise.all(jobs);
  assert.equal(areas[2].queueMs, 10);
  assert.equal(areas[2].loadMs, 5);
  assert.equal(cache.byteSize, 3);
});

const dir = process.env.ARENA2_DIR || fileURLToPath(new URL('../gamedata/DaggerfallGameFiles/arena2/', import.meta.url));
test('worker meshes match rendered town, room and dungeon geometry, including repeat visits', {
  skip: !existsSync(join(dir, 'MAPS.BSA')) && 'requires local ARENA2 data',
}, async t => {
  const pool = createGeometryPool(dir, null, 1);
  t.after(() => pool.close());
  const files = await arena2Files(dir);
  const data = await openWorldData(files, { worldData: null });
  const placement = await pool.source(DEFAULT_LOCATION);
  const town = pool.town(DEFAULT_LOCATION);
  assert.strictEqual(pool.town(DEFAULT_LOCATION), town);
  const compare = ({ mesh, spatialIndex }, rendered) => {
    assert.equal(mesh.positions.length, rendered.positions.length);
    assert.ok(Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength)
      .equals(Buffer.from(rendered.positions.buffer, rendered.positions.byteOffset, rendered.positions.byteLength)));
    for (const key of ['spawn', 'doors', 'colliders', 'actionDoors']) assert.deepEqual(mesh[key], rendered[key]);
    assert.equal(mesh.atlas, null);
    const world = worldFromTown(mesh, { spatialIndex, mechanismActive: () => false });
    const direct = worldFromTown(rendered, { mechanismActive: () => false });
    assert.equal(world.byteSize, direct.byteSize);
    const { x, z } = mesh.spawn ?? mesh.doors[0];
    assert.equal(world.standHeight(x, z), direct.standHeight(x, z));
  };
  assert.deepEqual(placement, (await town).mesh.source);
  compare(await town, await loadTown(files, { worldData: null }));
  const room = 'interior:Daggerfall/Daggerfall/4,4/4';
  const dungeon = "dungeon:Daggerfall/Privateer's Hold";
  const rendered = await loadInterior(data, room);
  compare(await pool.interior(room), rendered);
  compare(await pool.interior(dungeon), await loadDungeon(data, dungeon));
  compare(await pool.interior(room), rendered);
  await pool.close();
  await assert.rejects(pool.town(DEFAULT_LOCATION), /closed/);
});

test('encoded snapshots preserve private membership, escaping and different delivered bases', () => {
  const people = [player(1), player(2), player(3), player(4)];
  people[0].name = 'A "name"\n雪';
  people[0].rpg.journal = { text: 'a "private" note\n\\', omitted: undefined };
  people[2].patch = false;
  people[3].delta = false;
  const players = new Map(people.map(p => [p.id, p]));
  const sent = new Map();
  let blocked;
  const rt = createRpgRuntime({
    players, save() {}, send() { assert.fail('expected encoded snapshot'); },
    sendSnapshot(p, data) {
      if (p === blocked) return false;
      sent.set(p, JSON.parse(data));
    },
  });
  const publicNpc = { id: 'public', name: 'Visible to everyone', location: DEFAULT_LOCATION, x: 1, hp: 50 };
  const secret = { id: 'private', name: 'Owner only', location: DEFAULT_LOCATION, visibleTo: new Set([1]) };
  rt.entities.set('public', publicNpc);
  rt.entities.set('private', secret);
  const merged = new Map();
  function check() {
    sent.clear();
    rt.sync();
    for (const p of people) {
      if (blocked === p) { assert.ok(!sent.has(p)); continue; }
      const msg = sent.get(p);
      if (msg) merged.set(p, mergeRpg(merged.get(p), msg));
      const expected = mergeRpg(null, JSON.parse(JSON.stringify(rt.rpgMessage(p))));
      assert.deepEqual(merged.get(p), expected, 'same wire state for player ' + p.id);
      if (p.id !== 1) assert.ok(!merged.get(p).character.journal);
    }
  }
  check();
  blocked = people[1];
  publicNpc.hp--;
  people[0].rpg.journal.text += ' changed';
  check();
  blocked = null;
  publicNpc.x++;
  delete publicNpc.name;
  secret.visibleTo = [2];
  check();
  delete publicNpc.hp;
  rt.entities.delete('private');
  check();
  publicNpc.x++;
  check();
});

test('encoded passes catch direct mutable edits, omitted fields, shape changes and out-of-sheet appearance', () => {
  const a = player(1), b = player(2);
  const players = new Map([[1, a], [2, b]]);
  const r = a.rpg;
  r.character = { race: 'Breton', level: 2, health: 25 };
  r.equipment = { rightHand: 'w' };
  r.inventory = [{ id: 'w', template: 'blade', name: 'Short sword', doll: { set: 'weapon', record: 3 } }];
  r.quests = { active: [{ id: 'secret', outcomes: [1, null, false] }] };
  r.townFloor = { x: 1 };
  let form = null, hidden = null, blocked = null;
  const sent = new Map(), merged = new Map();
  const rt = createRpgRuntime({
    players, save() {}, send() { assert.fail('encoded transport expected'); },
    sendSnapshot(p, data) {
      if (p === blocked) return false;
      const msg = JSON.parse(data);
      sent.set(p, msg);
      merged.set(p, mergeRpg(merged.get(p), msg));
    },
    services: {
      conditionBeastForm: p => p === a ? form : null,
      peerConcealment: p => p === a ? hidden : null,
    },
  });
  const check = (expected, partial = false) => {
    sent.clear();
    rt.sync(partial ? [a, b] : undefined);
    assert.deepEqual([...sent.keys()].map(p => p.id), expected);
    for (const p of players.values()) {
      if (p === blocked) continue;
      const fresh = mergeRpg(null, JSON.parse(JSON.stringify(rt.rpgMessage(p))));
      assert.deepEqual(merged.get(p), fresh);
      if (p === b) assert.ok(!JSON.stringify(merged.get(p)).includes('secret'));
    }
  };
  check([1, 2]);
  r.townFloor.x++;
  check([]);
  r.character.health--;
  check([1]);
  r.quests.active[0].outcomes.splice(1, 1, { choose: 'yes' });
  check([1]);
  r.quests.active[0].outcomes[1].choose = 'no';
  check([1]);
  delete r.quests.active[0].outcomes[1].choose;
  r.quests.active[0].outcomes[1].other = 'later';
  check([1]);
  r.quests.active[0].outcomes = { 0: 1, 1: null, 2: false };
  check([1]);
  r.inventory[0].doll.record = 7;
  blocked = b;
  check([1]);
  blocked = null;
  check([2]);
  a.name = 'Renamed';
  check([2]);
  a.animation = { pose: 'cast' };
  check([2]);
  a.animation.pose = 'idle';
  check([2]);
  form = 'werewolf';
  check([2]);
  hidden = 'chameleon';
  check([2]);
  r.inventory[0].name = 'Dagger';
  check([1, 2], true);
  check([]);
  delete r.equipment.rightHand;
  check([1, 2]);
  r.quests.active.length = 0;
  check([1]);
  rt.resetSync(b);
  check([2]);
});

test('one invalid private sheet leaves other viewers receiving valid snapshots', () => {
  const a = player(1), b = player(2);
  const sent = [], errors = [];
  const rt = createRpgRuntime({
    players: new Map([[1, a], [2, b]]), save() {}, send() {},
    sendSnapshot(p, data) { sent.push(JSON.parse(data)); },
    log: { error(...args) { errors.push(args); } },
  });
  b.rpg.unsupported = 1n;
  rt.sync();
  assert.equal(errors.length, 1);
  assert.deepEqual(sent.map(m => m.selfId), [1]);
  assert.equal(sent[0].peers[0].id, b.id);
  delete b.rpg.unsupported;
  rt.sync();
  assert.deepEqual(sent.map(m => m.selfId), [1, 2]);
});
