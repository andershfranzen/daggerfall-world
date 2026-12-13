// Installed QBN, MAPS and RMB data. The first test uses the production feature
// manifest, unrestricted offers and fixture positioning at doors and people.
// The other tests use the offer harness for membership, giver and time, filtered
// installed catalogues and real regional and portal data. A spy supplies the book
// marker for the final load-count check. No test writes quest progress.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFixtureWorld, discoverFeatures, STRICT, tempDir } from './support/rpg-session.mjs';
import { installedArena2, installedCatalog, profileFor, questWorld } from './support/quest-offers.mjs';
import { alterReward } from '../server/rpg/guilds/rules.js';
import { createWorldSource } from '../server/rpg/interiors/data.js';
import { loadWorldFromDir } from '../server/rpg/travel/data.js';

const dir = installedArena2();
const gate = dir || STRICT ? {} : { skip: 'operator ARENA2 not present in gamedata/' };
const town = 'town:Daggerfall/Gothway Garden';

async function until(world, read, what) {
  const end = Date.now() + 20000;
  do {
    world.tick(250);
    const value = read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 25));
  } while (Date.now() < end);
  assert.fail(`timed out waiting for ${what}`);
}

test('[asset] A0C00Y12 reserves two marked taverns and the informant gives the next journal entry', gate, async t => {
  const tmp = tempDir();
  const { features } = await discoverFeatures();
  const world = await createFixtureWorld({ dbPath: `${tmp.dir}/world.db`, features, dataPath: dir });
  t.after(() => { try { world.close(); } finally { tmp.remove(); } });
  const s = world.ctx.services;
  await s.interiors.ready;
  const c = world.connect('acct-two-inns', 'Aldora');
  await s.interiors.survey(town);
  const portals = s.portals.at(town);
  const taverns = portals.filter(x => x.meta?.buildingType === 15);
  const marked = [];
  for (const x of taverns) {
    const { spawn, item } = (await s.npcs.source.interior(x.to)).markers;
    assert.equal(x.meta.hasQuestMarker, !!(spawn.length || item.length));
    if (x.meta.hasQuestMarker) marked.push(x.to);
  }
  assert.ok(marked.length >= 2 && marked.length < taverns.length, 'both marked and unmarked taverns in Gothway Garden');
  const work = await s.npcs.workAt(town, c.id);
  const job = work.find(w => w.group === 'Commoners' && portals.some(x => x.to === w.interior));
  assert.ok(job, 'Commoners giver in a named building');
  async function enter(interior) {
    const door = s.portals.into(interior);
    const at = door.entrances[0];
    if (c.character.location !== town) {
      // FIXTURE POSITIONING at the exit. Only portal actions change location.
      const exit = s.portals.into(c.character.location).entrances[0];
      c.moveTo(exit.inner.x, exit.inner.z);
      c.player.rpg.portal.footY = exit.enter.y;
      await until(world, () => {
        world.clock.advance(1000);
        const r = c.act('portal.leave', {});
        if (!r.ok && !/moment|loading/i.test(r.error)) assert.fail(r.error);
        return r.ok;
      }, 'exit');
    }
    assert.equal(c.character.location, town);
    c.moveTo(at.x, at.z);
    await s.collision.whenSettled(interior);
    await until(world, () => {
      world.clock.advance(1000);
      const r = c.act('portal.use', { portalId: door.id });
      if (!r.ok && !/moment|loading|locked/i.test(r.error)) assert.fail(r.error);
      return r.ok;
    }, interior);
    assert.equal(c.character.location, interior);
  }
  function beside(e) {
    // FIXTURE POSITIONING within interaction range, on the entity's floor.
    const spot = s.collision.nearestClear(c.character.location, e.x, e.z + 0.8, 3, e.y);
    assert.ok(spot, `clear floor near ${e.name}`);
    c.moveTo(spot.x, spot.z);
    c.player.rpg.portal.footY = spot.y ?? e.y;
    world.tick(40);
  }
  await enter(job.interior);
  const giver = await until(world, () => c.state.entities.find(e => e.questGiver && e.questGroup === 'Commoners'), 'giver');
  beside(giver);
  let uid;
  for (let n = 0; n < 128; n++) {
    c.must('quest.request', { targetId: giver.id });
    const offerId = c.events('questOffer').at(-1).offerId;
    if (offerId.startsWith('A0C00Y12-')) {
      uid = offerId;
      t.diagnostic(`Unrestricted Commoners pool • A0C00Y12 drawn on request ${n + 1}`);
      break;
    }
    c.must('quest.refuse', { offerId });
  }
  assert.ok(uid, 'two-inn job drawn from the ordinary pool');
  c.must('quest.accept', { offerId: uid });
  const active = () => c.character.quests.active.find(q => q.uid === uid);
  const { inn, informant1, house, store } = active().places;
  assert.notEqual(inn.interior, informant1.interior);
  for (const pl of [inn, informant1]) assert.ok(marked.includes(pl.interior));
  for (const pl of [house, store]) assert.equal(s.portals.into(pl.interior).meta.hasQuestMarker, true);
  await enter(informant1.interior);
  const contact = await until(world, () => c.state.entities.find(e => e.quest && e.name === active().people.informant.name), 'informant');
  const m = active().people.informant.spawnAt;
  const markers = [...await s.npcs.questSpawn(informant1.interior), ...await s.npcs.questItemMarkers(informant1.interior)];
  assert.ok(markers.some(x => x.key === m.id && x.x === m.x && x.z === m.z));
  assert.deepEqual([contact.x, contact.z], [m.x, m.z]);
  beside(contact);
  c.must('npc.talk', { targetId: contact.id });
  await until(world, () => active().log.some(l => l.id === 1035), 'informant journal step');
  assert.ok(c.events('questMessage').some(e => e.uid === uid && e.id === 1025));
  t.diagnostic(`A0C00Y12 • ${inn.buildingName} and ${informant1.buildingName} • informant marker ${m.id} • journal 1035`);
});

