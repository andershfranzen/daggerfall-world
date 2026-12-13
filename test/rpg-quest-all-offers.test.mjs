// Offer sweep: every installed quest that the ordinary-offer analyser accepts is run through production actions, one
// fresh character each (harness and its stand-ins: test/support/quest-offers.mjs; scope: docs/quest-census.md).
//
//   ordinary route  quest.request draws from the full pool for a character who meets exactly that quest's row; the
//                   harness refuses other draws until the pool names the quest, checks quest.refuse, draws it again
//                   and accepts it
//   clan route      the ten Vampires-group files start through services.quests.startSpecial, as the clan trigger does
//   every quest     declared places/people/items/foes/clocks exist in the accepted instance; start-up prompts are
//                   answered yes; the character is saved as JSON and reloaded into a fresh runtime with the same
//                   instance and clocks; every clock that was running runs past its end
//
// This does not walk to objectives, fight, or check rewards: stronger, quest-specific checks stay in their own tests
// (PLAYED in tools/quest-eligibility.mjs). The executed set must equal the census's sweep set, so a quest that drops
// out of the pool, gains a route, or is skipped fails here. Skipped without local ARENA2 unless RPG_INTEGRATION_STRICT=1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installedArena2, installedCatalog, sweepQuest } from './support/quest-offers.mjs';
import { buildCensus, censusTotals } from '../tools/quest-eligibility.mjs';

const ARENA2 = installedArena2();
const gate = ARENA2 || process.env.RPG_INTEGRATION_STRICT === '1' ? {} : { skip: 'operator ARENA2 not present in gamedata/' };
const catalog = ARENA2 ? installedCatalog(ARENA2) : null;
const census = ARENA2 ? buildCensus({ dir: ARENA2 }) : null;
const expected = census ? census.rows.filter((r) => r.sweep) : [];
const records = new Map();
const ORDINARY_STEPS = ['offered', 'refused', 'reoffered', 'accepted', 'state', 'saved', 'reloaded'];
const CLAN_STEPS = ['accepted', 'state', 'saved', 'reloaded'];

test('the census sweep set covers every accepted file', gate, () => {
  const t = censusTotals(census);
  assert.ok(expected.length > 0);
  assert.equal(t.acceptedNotSwept, 0, census.rows.filter((r) => r.accepted && !r.sweep).map((r) => `${r.id} (${r.offer})`).join(', '));
  for (const r of expected) assert.equal(catalog.quests.get(r.id)?.analysis.offerable, true, `${r.id} accepted by the same catalogue`);
});

test('negative control: a file removed from the pool is reported missing, not passed', gate, () => {
  const id = expected.find((r) => r.sweep.route === 'ordinary').id;
  const entry = catalog.quests.get(id);
  const withdrawn = { ...entry, analysis: { ...entry.analysis, offerable: false } };
  const quests = new Map(catalog.quests);
  quests.set(id, withdrawn);
  const rec = sweepQuest({ catalog: { ...catalog, quests }, dataPath: ARENA2, entry: withdrawn, maxDraws: 300 });
  assert.match(rec.problems.join(' '), /not drawn from the ordinary pool/);
  assert.ok(!rec.steps.includes('accepted'));
});

for (const row of expected) {
  test(`${row.id}: ${row.sweep.route} route through production actions`, gate, () => {
    const rec = sweepQuest({ catalog, dataPath: ARENA2, entry: catalog.quests.get(row.id) });
    records.set(row.id, rec);
    assert.equal(rec.route, row.sweep.route, 'route agrees with the census');
    assert.deepEqual(rec.problems, [], `${row.id}: ${rec.problems.join(' / ')}`);
    for (const s of rec.route === 'ordinary' ? ORDINARY_STEPS : CLAN_STEPS) assert.ok(rec.steps.includes(s), `${row.id} reached ${s}`);
    if (rec.route === 'ordinary') assert.ok(rec.offerText > 0, 'offer text shown');
    if (rec.clocksRunning) assert.ok(rec.steps.includes('clock'), 'running clocks fire');
    if (rec.outcome?.startsWith('ended:')) assert.equal(rec.leftover, 0, 'quest entities removed after the end');
    else assert.equal(rec.outcome, 'active', 'still in the journal when not ended');
  });
}

test('executed coverage equals the census sweep set, with depth reported', gate, () => {
  const ran = [...records.keys()].sort();
  assert.deepEqual(ran, expected.map((r) => r.id).sort(), 'every swept file executed exactly once');
  const steps = {};
  const outcomes = {};
  for (const r of records.values()) {
    for (const s of r.steps) steps[s] = (steps[s] ?? 0) + 1;
    outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
  }
  const ordinary = expected.filter((r) => r.sweep.route === 'ordinary').length;
  for (const s of ['offered', 'refused', 'reoffered']) assert.equal(steps[s], ordinary, s);
  for (const s of ['accepted', 'state', 'saved', 'reloaded']) assert.equal(steps[s], expected.length, s);
  // Still active afterwards: any clock that was running has fired, and the quest waits on an objective this sweep
  // does not reach (listed, so the depth is visible in the test log).
  const waiting = [...records.values()].filter((r) => r.outcome === 'active');
  for (const r of waiting) assert.ok(!r.clocksRunning || r.steps.includes('clock'), `${r.id} clock fired`);
  const draws = [...records.values()].reduce((n, r) => n + r.draws, 0);
  console.log(`# offer sweep: ${records.size} files; stages ${JSON.stringify(steps)}; outcomes ${JSON.stringify(outcomes)}; ${draws} offers drawn; waiting on an objective: ${waiting.map((r) => r.id).join(' ') || 'none'}`);
});
