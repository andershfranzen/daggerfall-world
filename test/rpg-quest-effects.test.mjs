// Synthetic instructions run through the production quest, combat, NPC and magic features.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRpgRuntime } from '../server/rpg/runtime.js';
import { install as quests } from '../server/rpg/quests.js';
import { install as combat } from '../server/rpg/combat.js';
import { install as magic } from '../server/rpg/magic.js';
import { install as npcs } from '../server/rpg/npcs.js';
import { analyseQuest } from '../server/rpg/quests/engine.js';
import { compileAction } from '../server/rpg/quests/actions.js';
import { metaFromName } from '../server/rpg/quests/catalog.js';
import { key, parseQuest } from '../server/rpg/quests/script.js';
import { decompileQbn, readQbn, SECTION } from '../server/rpg/quests/qbn.js';
import { questAnswer } from '../server/rpg/npcs/talk.js';
import { hash32 } from '../server/rpg/npcs/rules.js';
import { parseTextRsc } from '../client/gameplay/character/classic.js';
import { createCollision } from '../server/rpg/collision.js';
import { installedArena2, installedCatalog, drawOffer, profileFor, questWorld } from './support/quest-offers.mjs';

const town = 'town:Daggerfall/Gothway Garden';
const data = installedArena2();
const gate = { skip: !data && process.env.RPG_INTEGRATION_STRICT !== '1' && 'ARENA2 unavailable' };
const ok = r => assert.equal(r.ok, true, r.error);
function world(lines, { services = {}, count = 1, spells = false, qrc = '' } = {}) {
  const def = parseQuest(`Quest: T0C00Y01
QRC:

QuestorOffer: [1000]
Test offer.

AcceptQuest: [1002]
Test accepted.

Message: 1030
The seal on the letter is broken.

Message: 1031
The courier took the ferry.

${qrc}
QBN:
Person _giver_ group Questor
Person _friend_ group Resident1
Item _parcel_ letter anyInfo 1030
Place _house_ local house2
Foe _rat_ is ${count} Giant_rat
${lines}
`);
  const entry = { name: def.name, def, source: 'script', meta: { ...metaFromName(def.name), group: 'Commoners', membership: 'N', minReq: 0 }, analysis: analyseQuest(def) };
  assert.deepEqual(entry.analysis.unsupported, []);
  const catalog = { quests: new Map([[def.name, entry]]), failures: [] };
  const players = new Map(), sent = [];
  let engine, time = 0;
  const rt = createRpgRuntime({
    players, now: () => time, save() {}, send: (p, msg) => sent.push([p.id, msg.event]),
    features: [
      ctx => npcs(ctx, {}), ctx => combat(ctx, { random: () => 0.5, demoPath: [], nightSites: [] }),
      ...(spells ? [ctx => magic(ctx, { spellsStd: readFileSync(data + '/SPELLS.STD'), rng: () => 0 })] : []),
      ctx => { Object.assign(ctx.services, services); engine = quests(ctx, { catalog }); },
    ],
  });
  const join = (id, rpg) => {
    const p = { id, name: 'Tester', x: 0, z: 0, yaw: 0, rpg: rpg ?? { gold: 0, location: town, character: { name: 'Tester', level: 2, health: 50, maxHealth: 50 } } };
    players.set(id, p);
    rt.join(p);
    return p;
  };
  const p = join(1);
  const event = (kind, who = p) => sent.findLast(([id, ev]) => id === who.id && ev?.kind === kind)?.[1];
  const giver = { id: 'npc:fixture', kind: 'npc', role: 'crier', name: 'Anna', location: town, x: 0, z: -1, questGiver: true, faction: 201 };
  rt.entities.set(giver.id, giver);
  ok(rt.act(p, 'quest.request', { targetId: giver.id }));
  ok(rt.act(p, 'quest.accept', { offerId: event('questOffer').offerId }));
  const foes = () => [...rt.entities.values()].filter(e => e._quest?.foe && !e.dead);
  const run = (minutes = 0) => { time += minutes * 5000; engine.run(p); };
  return { rt, p, join, sent, inst: p.rpg.quests.active[0], event, run, foes, giver };
}

test('reservation triggers a survey, and only the selected interior satisfies a building visit', () => {
  let ready = false, surveys = 0;
  const portals = { at: () => ready ? [{ kind: 'building', to: 'interior:target', meta: { buildingType: 18 } }] : [],
    into: () => ({ from: town }) };
  const interiors = { status: () => surveys ? 'loading' : 'none', survey: async () => { surveys++; } };
  const { inst, p, run } = world(`
	create npc at _house_
	hide npc _friend_
	place npc _friend_ at _house_
	pc at _house_ set _visit_

_visit_ task:
	create npc _friend_
`, { services: { portals, interiors } });
  assert.equal(surveys, 1);
  assert.equal(inst.places.house.reserved, true);
  assert.equal(inst.people.friend.hidden, false);
  assert.equal(inst.people.friend.place, 'house');
  assert.equal(inst.tasks.visit.t, false);
  p.rpg.location = 'interior:wrong';
  run();
  assert.equal(inst.tasks.visit.t, false);
  ready = true;
  run();
  assert.equal(inst.tasks.visit.t, false);
  p.rpg.location = 'interior:target';
  run();
  assert.equal(inst.tasks.visit.t, true);
  assert.equal(inst.people.friend.place, 'home.friend');
  assert.equal(inst.people.friend.atHome, true);
  assert.equal(Object.keys(inst.people).length, 2);
});