const catalog = dir && installedCatalog(dir);
const map = dir && (await loadWorldFromDir(dir)).catalog;
const region = dir && map.locations.filter(l => l.regionIndex === map.get(town).regionIndex);
const portals = dir && await createWorldSource(dir).townPortals(town);

function fixture(name, locations = region, extra = []) {
  const entry = catalog.quests.get(name);
  const w = questWorld({ catalog: { ...catalog, quests: new Map([name, ...extra].map(id => [id, catalog.quests.get(id)])) }, dataPath: dir, profile: profileFor(entry) });
  w.rt.ctx.services.travel = { lookup: id => map.get(id), regionLocations: () => locations };
  w.rt.ctx.services.portals = { at: id => id === town ? portals : [], into: id => portals.find(x => x.to === id) };
  return w;
}

function request(w) {
  const r = w.act('quest.request', { targetId: w.giver.id });
  assert.equal(r.ok, true, r.error);
  return w.p.rpg.quests.offer.inst;
}

test('[asset] MAPS dungeon preferences, small pools, required types and local hideaways', gate, t => {
  const type = n => region.filter(l => ['keep', 'ruin', 'labyrinth', 'graveyard'].includes(l.type) && l.dungeonType === n);
  const preferred = type(9);
  assert.ok(preferred.length > 3);
  const alternatives = type(0);
  assert.ok(alternatives.length > 3);
  const w = fixture('N0B20Y05');
  for (let i = 0; i < 10; i++) {
    const inst = request(w);
    assert.equal(map.get(inst.places['l.00'].location).dungeonType, 9);
    assert.ok(w.act('quest.refuse', { offerId: inst.uid }).ok);
  }
  const sparse = [...preferred.slice(0, 2), ...alternatives];
  const sparseWorld = fixture('N0B20Y05', sparse);
  const sparseTypes = new Set();
  for (let i = 0; i < 10; i++) {
    const inst = request(sparseWorld);
    sparseTypes.add(map.get(inst.places['l.00'].location).dungeonType);
    assert.ok(sparseWorld.act('quest.refuse', { offerId: inst.uid }).ok);
  }
  assert.ok(sparseTypes.has(0), 'fewer than three matches allow another type');
  const strict = fixture('B0B70Y16', alternatives);
  assert.match(strict.act('quest.request', { targetId: strict.giver.id }).error, /no work/);
  const only = fixture('B0B70Y16', [...alternatives, type(14)[0]]);
  assert.equal(request(only).places['l.00'].location, type(14)[0].id);
  const hidden = request(fixture('M0B40Y30')).places.nowhere;
  assert.equal(map.get(town).dungeonType, 255);
  assert.ok(hidden.interior.startsWith('dungeon:Daggerfall/'));
  assert.notEqual(hidden.location, town);
  t.diagnostic(`N0B20Y05 • 10/10 type 9 from ${preferred.length} sites • M0B40Y30 hideaway ${hidden.location}`);
});

