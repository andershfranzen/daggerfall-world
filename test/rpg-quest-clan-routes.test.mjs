// Installed clan scripts with synthetic towns, standing and markers. The fixture
// supplies positions, clan membership, time and damage. All quest state is earned.
import { CLAN as routes } from './support/quest-route-data.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { install as inventory } from '../server/rpg/inventory.js';
import { install as combat } from '../server/rpg/combat.js';
import { ORDERS } from '../server/rpg/guilds/rules.js';
import { parseFactionText } from '../client/gameplay/npcs/factionFile.js';
import { installedArena2, installedCatalog, questWorld, profileFor, drawOffer } from './support/quest-offers.mjs';

const dataPath = installedArena2();
const gate = { skip: !dataPath && process.env.RPG_INTEGRATION_STRICT !== '1' && 'ARENA2 unavailable' };
const catalog = dataPath && installedCatalog(dataPath);
const factions = dataPath && parseFactionText(readFileSync(dataPath + '/FACTION.TXT', 'latin1'));
const clan = 157; // Different from Daggerfall's local clan.
const profile = { group: 'Vampires', level: 10, faction: clan, adult: false, giverGender: 'male' };
const ok = r => assert.ok(r.ok, r.error);

test('all installed vampire jobs have an objective route, including the job without ordinary offer text', gate, () => {
  assert.deepEqual(Object.keys(routes).sort(), [...catalog.quests.values()].filter(q => q.meta.group === 'Vampires').map(q => q.name).sort());
});

async function play(name, steps, expected = 'success') {
  const w = questWorld({ catalog, dataPath, profile });
  const { p, rt, act } = w;
  const s = rt.ctx.services;
  Object.assign(p.rpg.character, { health: 50, maxHealth: 50 });
  inventory(rt.ctx);
  combat(rt.ctx, { random: () => 0.5, demoPath: [], nightSites: [] });
  const marker = async () => [{ id: 'fixture', x: 1, y: 0, z: 1 }];
  s.npcs = { questSpawn: marker, questItemMarkers: marker };
  s.interiors = { questMarkers: marker };
  p.rpg.conditions = { vampire: { clanFactionId: clan } };
  const q = s.quests.startSpecial(p, name, { source: 'clan', factionId: clan });
  assert.ok(q.uid, JSON.stringify(q.blocked));
  for (const r of catalog.quests.get(name).def.resources.values()) {
    if (r.value !== '-2.6') continue;
    const person = q.people[r.key];
    assert.equal(person.faction, clan);
    const [archive, record] = factions.get(clan).flats[person.gender === 'female' ? 1 : 0];
    assert.deepEqual(person.sprite, { archive, record });
  }
  if (name === 'P0B10L07') assert.ok(ORDERS[q.people['p.01'].faction]);
  if (name === 'P0B10L08') assert.equal(q.people.daedra.name, factions.get(q.people.daedra.faction).name);
  const settle = async () => {
    await new Promise(resolve => setImmediate(resolve));
    w.advance(5000);
    await new Promise(resolve => setImmediate(resolve));
    s.quests.run(p);
  };
  const visit = location => {
    assert.ok(location);
    const from = p.rpg.location;
    p.rpg.location = location;
    rt.ctx.emit('locationChanged', { player: p, from, to: location, portal: null });
    s.quests.run(p);
  };
  const awards = {
    P0A01L00: 'i.00', P0B00L01: 'i.00', P0B00L03: 'i.00', P0B10L07: 'i.01', P0B10L08: 'gem', P0B20L09: 'i.01',
  };
  const expectedItem = expected === 'success' ? q.items[awards[name]]?.name : null;
  const rewards = () => w.events('questReward').filter(e => e.uid === q.uid).map(e => e.item);
  const initial = rewards();
  const ends = [];
  for (const kind of ['questComplete', 'questFailed']) rt.ctx.on(kind, e => ends.push([kind, e.quest.uid]));
  for (const step of steps) {
    await settle();
    const [verb, key] = step.split(' ');
    assert.equal(q.status, 'active', step);
    if (verb === 'read') ok(act('quest.use', { uid: q.uid, item: key }));
    else if (verb === 'decline') ok(act('quest.answer', { uid: q.uid, yes: false }));
    else if (verb === 'visit') visit(q.places[key].interior);
    else {
      const field = verb === 'talk' ? 'person' : verb === 'take' ? 'item' : 'foe';
      const target = [...rt.entities.values()].find(e => e._quest?.uid === q.uid && e._quest[field] === key && !e.dead);
      assert.ok(target, step);
      visit(target.location);
      p.x = target.x; p.z = target.z + 1;
      if (field !== 'foe') ok(act('quest.click', { targetId: target.id }));
      else {
        const fatal = verb === 'kill';
        assert.equal(s.damageEntity(p, target, fatal ? target.hp : 1, { source: 'fixture' }).killed, fatal);
        if (fatal && Object.values(q.items).some(it => it.corpse === target.id)) ok(act('combat.loot', { targetId: target.id }));
        if (!fatal) {
          await settle();
          assert.equal(target.hostile, false, 'injured knight is restrained');
        }
      }
    }
  }
  await settle();
  assert.equal(q.status, expected);
  // Letter collection can also send a questReward event. Only the final payment is under test here.
  const earned = rewards().slice(initial.length);
  if (expectedItem) assert.equal(earned.filter(x => x === expectedItem).length, 1, JSON.stringify(earned));
  else assert.deepEqual(earned, []);
  assert.deepEqual(ends, [[expected === 'success' ? 'questComplete' : 'questFailed', q.uid]]);
  const end = p.rpg.quests.done.filter(d => d.uid === q.uid);
  assert.deepEqual(end.map(d => d.result), [expected]);
  const saved = structuredClone(p.rpg);
  const restored = questWorld({ catalog, dataPath, profile, rpg: saved, clock: w.now });
  restored.advance(60000);
  assert.deepEqual(restored.p.rpg.quests.done.filter(d => d.uid === q.uid), end);
  assert.equal(restored.events('questReward').length, 0);
  assert.deepEqual([...w.errors, ...restored.errors], []);
}
for (const [name, steps] of Object.entries(routes)) test(name + ' clan objective and restart', gate, () => play(name, steps));
test('P0B10L07 killing the knight loses the reward', gate, () => play('P0B10L07', ['read i.00', 'talk p.00', 'kill f.00', 'talk p.00'], 'failed'));

test('regional jobs use the local clan, even for a player belonging to a different clan', gate, () => {
  const name = 'B0B00Y00';
  const w = questWorld({ catalog, dataPath, profile: profileFor(catalog.quests.get(name)) });
  w.p.rpg.conditions = { vampire: { clanFactionId: clan } };
  const { offer } = drawOffer(w, name, 2000);
  ok(w.act('quest.accept', { offerId: offer.offerId }));
  const r = [...catalog.quests.get(name).def.resources.values()].find(r => r.value === '-2.6');
  const regional = factions.get(201).vam;
  assert.notEqual(regional, clan);
  assert.equal(w.p.rpg.quests.active[0].people[r.key].faction, regional);
});