test('readmap waits for MAPS, then writes once even for a previously known location', () => {
  let ready = false;
  const visited = [], notes = [];
  const travel = { lookup: () => ready ? { name: 'Gothway Garden' } : null, discover: (_, id) => { visited.push(id); return false; } };
  const { inst, run } = world('\treveal _house_ readmap', { services: { travel, automap: { write: (_, text) => notes.push(text) } } });
  assert.equal(inst.places.house.revealed, undefined);
  ready = true;
  run(); run();
  assert.deepEqual(visited, [town]);
  assert.deepEqual(notes, ['Read a map of Gothway Garden.']);
  assert.ok(inst.places.house.revealed);
});

test('restraint is per foe, breaks on damage and survives resync and out-of-order deaths', () => {
  const { inst, foes, run, p, rt } = world('\tplace foe _rat_ at _house_\n\trestrain foe _rat_', { count: 3 });
  const [a, b, c] = foes();
  assert.ok(foes().every(e => e.hostile === false));
  const { damageEntity, monsterThreatens } = rt.ctx.services;
  assert.equal(monsterThreatens(a, p), false);
  damageEntity(p, a, 1);
  run();
  assert.equal(monsterThreatens(a, p), true);
  assert.equal(b.hostile, false);
  damageEntity(p, c, c.hp);
  assert.deepEqual(foes(), [a, b]);
  assert.equal(inst.foes.rat.kills, 1);
  assert.deepEqual(inst.foes.rat.provoked, [0]);
});

test('a lethal first hit assigns evidence to the private corpse until the owner searches it', () => {
  const { inst, foes, rt, p, join, event } = world(`
	place foe _rat_ at _house_

_wound_ task:
	injured _rat_
	give item _parcel_ to _rat_

_death_ task:
	killed 1 _rat_
`);
  const [e] = foes();
  rt.ctx.services.damageEntity(p, e, e.hp);
  assert.equal(inst.tasks.wound.t, true);
  assert.equal(inst.tasks.death.t, true);
  assert.equal(inst.items.parcel.held, false);
  assert.equal(inst.items.parcel.corpse, e.id);
  assert.ok(e.lootable);
  const loot = who => rt.act(who, 'combat.loot', { targetId: e.id });
  const other = join(2);
  Object.assign(other, { x: e.x, z: e.z });
  assert.equal(loot(other).ok, false);
  assert.equal(inst.items.parcel.held, false);
  Object.assign(p, { x: e.x, z: e.z });
  ok(loot(p));
  assert.ok(event('loot').items.includes(inst.items.parcel.name));
  assert.equal(loot(p).ok, false);
  assert.equal(inst.items.parcel.held, true);
  assert.deepEqual(inst.foes.rat.holds, []);
  rt.ctx.emit('kill', { player: p, entity: e });
  assert.equal(inst.foes.rat.kills, 1);
});

test('a killed task adds late evidence and spendable gold to the body, triggering clicked item on search', () => {
  const { inst, foes, rt, p, event, run } = world(`
Item _cache_ gold range 5000 to 5000

  place foe _rat_ at _house_
  give item _cache_ to _rat_

_dead_ task:
  killed 1 _rat_
  give item _parcel_ to _rat_

_found_ task:
  clicked item _parcel_
  say 1031
`);
  const [e] = foes();
  rt.ctx.services.damageEntity(p, e, e.hp);
  assert.equal(inst.items.parcel.corpse, e.id);
  assert.equal(inst.tasks.found.t, false);
  assert.equal(p.rpg.gold, 0);
  Object.assign(p, { x: e.x, z: e.z });
  ok(rt.act(p, 'combat.loot', { targetId: e.id }));
  assert.equal(inst.tasks.found.t, true);
  assert.equal(event('questMessage').id, 1031);
  assert.deepEqual(event('loot').items, [inst.items.parcel.name]);
  assert.equal(event('loot').gold, 5000);
  assert.equal(p.rpg.gold, 5000);
  assert.equal(inst.items.cache.held, false);
  assert.equal(inst.items.cache.location, null);
  assert.equal(rt.act(p, 'combat.loot', { targetId: e.id }).ok, false);
  run();
  assert.equal(p.rpg.gold, 5000);
});

test('a delayed gold transfer survives a missing or searched body without opening ordinary loot again', () => {
  for (const reload of [false, true]) {
    const { foes, rt, p, join, run } = world(`
Item _cache_ gold range 25000 to 25000
Clock _later_ 0.00:02

  place foe _rat_ at _house_
  start timer _later_

_later_ task:
  give item _cache_ to _rat_

_found_ task:
  clicked item _cache_
`);
    const [e] = foes();
    rt.ctx.services.damageEntity(p, e, e.hp);
    Object.assign(p, { x: e.x, z: e.z });
    if (reload) {
      p.rpg = JSON.parse(JSON.stringify(p.rpg));
      rt.entities.delete(e.id);
    } else {
      ok(rt.act(p, 'combat.loot', { targetId: e.id }));
    }
    run(2);
    const pile = [...rt.entities.values()].find(x => x._quest?.item === 'cache');
    assert.deepEqual([pile.x, pile.z, pile.location], [e.x, e.z, e.location]);
    assert.equal(rt.act(p, 'combat.loot', { targetId: e.id }).ok, false);
    const other = join(2);
    Object.assign(other, { x: pile.x, z: pile.z });
    const take = who => rt.act(who, 'quest.click', { targetId: pile.id });
    assert.equal(take(other).ok, false);
    ok(take(p));
    assert.equal(p.rpg.quests.active[0].tasks.found.t, true);
    assert.equal(take(p).ok, false);
    assert.equal(p.rpg.gold, 25000);
    assert.equal(other.rpg.gold, 0);
  }
});