test('[asset] Gothway Garden uses two different houses, falls back across house types and skips a missing shop', gate, () => {
  const houses = Object.values(request(fixture('C0B00Y02')).places).filter(p => p.building === 'house2');
  assert.equal(new Set(houses.map(p => p.interior)).size, 2);
  assert.ok(houses.every(p => portals.find(x => x.to === p.interior)?.meta.hasQuestMarker));
  assert.ok(!portals.some(x => x.meta.buildingType === 20));
  const fallback = Object.values(request(fixture('M0B21Y19')).places).find(p => p.scope === 'local' && p.building === 'house4');
  assert.ok([17, 18, 19].includes(portals.find(x => x.to === fallback.interior)?.meta.buildingType));
  const w = fixture('N0C00Y10');
  assert.ok(!portals.some(x => x.meta.buildingType === 13));
  assert.match(w.act('quest.request', { targetId: w.giver.id }).error, /no work/);
});

test('[asset] a marked inn already reserved by another active quest is private to that player', gate, () => {
  const w = fixture('A0C00Y10', region, ['A0C00Y12']);
  const peer = { ...w.p, id: 'guest', rpg: structuredClone(w.p.rpg) };
  w.rt.ctx.players.set(peer.id, peer);
  w.rt.join(peer);
  const first = request(w);
  assert.ok(w.act('quest.accept', { offerId: first.uid }).ok);
  // One quest uses one inn and the other needs two. Gothway Garden only has two eligible inns.
  assert.match(w.act('quest.request', { targetId: w.giver.id }).error, /no work/);
  const r = w.rt.act(peer, 'quest.request', { targetId: w.giver.id });
  assert.equal(r.ok, true, r.error);
  const used = new Set(Object.values(first.places).filter(p => p.building === 'tavern').map(p => p.interior));
  const otherSites = Object.values(peer.rpg.quests.offer.inst.places);
  assert.ok(otherSites.some(p => used.has(p.interior)), 'the second player may use an inn reserved for the first');
});

test('[asset] refusing a dungeon job never builds its scene, accepting places the book on demand', gate, async () => {
  const w = fixture('K0C00Y08');
  const surveyed = [];
  w.rt.ctx.services.interiors = {
    questMarkers: async id => { surveyed.push(id); return [{ id: 'fixture', x: 1, y: 0, z: 1 }]; },
  };
  const first = request(w);
  assert.ok(w.act('quest.refuse', { offerId: first.uid }).ok);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(surveyed, []);
  const second = request(w);
  assert.ok(w.act('quest.accept', { offerId: second.uid }).ok);
  await new Promise(resolve => setImmediate(resolve));
  w.advance(5000);
  assert.deepEqual(surveyed, [second.places['l.00'].interior]);
  assert.equal(w.p.rpg.quests.active[0].items['i.02'].markerAt.id, 'fixture');
});

test('[asset] B0C00Y13 uses a marked local dwelling while its 0x11 stays ignored', gate, () => {
  const q = request(fixture('B0C00Y13'));
  const house = q.places['l.00'];
  assert.equal(house.building, 'house');
  const door = portals.find(p => p.to === house.interior);
  assert.ok([17, 18, 19, 20].includes(door.meta.buildingType));
  assert.equal(door.meta.hasQuestMarker, true);
  assert.equal(q.report.ignored, 1);
  assert.equal(q.clocks['s.00'].total, 1440);
});

test('[asset] offer gold applies regional prices, hall power and Fighters rank in order, preserving explicit ranges', gate, () => {
  for (const [id, power] of [['N0B00Y04', 60], ['C0B00Y00', 45], ['M0B00Y00', 50], ['A0C00Y14', 50]]) {
    const offer = (price, bonus) => {
      const w = fixture(id);
      w.p.rpg.testRank = 4;
      const s = w.rt.ctx.services;
      s.regionPriceAdjust = index => { assert.equal(index, map.get(town).regionIndex); return price; };
      if (bonus) s.guilds.questReward = (p, group, amount) => alterReward(group, p.rpg.testRank, amount);
      const inst = request(w);
      return Object.values(inst.items).find(it => it.className === 'gold').gold;
    };
    // Two offers use the same private seed. Enumerate the legal DFU base
    // rolls instead of using the implementation's PRNG as its own oracle.
    const neutral = offer(1000, false);
    const adjusted = offer(1379, true);
    if (id === 'A0C00Y14') {
      assert.ok(neutral >= 30 && neutral <= 75);
      assert.equal(adjusted, neutral);
      continue;
    }
    const pairs = Array.from({ length: 251 }, (_, i) => {
      const base = 750 + i;
      const faction = x => Math.floor(x * (power + 50) / 100);
      const scaled = faction(Math.floor(base * 1189 / 1000));
      return [faction(base), id === 'M0B00Y00' ? Math.floor(358 * scaled / 256) : scaled];
    });
    assert.ok(pairs.some(([a, b]) => a === neutral && b === adjusted), id + ' ' + [neutral, adjusted]);
  }
});
