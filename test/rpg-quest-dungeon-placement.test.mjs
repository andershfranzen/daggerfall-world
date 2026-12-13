import test from 'node:test';
import assert from 'node:assert/strict';
import { groundFor } from '../client/lib/ground.js';
import { worldFromTown } from '../client/gameplay/collision/world.js';
import { createWorldSource } from '../server/rpg/interiors/data.js';
import { analyseQuest } from '../server/rpg/quests/engine.js';
import { parseQuest } from '../server/rpg/quests/script.js';
import { metaFromName } from '../server/rpg/quests/catalog.js';
import { drawOffer, installedArena2, installedCatalog, profileFor, questWorld } from './support/quest-offers.mjs';

const data = installedArena2();
const gate = { skip: !data && process.env.RPG_INTEGRATION_STRICT !== '1' && 'ARENA2 unavailable' };
const marker = { id: 'item', x: 0, y: 8, z: 0 };
function fixture() {
  const def = parseQuest(`Quest: T0C00Y01
QRC:

QuestorOffer: [1000]
Test offer.

AcceptQuest: [1002]
Test accepted.

QBN:
Person _giver_ group Questor
Item _parcel_ letter
Place _ruin_ remote dungeon
Foe _rats_ is 3 Giant_rat
  place item _parcel_ at _ruin_
  place foe _rats_ at _ruin_
`);
  return { name: def.name, def, analysis: analyseQuest(def), source: 'script',
    meta: { ...metaFromName(def.name), group: 'Commoners', membership: 'N', minReq: 0 } };
}

// Quest and marker binding are live. The offer harness supplies the region and giver.
async function start(entry, collision, at = marker) {
  const catalog = { quests: new Map([[entry.name, entry]]) };
  const w = questWorld({ catalog, profile: profileFor(entry) });
  Object.assign(w.rt.ctx.services, { collision, npcs: { questSpawn: () => [at] }, interiors: { questMarkers: () => [at] } });
  const { offer } = drawOffer(w, entry.name, 1);
  assert.ok(offer);
  assert.deepEqual(w.act('quest.accept', { offerId: offer.offerId }), { ok: true });
  await new Promise(resolve => setImmediate(resolve));
  w.advance(0);
  const inst = w.p.rpg.quests.active[0];
  const foes = () => [...w.rt.entities.values()].filter(e => e._quest?.foe && !e.dead);
  return { ...w, inst, foes };
}

test('Shared item marker waits for collision and rejects floors below, walls and occupied spots', async () => {
  let status = 'loading';
  const world = {
    heightAt: (x, z) => z < -0.01 ? 0 : 8 + x / 10,
    isClear: (x, z) => Math.abs(z) < 0.01 || z < 0,
    move: (x, z, tx, tz) => tx < 0 ? { x, z, y: 8 } : { x: tx, z: tz, y: 8 + tx / 10 },
  };
  const w = await start(fixture(), { status: () => ({ status }), instanceWorld: () => world });
  const { places, items, foes } = w.inst;
  assert.deepEqual(places.ruin.selectedMarker, marker);
  assert.deepEqual(foes.rats.spawnAt, items.parcel.markerAt);
  assert.equal(w.foes().length, 0);
  const actor = { ...marker, kind: 'monster', location: places.ruin.interior };
  w.rt.entities.set('private', { ...actor, id: 'private', visibleTo: ['another-player'] });
  w.rt.entities.set('public', { ...actor, x: 1.4, id: 'public' });
  status = 'ready';
  w.advance(0);
  assert.deepEqual(w.foes().map(e => +e.x.toFixed(1)), [0, 2.8, 4.2]);
  for (const e of w.foes()) {
    assert.equal(e.y, 8 + e.x / 10);
    assert.deepEqual(e.visibleTo, [w.p.id]);
  }
  const item = [...w.rt.entities.values()].find(e => e._quest?.item);
  assert.deepEqual([item.x, item.y, item.z, item.marker], [0, 8, 0, 'item']);
  assert.deepEqual(w.errors, []);
});