test('a bribe paid by prompt and its corpse stack cannot both be collected', () => {
  for (const lootFirst of [true, false]) {
    const { foes, rt, p, inst } = world(`
Item _bribe_ gold range 5000 to 5000

  place foe _rat_ at _house_

_hurt_ task:
  injured _rat_
  give item _bribe_ to _rat_
  prompt 1030 yes _take_ no _refuse_

_take_ task:
  get item _bribe_

variable _refuse_
`);
    const [e] = foes();
    rt.ctx.services.damageEntity(p, e, e.hp);
    Object.assign(p, { x: e.x, z: e.z });
    const loot = () => ok(rt.act(p, 'combat.loot', { targetId: e.id }));
    if (lootFirst) loot();
    ok(rt.act(p, 'quest.answer', { uid: inst.uid, yes: true }));
    if (!lootFirst) loot();
    assert.equal(p.rpg.gold, 5000);
    assert.equal(inst.items.bribe.held, false);
  }
});

test('installed S0000503 guardian search credits its gold and triggers the quest item branch', gate, async () => {
  // Stage dungeon selection and a floor marker. The quest script, combat and search are live.
  const ruins = [1, 2, 3, 4].map(n => ({ id: 'town:Daggerfall/Ruin ' + n, type: 'ruin', dungeonType: 1 }));
  const { p, rt, run, foes, event } = world('', { services: {
    travel: { lookup: () => ({ regionIndex: 17 }), regionLocations: () => ruins },
    npcs: { questSpawn: () => [{ key: 'guardian', x: 7, y: 0, z: 4 }] },
    giveItem(who, template, quantity) { if (template === 'gold') who.rpg.gold += quantity; },
  } });
  const service = rt.ctx.services.quests;
  service.catalog.quests.set('S0000503', installedCatalog(data).quests.get('S0000503'));
  const inst = service.start(p, 'S0000503');
  await settle();
  run();
  const body = foes().find(e => e._quest.foe === 'f.01');
  p.rpg.location = body.location;
  Object.assign(p, { x: body.x, z: body.z });
  rt.ctx.services.damageEntity(p, body, body.hp);
  assert.equal(inst.tasks['s.05'].t, false);
  assert.equal(inst.items['i.05'].corpse, body.id);
  const ordinaryGold = body._loot.filter(it => it.template === 'gold').reduce((n, it) => n + it.quantity, 0);
  ok(rt.act(p, 'combat.loot', { targetId: body.id }));
  assert.equal(inst.tasks['s.05'].t, true);
  assert.equal(inst.items['i.01'].held, true);
  assert.equal(p.rpg.gold, inst.items['i.05'].gold + ordinaryGold);
  assert.equal(event('loot').gold, p.rpg.gold);
});

test('each ambush wave keeps its own location and surviving entity', () => {
  const { p, run, foes } = world('\tcreate foe _rat_ every 1 minutes 2 times with 100% success');
  run(1);
  const [first] = foes();
  p.rpg.location = 'town:Daggerfall/Daggerfall';
  run(1);
  assert.equal(foes().length, 2);
  assert.equal(foes()[0], first);
  assert.equal(first.location, town);
  assert.equal(foes()[1].location, p.rpg.location);
});

test('SPELLS.STD quest spells reach each live foe once per queue entry, without spending mana', gate, () => {
  const { inst, run, foes, rt } = world('\tcast spell 17 on _rat_\n\tplace foe _rat_ at _house_', { spells: true, count: 2 });
  const [e, second] = foes();
  assert.equal(e._questSpellIndex, 1);
  assert.equal(second._questSpellIndex, 1);
  const status = rt.ctx.services.magicStatus;
  for (const foe of foes()) assert.equal(status(foe).shielded, 7);
  const mana = e.magicka;
  inst.foes.rat.spells.push(6);
  run(); run();
  assert.equal(e._questSpellIndex, 2);
  assert.equal(e.magicka, mana);
  assert.ok(status(e).invisible, JSON.stringify(status(e)));
});

test('installed dialogue item operands, legacy reservations and unknown marker operands survive decode', gate, () => {
  let items = 0, sites = 0;
  const markers = {};
  for (const file of readdirSync(data).filter(x => /\.qbn$/i.test(x))) {
    const raw = readQbn(readFileSync(data + '/' + file));
    for (const op of raw.ops.filter(o => o.code === 0x11)) {
      const hunt = file === 'S0000007.QBN';
      assert.equal(op.flags, 0);
      assert.equal(op.message, 0);
      assert.deepEqual(op.args.map(a => [a.section, a.value, a.not]), [
        [SECTION.STATE, hunt ? 36 : -1, false], [SECTION.PLACE, hunt ? 3 : 0, false],
        [0, 100, false], [0, file === 'B0C00Y13.QBN' ? 1440 : 27000, false],
      ], file);
      const site = raw.places[op.args[1].value];
      assert.deepEqual([site.scope, site.p1, site.p2], hunt ? [2, 0, 15] : file === 'B0C00Y13.QBN' ? [1, 0, -1] : [2, 0, 18], file);
    }
    const actions = decompileQbn(raw).lines.map(line => compileAction(line.trim()));
    const subjects = actions.filter(a => ['addDialog', 'dialogLink'].includes(a.name)).flatMap(a => a.args.refs.filter(r => r.kind === 'item'));
    const expected = raw.ops.filter(o => [10, 11].includes(o.code) && o.args[3]?.value >= 0);
    assert.equal(subjects.length, expected.length, file);
    items += subjects.length;
    for (const a of actions) {
      if (a.name === 'locationMarker') markers[file] = a.args.operands;
      if (a.name !== 'createNpcAt') continue;
      assert.ok(actions.some(b => b.name === 'placeNpc' && b.args.place === a.args.place), file);
      sites++;
    }
  }
  assert.equal(items, 23);
  assert.equal(sites, 8);
  assert.deepEqual(markers, { 'A0C10Y05.QBN': [100, 27000], 'B0C00Y13.QBN': [100, 1440], 'K0C10Y11.QBN': [100, 27000], 'S0000007.QBN': [100, 27000] });
});

