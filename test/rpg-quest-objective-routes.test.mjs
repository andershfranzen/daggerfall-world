// Objective routes: ordinary installed quests driven to SUCCESS by a character who does the work, through the real
// quest feature (driver and labelled stand-ins: test/support/quest-objective-routes.mjs; scope and fixture
// constraints: docs/quest-objective-routes.md). Complements the offer sweep (test/rpg-quest-all-offers.test.mjs),
// which stops at acceptance and clocks.
//
// For every quest in ROUTES, on a fresh character drawn from the full ordinary pool:
//   route      the recorded strategy takes, talks, fights, uses, drops and answers until production ends the quest;
//              the result must be `success` with one questComplete event, and the objective kinds that changed the
//              instance must be the recorded ones
//   payment    gold gained equals the gold of the questReward events the feature sent for this quest
//   no repeat  talking to the giver again, revisiting, a day passing, answering, and a JSON save reloaded into a fresh
//              runtime add no gold, no reward, no end event and no second journal entry
//   control    the same quest with only the questor and time (strategy `idle`) does not succeed and pays no gold, so
//              the objectives were needed
// SHORTCUTS are quests the idle control also completes; they are run and reported, not counted as routes.
// QUEST_ROUTES_DISCOVER=1 also tries every strategy on the ordinary quests without a recorded strategy and prints the
// table to paste. Skipped without local ARENA2 unless RPG_INTEGRATION_STRICT=1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installedArena2, installedCatalog } from './support/quest-offers.mjs';
import {
  ROUTES, SHORTCUTS, STRATEGIES, STRATEGY_ORDER, MIN_MS, openRoute, driveRoute, replayAfterEnd, discoverRoute, objectiveKinds,
} from './support/quest-objective-routes.mjs';
import { SCRIPTED } from './support/quest-route-data.mjs';
import { buildCensus } from '../tools/quest-eligibility.mjs';

const ARENA2 = installedArena2();
const gate = ARENA2 || process.env.RPG_INTEGRATION_STRICT === '1' ? {} : { skip: 'operator ARENA2 not present in gamedata/' };
const catalog = ARENA2 ? installedCatalog(ARENA2) : null;
const census = ARENA2 ? buildCensus({ dir: ARENA2 }) : null;
const ordinary = census ? census.rows.filter((r) => r.sweep?.route === 'ordinary').map((r) => r.id) : [];
const evidence = new Map();

function assertNoRepeat(id, again) {
  assert.ok(again.talked && again.reloadedTalked, `${id}: the giver could be spoken to after the end`);
  assert.equal(again.goldDelta, 0, `${id}: no gold after the end`);
  assert.equal(again.extraRewards, 0, `${id}: no reward event after the end`);
  assert.equal(again.extraEnds, 0, `${id}: no second end event`);
  assert.equal(again.doneEntries, 1, `${id}: one journal entry`);
  assert.equal(again.activeAgain, false, `${id}: not active again`);
  assert.equal(again.answerRefused, true, `${id}: an ended quest takes no answer`);
  assert.equal(again.reloadedGoldDelta, 0, `${id}: no gold after reload`);
  assert.equal(again.reloadedRewards, 0, `${id}: no reward after reload`);
  assert.equal(again.reloadedDoneEntries, 1, `${id}: one journal entry after reload`);
  assert.equal(again.reloadedActive, false, `${id}: not active after reload`);
  assert.deepEqual(again.errors, [], `${id}: no runtime errors`);
}

function assertSuccess(id, rec) {
  assert.equal(rec.status, 'success', `${id} (${rec.strategy}) ended ${rec.status}; steps ${rec.steps.join(' > ')}`);
  assert.deepEqual(rec.results, ['questComplete'], `${id}: one questComplete event`);
  assert.equal(rec.gold, rec.rewards.reduce((n, r) => n + r.gold, 0), `${id}: gold gained equals the rewards sent`);
  assert.deepEqual(rec.errors, [], `${id}: no runtime errors`);
}

test('route tables name ordinary sweep quests, once each', gate, () => {
  const routed = Object.keys(ROUTES);
  const shortcut = Object.keys(SHORTCUTS);
  assert.ok(routed.length > 0);
  for (const id of [...routed, ...shortcut]) assert.ok(ordinary.includes(id), `${id} is in the census's ordinary sweep set`);
  assert.deepEqual(routed.filter((id) => shortcut.includes(id)), [], 'a quest is either a route or a shortcut');
  for (const [id, [s]] of Object.entries({ ...ROUTES, ...SHORTCUTS })) assert.ok(STRATEGY_ORDER.includes(s), `${id}: strategy ${s}`);
});

test('negative control: without the objective the questor neither completes nor pays (K0C00Y08)', gate, async () => {
  const entry = catalog.quests.get('K0C00Y08');
  const idle = (await driveRoute({ catalog, dataPath: ARENA2, entry, strategy: 'idle' })).rec;
  assert.notEqual(idle.status, 'success');
  assert.equal(idle.gold, 0);
  assert.deepEqual(idle.results.filter((r) => r === 'questComplete'), []);
  // The same character with the route takes the book from the dungeon and is paid by the questor.
  const run = await driveRoute({ catalog, dataPath: ARENA2, entry, strategy: ROUTES.K0C00Y08[0] });
  assert.equal(run.rec.status, 'success');
  assert.ok(run.rec.steps.includes('take i.02') && run.rec.steps.at(-1) === 'talk giver', run.rec.steps.join(' > '));
  assert.ok(run.rec.gold > 0);
});