test('Blocked group members retry as space opens without duplicating or moving survivors', async () => {
  let limit = 0;
  const world = {
    heightAt: () => 8, isClear: (x, z) => Math.abs(z) < 0.01 && x >= 0 && x <= limit,
    move: (x, z, tx, tz) => ({ x: tx, y: 8, z: tz }),
  };
  const w = await start(fixture(), { instanceWorld: () => world });
  assert.equal(w.foes().length, 1);
  const survivor = w.foes()[0];
  survivor.hp = 1;
  survivor.x = 0.03;
  limit = 3;
  w.advance(0);
  assert.equal(w.foes().length, 3);
  assert.equal(w.foes()[0], survivor);
  assert.deepEqual([survivor.x, survivor.hp], [0.03, 1]);
  assert.deepEqual(w.inst.foes.rats.members, [0, 1, 2]);
  assert.deepEqual(w.errors, []);
});

test('[asset] M0B50Y34 places five skeletons around a shared Peristair spawn', gate, async t => {
  const entry = installedCatalog(data).quests.get('M0B50Y34');
  const scene = await createWorldSource(data).scene('dungeon:Daggerfall/The Dungeon of Peristair');
  const world = worldFromTown(scene);
  const at = scene.questSpawns[0];
  const w = await start(entry, { instanceWorld: () => world }, at);
  // Stage the lich kill to run the installed quest's place foe action at _nowhere_.
  w.inst.foes.lordoftheflies.kills = 1;
  w.advance(0);
  const foes = w.foes().filter(e => e._quest.foe === 'sarmy');
  assert.equal(foes.length, 5);
  assert.equal(w.inst.foes.sarmy.spawnAt.id, at.id);
  assert.equal(w.inst.people.necro.spawnAt.id, at.id);
  let min = Infinity;
  for (const [i, e] of foes.entries()) {
    assert.ok(world.isClear(e.x, e.z, e.y));
    const end = world.move(at.x, at.z, e.x, e.z, { y: world.heightAt(at.x, at.z, at.y) });
    assert.ok(Math.hypot(end.x - e.x, end.y - e.y, end.z - e.z) < 0.001);
    for (const other of [at, ...foes.slice(0, i)]) min = Math.min(min, Math.hypot(e.x - other.x, e.z - other.z));
  }
  assert.ok(min >= 1.3);
  t.diagnostic(`Marker ${at.id}  /  ${foes.length} clear paths  /  closest spacing ${min.toFixed(2)} m`);
  assert.deepEqual(w.errors, []);

  // This real item marker is on a raised surface. A player-sized body cannot
  // stand there, but the object must keep its authored position and identity.
  const item = scene.questMarkers.find(m => m.id === '0,0:36682');
  const floor = groundFor(scene).heightAt(item.x, item.z, item.y);
  assert.equal(world.isClear(item.x, item.z, floor), false);
  const shared = await start(fixture(), { instanceWorld: () => world }, { ...item, floor });
  assert.equal(shared.foes().length, 3);
  assert.deepEqual(shared.inst.foes.rats.spawnAt, shared.inst.items.parcel.markerAt);
  const parcel = [...shared.rt.entities.values()].find(e => e._quest?.item);
  assert.deepEqual([parcel.x, parcel.y, parcel.z], [item.x, floor, item.z]);
  for (const e of shared.foes()) {
    assert.ok(world.isClear(e.x, e.z, e.y));
    assert.ok(Math.abs(e.y - floor) <= 2.5);
    assert.ok(Math.hypot(e.x - item.x, e.z - item.z) < 5);
  }
  t.diagnostic(`Item ${item.id}  /  retained on raised surface  /  3 nearby foes clear`);
  assert.deepEqual(shared.errors, []);
});

test('An unusable marker keeps the item in place and the group falls back to the surveyed door', async () => {
  let status = 'loading';
  const world = {
    heightAt: x => x >= 18 ? 3 : null, isClear: x => x >= 18,
    move: (x, z, tx, tz) => ({ x: tx, y: 3, z: tz }),
  };
  const w = await start(fixture(), { status: () => ({ status }), instanceWorld: () => world });
  w.rt.ctx.services.portals.into = () => ({ entrances: [{ enter: { x: 20, y: 3, z: 0 } }] });
  status = 'ready';
  w.advance(0);
  assert.equal(w.foes().length, 3);
  assert.ok(w.foes().every(e => e.x >= 18 && e.y === 3));
  assert.deepEqual(w.inst.items.parcel.markerAt, marker);
  assert.deepEqual(w.inst.foes.rats.spawnAt, marker);
  assert.deepEqual(w.errors, []);
});