test('private quest subjects respect single links, explicit reveals, session ownership and expiry', () => {
  const { rt, p, join, inst, event, giver } = world(`
	dialog link for item _parcel_
	dialog link for location _house_ person _friend_
	add dialog for item _parcel_
	add _friend_ as questor
`);
  const speak = who => {
    ok(rt.act(who, 'npc.talk', { targetId: giver.id }));
    return event('dialogue', who);
  };
  const ask = (who, session, topic) => rt.act(who, 'npc.topic', { targetId: giver.id, session, topic });
  const mine = speak(p);
  const own = mine.topics.filter(t => t.id.startsWith('quest:'));
  assert.equal(own.length, 1);
  const id = own[0].id;
  assert.equal(id, `quest:${inst.uid}:parcel`);
  assert.equal(ask(p, mine.session, `quest:${inst.uid}:house`).ok, false);
  const other = join(2);
  const theirs = speak(other);
  assert.ok(!theirs.topics.some(t => t.id === id));
  assert.equal(ask(other, theirs.session, id).ok, false);
  const rng = inst.rng;
  ok(ask(p, mine.session, id));
  assert.equal(event('dialogue').text, 'The seal on the letter is broken.');
  assert.equal(inst.rng, rng);
  const friend = [...rt.entities.values()].find(e => e._quest?.person === 'friend');
  Object.assign(p, { x: friend.x, z: friend.z });
  ok(rt.act(p, 'npc.talk', { targetId: friend.id }));
  assert.ok(event('dialogue').topics.some(t => t.id === 'work'));
  Object.assign(p, { x: 0, z: 0 });
  const session = speak(p).session;
  p.rpg.quests.active = [];
  assert.equal(ask(p, session, id).ok, false);
});

const settle = () => new Promise(resolve => setImmediate(resolve));
function markerWorld(lines, npcs) {
  const portals = { at: () => [{ kind: 'building', to: 'interior:target', meta: { buildingType: 18 } }], into: () => ({ from: town }) };
  return world(lines, { services: { portals, npcs } });
}

test('first placement selects the shared site marker even when actors bind before the item', async () => {
  const w = markerWorld(`
	place item _parcel_ at _house_
	place npc _friend_ at _house_ marker 1
	place foe _rat_ at _house_
`, {
    questItemMarkers: () => [{ key: 'item', x: -8, z: 7, y: 9, floor: 2 }],
    questSpawn: () => [{ key: 'first', x: 5, z: 6, y: 3 }, { key: 'second', x: 7, z: 8, y: 4 }],
  });
  assert.equal(w.foes().length, 0);
  await settle(); w.run();
  await settle(); w.run();
  const { people, items, places, foes } = w.inst;
  assert.equal(places.house.selectedMarker.id, 'item');
  assert.equal(people.friend.spawnAt.id, 'second');
  assert.deepEqual(foes.rat.spawnAt, items.parcel.markerAt);
  assert.deepEqual([w.foes()[0].x, w.foes()[0].z], [-8, 7]);
  const parcel = [...w.rt.entities.values()].find(e => e._quest?.item === 'parcel');
  assert.deepEqual([parcel.x, parcel.y, parcel.z], [-8, 2, 7]);
});

test('missing preferred markers wait for the other list and never move the site', async () => {
  let complete;
  const w = markerWorld(`
	place foe _rat_ at _house_
	place item _parcel_ at _house_
`, { questSpawn: () => [], questItemMarkers: () => new Promise(resolve => { complete = resolve; }) });
  await settle(); w.run();
  await settle(); w.run();
  assert.equal(w.foes().length, 0);
  assert.equal(w.inst.items.parcel.markerAt, null);
  complete([{ key: 'alternate', x: 7, z: 8, y: 1 }]);
  await settle(); w.run();
  assert.equal(w.inst.foes.rat.spawnAt.fallback, 'item');
  assert.equal(w.inst.items.parcel.markerAt.id, 'alternate');
  assert.equal(w.foes()[0].location, 'interior:target');
  assert.equal(w.inst.places.house.location, town);
});

test('an item can use a spawn marker, but a failed item survey cannot silently substitute one', async () => {
  for (const fail of [true, false]) {
    const w = markerWorld('\tplace item _parcel_ at _house_', {
      questItemMarkers: () => { if (fail) throw new Error('test interruption'); return []; },
      questSpawn: () => [{ key: 'spawn', x: 3, z: 4, y: 1 }],
    });
    await settle(); w.run();
    await settle(); w.run();
    if (fail) assert.equal(w.inst.items.parcel.markerAt, null);
    else assert.equal(w.inst.items.parcel.markerAt.fallback, 'spawn');
  }
});

test('one item use reaches both active watchers once and re-reading does not replay them', () => {
  const { inst, p, rt, run } = world(`
	get item _parcel_
	_parcel_ used do _first_
	_parcel_ used do _second_

_first_ task:
	change repute with _friend_ by +2

_second_ task:
	change repute with _friend_ by +3
`);
  const use = () => ok(rt.act(p, 'quest.use', { uid: inst.uid, item: 'parcel' }));
  assert.equal(inst.tasks.first.t, false);
  use();
  assert.ok(inst.tasks.first.t && inst.tasks.second.t);
  assert.equal(inst.items.parcel.useTask, undefined);
  const completed = structuredClone(inst.tasks);
  use(); run();
  assert.deepEqual(inst.tasks, completed);
});

test('daily windows include the last minute, close, then rearm the next day', () => {
  const { inst, run } = world(`
_window_ task:
	daily from 00:01 to 00:03
`);
  const open = () => inst.tasks.window.t;
  assert.equal(open(), false);
  run(1); assert.ok(open());
  run(2); assert.ok(open());
  run(1); assert.equal(open(), false);
  run(1437); assert.ok(open());
});