// The party host gives the gold and gem directly. Reporting to the guard's employer
// would show a different ending. The tenth minute belongs to the expiry branch.
for (const minutes of [9, 10]) {
  test(`M0B40Y30 guest rescue after ${minutes} minutes`, gate, () => {
    const entry = catalog.quests.get('M0B40Y30');
    const { w, uid, ended, error } = openRoute({ catalog, dataPath: ARENA2, entry });
    assert.ifError(error);
    const q = w.p.rpg.quests.active.find(i => i.uid === uid);
    const must = (verb, args) => assert.equal(w.act(verb, args).ok, true, verb);
    w.advance(18 * 60 * MIN_MS);
    const host = [...w.rt.entities.values()].find(e => e._quest?.uid === uid && e._quest.person === 'partyman');
    assert.equal(host.location, q.places.partyhouse.interior);
    must('test.walk', { to: host.location });
    w.p.x = host.x;
    w.p.z = host.z + 1;
    must('test.talk', { targetId: host.id });
    for (let i = 0; i < 90 && !q.prompt; i++) w.advance(MIN_MS);
    assert.equal(q.prompt?.id, 1058);
    must('quest.answer', { uid, yes: true });
    assert.equal(q.faces[0].person, 'guest');
    assert.equal(q.clocks.race.total, 10);
    w.advance(minutes * MIN_MS);
    must('test.walk', { to: q.places.hospital.interior });
    w.advance(0);
    const saved = minutes < 10;
    const ids = w.events('questMessage').filter(e => e.uid === uid).map(e => e.id);
    assert.deepEqual(ids.filter(id => [1004, 1060, 1061, 1063].includes(id)), saved ? [1060, 1063] : [1061]);
    assert.deepEqual(ended, [{ kind: saved ? 'questComplete' : 'questFailed', uid, reputation: saved ? 5 : -2 }]);
    assert.deepEqual(w.events('questReward').map(e => e.item), saved ? [q.items.gold.gold + ' gold', 'gem'] : []);
    assert.equal(w.p.rpg.gold, saved ? q.items.gold.gold : 0);
    assert.equal(q.faces.length, 0);
    assert.deepEqual(w.errors, []);
  });
}

for (const [id, [strategy, kinds]] of Object.entries(ROUTES)) {
  test(`${id}: ${strategy} route to success, paid once`, gate, async () => {
    const entry = catalog.quests.get(id);
    const run = await driveRoute({ catalog, dataPath: ARENA2, entry, strategy });
    const { rec } = run;
    assertSuccess(id, rec);
    assert.equal(objectiveKinds(rec.steps), kinds, `${id}: objective kinds (steps ${rec.steps.join(' > ')})`);
    const again = await replayAfterEnd(run);
    assertNoRepeat(id, again);
    const idle = (await driveRoute({ catalog, dataPath: ARENA2, entry, strategy: 'idle' })).rec;
    assert.notEqual(idle.status, 'success', `${id}: the questor alone does not complete it`);
    assert.equal(idle.gold, 0, `${id}: the questor alone pays nothing`);
    evidence.set(id, { strategy, kinds, steps: rec.steps, gold: rec.gold, rewards: rec.rewards.map((r) => r.item), idle: idle.status });
  });
}

for (const [id, [strategy]] of Object.entries(SHORTCUTS)) {
  test(`${id}: shortcut quest, ${strategy} route still pays once (reported, not counted)`, gate, async () => {
    const entry = catalog.quests.get(id);
    const run = await driveRoute({ catalog, dataPath: ARENA2, entry, strategy });
    assertSuccess(id, run.rec);
    assertNoRepeat(id, await replayAfterEnd(run));
    const idle = (await driveRoute({ catalog, dataPath: ARENA2, entry, strategy: 'idle' })).rec;
    console.log(`shortcut ${id}: idle control ${idle.status}, ${idle.gold} gold after ${idle.steps.join(' > ') || 'no step'}`);
  });
}

test('coverage report', gate, async () => {
  const listed = new Set([...Object.keys(ROUTES), ...Object.keys(SHORTCUTS)]);
  const without = ordinary.filter((id) => !listed.has(id));
  assert.deepEqual(without.filter(id => !SCRIPTED[id]), [], 'ordinary quests missing both strategies and explicit routes');
  if (Object.keys(ROUTES).every((id) => evidence.has(id))) {
    const gold = [...evidence.values()].reduce((n, e) => n + e.gold, 0);
    console.log(`objective routes: ${evidence.size} of ${ordinary.length} ordinary quests reached success with the objective needed (${gold} gold in all, paid once); ${Object.keys(SHORTCUTS).length} shortcuts; ${without.length} covered separately by scripted routes`);
  }
  if (process.env.QUEST_ROUTES_DISCOVER !== '1') return;
  for (const id of without) {
    const d = await discoverRoute({ catalog, dataPath: ARENA2, entry: catalog.quests.get(id) });
    const idle = d.route ? (await driveRoute({ catalog, dataPath: ARENA2, entry: catalog.quests.get(id), strategy: 'idle' })).rec : null;
    const tail = d.attempts.at(-1);
    console.log(d.route
      ? `discovered '${id}': ['${d.route}', '${objectiveKinds(d.run.rec.steps)}'], idle ${idle.status} ${idle.gold} gold`
      : `no route ${id}: ${d.attempts.map((a) => `${a.strategy}:${a.status}`).join(' ')}; last steps ${tail.steps.slice(-6).join(' > ')}`);
  }
  assert.ok(Object.keys(STRATEGIES).length >= STRATEGY_ORDER.length);
});