test('teleport waits for the authored marker, honors its floor and falls back to index zero', async () => {
  for (const [index, x] of [[1, 8], [5, 6]]) {
    const destinations = [];
    const portals = {
      at: () => [{ kind: 'building', to: 'interior:target', meta: { buildingType: 18 } }],
      into: () => ({ from: town, entrances: [{ enter: { x: 0, z: 0 } }] }),
      transfer: (p, dest) => { destinations.push(dest); p.rpg.location = dest.location; },
    };
    const npcs = { questSpawn: () => [6, 8].map(x => ({ id: 'm' + x, x, z: 7, floor: 2, y: 9 })) };
    const w = world('\tteleport pc to _house_ marker ' + index, { services: { portals, npcs, collision: { instanceWorld: () => ({}) } } });
    assert.equal(destinations.length, 0);
    await settle(); w.run(); w.run();
    assert.deepEqual(destinations, [{ location: 'interior:target', x, z: 7, y: 2, yaw: 0 }]);
  }
});

test('paid answer charges once and the poor branch gives no item', () => {
  for (const [gold, yes, balance, held] of [[20, true, 0, true], [19, true, 19, false], [20, false, 20, false]]) {
    const { p, rt, inst, run } = world(`
	prompt 1030 yes _purchase_ no _declined_

_purchase_ task:
	clicked _friend_ and at least 20 gold otherwise do _poor_
	get item _parcel_

variable _poor_
variable _declined_
`);
    p.rpg.gold = gold;
    ok(rt.act(p, 'quest.answer', { uid: inst.uid, yes }));
    run(1); run(5);
    assert.equal(p.rpg.gold, balance);
    assert.equal(!!inst.items.parcel.held, held);
    assert.equal(inst.tasks.poor.t, yes && gold < 20);
  }
});

test('place conversation text survives QBN decoding and the script parser', gate, () => {
  const raw = readQbn(readFileSync(data + '/S0000001.QBN'));
  const def = parseQuest(decompileQbn(raw).lines.join('\n'), { name: 'S0000001' });
  assert.equal(def.resources.get('l.00').infoMessage, 1015);
  assert.equal(def.resources.get('l.00').rumorMessage, 1016);
});

test('the first deployment announces a message once across actions, waves and reload', () => {
  const { p, sent, run, foes } = world(`
	create foe _rat_ every 1 minutes 2 times with 100% success msg 1030
	create foe _rat_ every 2 minutes 2 times with 100% success msg 1030
`);
  const count = () => sent.filter(([, e]) => e?.kind === 'questMessage' && +e.id === 1030).length;
  assert.equal(count(), 0);
  run(1);
  assert.equal(count(), 1);
  p.rpg = JSON.parse(JSON.stringify(p.rpg));
  for (let i = 0; i < 4; i++) run(1);
  assert.equal(foes().length, 4);
  assert.equal(count(), 1);
});

test('a later successful purchase clears the previous insufficient-gold state', () => {
  const { p, rt, inst, giver } = world(`
_purchase_ task:
	clicked _giver_ and at least 20 gold otherwise do _poor_
	get item _parcel_

variable _poor_
`);
  const talk = () => rt.ctx.emit('talk', { player: p, entity: giver });
  talk();
  assert.ok(inst.tasks.poor.t && !inst.tasks.purchase.t);
  p.rpg.gold = 21;
  talk();
  assert.ok(!inst.tasks.poor.t && inst.tasks.purchase.t);
  assert.equal(p.rpg.gold, 1);
  assert.ok(inst.items.parcel.held);
});

test('installed midnight and inverted repeating owners retain their QBN boundaries', gate, () => {
  const lines = id => decompileQbn(readQbn(readFileSync(data + '/' + id + '.QBN'))).lines;
  assert.ok(lines('A0C00Y22').includes('\tdaily from 21:00 to 24:00'));
  for (const [id, owner, first] of [
    ['A0C00Y17', '08', 'pc at _L.00_ set _S.06_'],
    ['C0B10Y05', '01', 'create foe _F.00_ every 21 minutes 20 times with 5% success'],
    ['S0000009', '08', 'send _F.01_ every 91 minutes 10 times with 10% success'],
  ]) {
    const script = lines(id);
    const index = script.indexOf('until _S.' + owner + '_ performed:');
    assert.ok(index >= 0, id);
    assert.equal(script[index + 1], '\t' + first, id);
  }
});

test('ambushes face the correct hemisphere and try the other side before a short placement', () => {
  const calls = [];
  const collision = {
    canWalkSegment: (loc, x, z, tx, tz) => { calls.push([tx, tz]); return calls.length > 1; },
    groundAt: (_, x, z) => x === 0 && z === 0 ? 1 : 2,
  };
  const { p, run, foes } = world('\tcreate foe _rat_ every 1 minutes 2 times with 100% success', { services: { collision } });
  run(1);
  const [a] = foes();
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], -calls[1][0]);
  assert.ok(Math.abs(calls[1][0] - a.x) < 0.01);
  assert.ok(a.z < 0 && Math.hypot(a.x, a.z) >= 5 && Math.hypot(a.x, a.z) <= 20);
  p.yaw = Math.PI / 2;
  p.rpg.location = 'wilderness:3,2';
  run(1);
  const b = foes()[1];
  assert.ok(b.x > 0 && Math.hypot(b.x, b.z) >= 8 && Math.hypot(b.x, b.z) <= 25);
});

test('a blocked group waits across reload without re-rolling, announcing or spending a wave', () => {
  let phase = 'loading', calls = 0;
  const collision = {
    status: () => ({ status: phase === 'loading' ? phase : 'ready' }),
    footY: () => 6,
    canWalkSegment: (_, x, z, tx, tz) => {
      calls++;
      // In the one-spot room only the point directly behind the player is reachable.
      return phase !== 'one spot' || (Math.abs(tx) < 0.01 && tz === 2);
    },
    groundAt: () => phase === 'no floor' ? null : phase === 'other storey' ? -1 : 6,
    instanceWorld: () => ({ isClear: (x, z, y, radius) => phase !== 'narrow' && radius === 0.65 }),
  };
  const { p, run, foes, sent } = world('\tcreate foe _rat_ every 1 minutes 1 times with 100% success msg 1030',
    { count: 3, services: { collision } });
  const messages = () => sent.filter(([, e]) => e?.kind === 'questMessage' && +e.id === 1030);
  run(1);
  assert.equal(calls, 0);
  const saved = p.rpg.quests.active[0];
  assert.equal(saved.foes.rat.ambush, undefined);
  assert.equal(messages().length, 0);
  p.rpg = JSON.parse(JSON.stringify(p.rpg));
  for (phase of ['no floor', 'other storey', 'narrow', 'one spot']) {
    calls = 0;
    run(5);
    if (phase === 'one spot') assert.ok(calls > 0 && calls <= 22, 'one bounded attempt per engine run');
    else assert.equal(calls, 0, 'reject bad floors and solids before sweeping the path');
    assert.equal(foes().length, 0, phase);
    assert.equal(messages().length, 0);
    assert.equal(p.rpg.quests.active[0].rng, saved.rng);
  }
  phase = 'open';
  run();
  assert.equal(foes().length, 3);
  assert.ok(foes().every(e => e.y === 6));
  assert.equal(messages().length, 1);
  run(5);
  assert.equal(foes().length, 3);
  assert.equal(p.rpg.quests.active[0].foes.rat.ambush, 1);
});

test('same-tick waves and later waves leave space for living quest actors on their floor', () => {
  const collision = {
    groundAt: () => 0,
    canWalkSegment: (_, x, z, tx, tz) => (Math.abs(tx) < 0.01 && tz === 2),
  };
  const { run, foes } = world(`
  create foe _rat_ every 1 minutes 1 times with 100% success
  create foe _rat_ every 1 minutes 1 times with 100% success
`, { services: { collision } });
  run(1);
  assert.equal(foes().length, 1);
  run(1);
  assert.equal(foes().length, 1);
  foes()[0].y = 5;
  run();
  assert.equal(foes().length, 2, 'the other storey is free');
  assert.deepEqual(foes().map(e => [e.x, e.z]), [[0, 2], [0, 2]]);
});

test('a timed encounter avoids visible residents, monsters and players without exposing private actors', () => {
  const collision = {
    groundAt: () => 0,
    canWalkSegment: (_, x, z, tx, tz) => Math.abs(tx) < 0.01 && tz === 2,
  };
  const { rt, join, run, foes } = world('\tcreate foe _rat_ every 1 minutes 1 times with 100% success',
    { services: { collision, presenceScope: q => q.scope } });
  const blocker = { id: 'blocker', kind: 'npc', location: town, x: 0, z: 2, y: 0 };
  rt.entities.set(blocker.id, blocker);
  run(1);
  assert.equal(foes().length, 0, 'resident occupies the only reachable point');
  blocker.kind = 'monster';
  run();
  assert.equal(foes().length, 0, 'a public monster still occupies it');
  blocker.visibleTo = new Set([1]);
  run();
  assert.equal(foes().length, 0, 'a monster visible to the owner still occupies it');
  blocker.visibleTo = [2];
  const other = join(2);
  other.z = 2;
  run();
  assert.equal(foes().length, 0, 'another player occupies it');
  other.scope = 'other-crew';
  run();
  assert.equal(foes().length, 1, 'a separate crew and another player’s private foe have no effect');
});

test('installed A0C00Y16 deploys three separated Barbarians on reachable Gothway Garden ground', gate, async t => {
  const catalog = installedCatalog(data);
  const entry = catalog.quests.get('A0C00Y16');
  const w = questWorld({ catalog, dataPath: data, profile: profileFor(entry), playerId: 1 });
  const draw = drawOffer(w, entry.name, 128);
  assert.ok(draw.offer);
  ok(w.act('quest.accept', { offerId: draw.offer.offerId }));
  const q = w.p.rpg.quests.active[0];
  assert.ok(q.tasks['s.01'].t, 'the seeded choice activates the Barbarian branch');
  const contact = [...w.rt.entities.values()].find(e => e._quest?.person === 'p.05');
  // Fixture positioning in the offer harness's stand-in house, then the real town.
  w.p.rpg.location = contact.location;
  Object.assign(w.p, { x: contact.x, z: contact.z });
  ok(w.act('quest.click', { targetId: contact.id }));
  w.p.rpg.location = town;
  Object.assign(w.p, { x: 0, z: 0, yaw: Math.PI / 3 });
  const { service } = createCollision(w.rt.ctx, { preloadDefault: false });
  const group = () => [...w.rt.entities.values()].filter(e => e._quest?.foe === 'f.00');
  w.advance(5000, 1);
  assert.equal(service.status(town).status, 'loading');
  assert.equal(group().length, 0);
  assert.equal((await service.whenSettled(town)).status, 'ready');
  w.advance(0, 1);
  const actors = group();
  assert.equal(actors.length, 3);
  const y = service.footY(w.p);
  const gaps = [];
  for (const [i, e] of actors.entries()) {
    assert.equal(e.monsterId, 143);
    assert.deepEqual(e.visibleTo, [w.p.id]);
    assert.ok(service.canWalkSegment(town, 0, 0, e.x, e.z, y));
    assert.equal(e.y, service.groundAt(town, e.x, e.z, y));
    assert.ok(service.instanceWorld(town).isClear(e.x, e.z, e.y, 0.65));
    assert.ok(Math.cos(e.yaw - Math.atan2(-e.x, e.z)) > 0.9999);
    for (const b of actors.slice(0, i)) gaps.push(Math.hypot(e.x - b.x, e.z - b.z));
  }
  assert.ok(Math.min(...gaps) >= 1.3);
  const state = JSON.parse(JSON.stringify(w.p.rpg));
  const resumed = questWorld({ catalog, dataPath: data, profile: profileFor(entry), playerId: 1, rpg: state, clock: w.now });
  resumed.advance(0, 1);
  const positions = rt => [...rt.entities.values()].filter(e => e._quest?.foe === 'f.00').map(e => [e.x, e.y, e.z, e.yaw]);
  assert.deepEqual(positions(resumed.rt), positions(w.rt));
  t.diagnostic(`A0C00Y16 • 3 Barbarians • shortest gap ${Math.min(...gaps).toFixed(2)} m • all 3 placements restored`);
});

test('installed rumours keep their person and place IDs through the script parser', gate, () => {
  let persons = 0, places = 0;
  for (const file of readdirSync(data).filter(x => /\.qbn$/i.test(x))) {
    const raw = readQbn(readFileSync(data + '/' + file));
    const { lines, symbols } = decompileQbn(raw);
    const def = parseQuest(lines.join('\n'), { name: file.slice(0, -4) });
    for (const [section, records] of [[SECTION.PERSON, raw.people], [SECTION.PLACE, raw.places]]) {
      for (const r of records.filter(r => r.rumorMessage)) {
        const { symbol } = symbols.find(s => s.section === section && s.index === r.index);
        assert.equal(def.resources.get(key(symbol))?.rumorMessage, r.rumorMessage, file);
        if (section === SECTION.PERSON) persons++; else places++;
      }
    }
  }
  assert.deepEqual([persons, places], [52, 2]);
});

test('TEXT.RSC hints respect the speaker, spymaster, session limit and same-building exception', gate, () => {
  const rsc = parseTextRsc(readFileSync(data + '/TEXT.RSC'));
  const subject = { kind: 'person', key: 'courier', sameBuilding: true };
  const speaker = { id: 'npc:merchant', role: 'merchant' };
  const hint = (s, seed = 4) => questAnswer(rsc, speaker, subject, s, 'neutral', seed);
  assert.equal(hint({}).rumor, true);
  assert.equal(hint({}, 0).rumor, false);
  assert.equal(hint({ spymaster: true }).rumor, false);
  assert.equal(hint({ answeredInfo: true }).rumor, true);
  subject.sameBuilding = false;
  assert.ok(!hint({ answeredInfo: true }).text.includes('%hnt'));
  assert.ok(hint({ spymaster: true, answeredInfo: true }).text.includes('%hnt'));
});

test('a live topic expands the selected rumour only once without spending quest RNG', gate, () => {
  const { p, rt, inst, event, giver } = world(`
Person _courier_ group Resident1 anyInfo 1030 rumors 1031
`);
  rt.ctx.dataFile = name => data + '/' + name;
  let id;
  for (let n = 0; n < 1000; n++) {
    const candidate = 'npc:merchant' + n;
    if (hash32(candidate) % 13 === 4 && hash32(candidate + ':courier') % 20 < 7) { id = candidate; break; }
  }
  assert.ok(id);
  const merchant = { ...giver, id, role: 'merchant' };
  rt.entities.set(id, merchant);
  ok(rt.act(p, 'npc.talk', { targetId: id }));
  const { session, topics } = event('dialogue');
  const topic = topics.find(t => t.id.endsWith(':courier')).id;
  const ask = () => ok(rt.act(p, 'npc.topic', { targetId: id, session, topic }));
  const rng = inst.rng;
  ask();
  assert.match(event('dialogue').text, /courier took the ferry/);
  ask();
  assert.doesNotMatch(event('dialogue').text, /courier took the ferry|seal on the letter|%hnt/);
  assert.equal(inst.rng, rng);
});

test('a missing corpse leaves its unclaimed evidence at the saved death position', () => {
  const { p, foes, rt, run } = world('\tplace foe _rat_ at _house_\n\tgive item _parcel_ to _rat_');
  const [e] = foes();
  rt.ctx.services.damageEntity(p, e, e.hp);
  const parcel = () => [...rt.entities.values()].find(x => x._quest?.item === 'parcel');
  assert.equal(parcel(), undefined);
  p.rpg = JSON.parse(JSON.stringify(p.rpg));
  rt.entities.delete(e.id);
  run();
  const dropped = parcel();
  assert.deepEqual([dropped.location, dropped.x, dropped.z], [e.location, e.x, e.z]);
  Object.assign(p, { x: e.x, z: e.z });
  ok(rt.act(p, 'quest.click', { targetId: dropped.id }));
  assert.ok(p.rpg.quests.active[0].items.parcel.held);
  assert.equal(parcel(), undefined);
});

test('progress rumours reveal names on hearing, then the correct private outcome lasts one week', () => {
  const qrc = `RumorsDuringQuest: [1005]
Has anyone seen _friend_?

RumorsPostSuccess: [1007]
The courier made it.

RumorsPostFailure: [1006]
The courier never arrived.

QuestorPostSuccess: [1008]
Well done, %pcf.

QuestorPostFailure: [1009]
Too late, %pcf.
`;
  for (const yes of [true, false]) {
    const { p, rt, inst, event, giver, join, run } = world(`
  dialog link for person _friend_
  prompt 1030 yes _deliver_ no _refuse_

_deliver_ task:
  give pc nothing
  end quest

_refuse_ task:
  end quest
`, { qrc });
    const qt = rt.ctx.services.quests;
    giver.role = 'townsfolk'; // a speaker offering the rumours topic
    const talk = who => {
      ok(rt.act(who, 'npc.talk', { targetId: giver.id }));
      return event('dialogue', who);
    };
    const hear = who => {
      ok(rt.act(who, 'npc.topic', { targetId: giver.id, session: talk(who).session, topic: 'rumours' }));
      return event('dialogue', who).text;
    };
    const rng = inst.rng;
    assert.equal(qt.talk(p).rumours[0].id, 1005);
    assert.ok(inst.hiddenTopics.friend);
    assert.equal(hear(p), 'Has anyone seen ' + inst.people.friend.name + '?');
    assert.ok(!inst.hiddenTopics.friend);
    assert.equal(inst.rng, rng);
    ok(rt.act(p, 'quest.answer', { uid: inst.uid, yes }));
    assert.equal(p.rpg.quests.active.length, 0);
    p.rpg = JSON.parse(JSON.stringify(p.rpg));
    const greeting = yes ? 'Well done, Tester.' : 'Too late, Tester.';
    assert.equal(talk(p).text, greeting);
    assert.equal(hear(p), yes ? 'The courier made it.' : 'The courier never arrived.');
    assert.equal(qt.talk(p).rumours[0].id, yes ? 1007 : 1006);
    const witness = join(2);
    assert.notEqual(talk(witness).text, greeting);
    assert.equal(qt.answerRumour(witness, inst.uid, 0), null);
    assert.equal(qt.greeting(p, 'npc:another'), undefined);
    run(7 * 1440);
    assert.equal(talk(p).text, greeting);
    run(1);
    assert.notEqual(talk(p).text, greeting);
    assert.equal(qt.answerRumour(p, inst.uid, 0), null);
    assert.deepEqual(qt.talk(p).rumours, []);
    assert.equal(p.rpg.quests.done.length, 1, 'the journal history stays');
  }
});

test('a prompt starts the selected global task and leaves its sibling unset after reload', () => {
  for (const yes of [true, false]) {
    const { p, rt, inst, run } = world(`
  prompt 1030 yes _west_ no _east_

Global52 _west_
  get item _parcel_

Global53 _east_
  say 1031
`);
    p.rpg = JSON.parse(JSON.stringify(p.rpg));
    ok(rt.act(p, 'quest.answer', { uid: inst.uid, yes }));
    run();
    assert.deepEqual(p.rpg.quests.globals, { [yes ? 52 : 53]: true });
    assert.equal(p.rpg.quests.active[0].items.parcel.held, yes);
    assert.equal(rt.act(p, 'quest.answer', { uid: inst.uid, yes: !yes }).ok, false);
  }
});

test('stopped timers resume at the remaining minute after reload and completed timers stay finished', () => {
  const { p, rt, run, giver } = world(`
Clock _due_ 0.00:10

  start timer _due_

_pause_ task:
  clicked npc _giver_
  stop timer _due_
  prompt 1030 yes _again_ no _abandon_

_again_ task:
  start timer _due_

_due_ task:
  get item _parcel_
  start timer _due_

variable _abandon_
`);
  run(3);
  ok(rt.act(p, 'npc.talk', { targetId: giver.id }));
  p.rpg = JSON.parse(JSON.stringify(p.rpg));
  const q = p.rpg.quests.active[0];
  assert.deepEqual(q.clocks.due, { total: 10, remaining: 7, endAt: null, running: false, done: false });
  run(100);
  ok(rt.act(p, 'quest.answer', { uid: q.uid, yes: true }));
  assert.equal(q.clocks.due.endAt, 110);
  run(6);
  assert.equal(q.items.parcel.held, false);
  run(1);
  assert.ok(q.items.parcel.held);
  assert.ok(q.clocks.due.done);
  assert.equal(q.clocks.due.running, false);
});

test('occupation selects the home venue, then a marked residence before a public fallback', () => {
  for (const marked of [true, false]) {
    const portals = { at: () => [15, 10, 17, 18, 19].map(buildingType => ({
      kind: 'building', to: 'interior:' + buildingType, meta: { buildingType, hasQuestMarker: buildingType !== 10 || marked },
    })) };
    const { inst } = world('Person _reader_ group Librarian\n\n  create npc _reader_', { services: { portals } });
    assert.equal(inst.places['home.friend'].interior, 'interior:17');
    assert.equal(inst.places['home.reader'].interior, marked ? 'interior:10' : 'interior:19');
    assert.equal(inst.places.house.interior, 'interior:18', 'script owns its site before homes are chosen');
  }
});

test('a saved item restores the shared site before an unbound NPC can select another marker', async () => {
  const w = markerWorld(`
  place item _parcel_ at _house_
  place npc _friend_ at _house_
`, {
    questItemMarkers: () => [{ key: 'saved', x: -8, z: 7, y: 2 }],
    questSpawn: () => [{ key: 'different', x: 5, z: 6, y: 3 }],
  });
  await settle(); w.run();
  const saved = structuredClone(w.p.rpg);
  const inst = saved.quests.active[0];
  assert.equal(inst.items.parcel.markerAt.id, 'saved');
  delete inst.people.friend.spawnAt;
  delete inst.places.house.markerPreference;
  delete inst.places.house.selectedMarker;
  w.p.rpg = saved;
  w.run(); await settle(); w.run();
  assert.deepEqual(inst.people.friend.spawnAt, inst.items.parcel.markerAt);
  assert.equal(inst.places.house.selectedMarker.id, 'saved');
});

test('until actions get their first pass before the stop condition, then stay stopped', () => {
  const { inst, run, sent } = world(`
  start task _complete_

variable _complete_

until _complete_ performed:
  say 1030
`);
  run(1); run(5);
  assert.equal(inst.tasks['until.complete'].t, false);
  assert.equal(sent.filter(([, e]) => e?.kind === 'questMessage' && e.id === 1030).length, 1);
});
