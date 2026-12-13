// Quest fidelity audit (tools/quest-eligibility.mjs, docs/quest-census.md). Checks that the census reports the
// analyser's own approximation and ignored-instruction flags, keeps "accepted by the static offer analyser" apart from
// "a cited play check names the quest", keeps the original --json row contract, and that the published counts and
// claims match the local installation. Reads ARENA2 from gamedata/ (or ARENA2_DIR); skipped without it unless
// RPG_INTEGRATION_STRICT=1. Nothing here starts a server or changes game state.
import { ROUTES, SCRIPTED, CLAN, NO_AWARD } from './support/quest-route-data.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCensus, censusTotals, structuredFlag, flagCategory, PLAYED, EVIDENCE_KIND, SWEEP_TEST, sweepRoute } from '../tools/quest-eligibility.mjs';
import { loadCatalog, catalogReport } from '../server/rpg/quests/catalog.js';
import { artifactResolver, loadMagicDef } from '../server/rpg/alchemy/magicdef.js';
import { DAEDRA_QUESTS } from '../server/rpg/special/daedra.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ARENA2 = [process.env.ARENA2_DIR, 'gamedata/DaggerfallGameFiles/arena2'].filter(Boolean).map((d) => resolve(ROOT, d))
  .find((d) => existsSync(join(d, 'A0C00Y10.QBN')));
const gate = ARENA2 ? {} : process.env.RPG_INTEGRATION_STRICT === '1' ? {} : { skip: 'operator ARENA2 not present in gamedata/' };
const census = ARENA2 ? buildCensus({ dir: ARENA2 }) : null;
const byId = census ? new Map(census.rows.map((r) => [r.id, r])) : null;
const doc = (f) => readFileSync(join(ROOT, 'docs', f), 'utf8');

/** Keys and order every row had before the audit fields were added (saved --json consumers depend on them). */
const LEGACY_PARSED = ['id', 'group', 'membership', 'minReq', 'engine', 'blockers', 'played', 'offer', 'need'];
const LEGACY_UNREADABLE = ['id', 'engine', 'offer', 'need', 'played'];
const ADDED = ['accepted', 'notAccepted', 'fidelity', 'approximations', 'ignored', 'flags', 'verification', 'sweep', 'objectiveRoute'];

test('structured flags carry the analyser line, its action and a reason (no data needed)', () => {
  assert.equal(structuredFlag('ignored', '__startup: location marker _L.00_').action, 'locationMarker');
  assert.equal(structuredFlag('approx', 'S.01: create foe _F.01_ every 4 minutes 5 times with 25% success').action, 'createFoe');
  assert.match(structuredFlag('approx', 'S.01: reveal _L.02_').reason, /status approx/);
  assert.deepEqual(structuredFlag('approx', 'person _P.01_: faction_code -2.1 is played by a generic resident'),
    { status: 'approx', task: null, action: 'person', line: 'person _P.01_', reason: 'faction_code -2.1 is played by a generic resident' });
  assert.equal(structuredFlag('approx', 'correction: a note').status, 'correction');
  assert.equal(flagCategory('S.17: place item _I.01_ at _L.02_'), 'place item _x_ at _x_');
  assert.equal(flagCategory('correction: anything'), 'source correction');
});

test('--json keeps the original row contract; audit fields follow it', gate, () => {
  const rows = JSON.parse(execFileSync(process.execPath, [join(ROOT, 'tools/quest-eligibility.mjs'), '--json'],
    { cwd: ROOT, env: { ...process.env, ARENA2_DIR: ARENA2 }, maxBuffer: 64 << 20 }).toString());
  assert.equal(rows.length, census.rows.length);
  for (const r of rows) {
    const legacy = r.engine === 'unreadable' ? LEGACY_UNREADABLE : LEGACY_PARSED;
    assert.deepEqual(Object.keys(r), [...legacy, ...ADDED], `${r.id} key order`);
    assert.ok(['runs', 'blocked', 'unreadable'].includes(r.engine));
    assert.ok(r.played === null || typeof r.played === 'string');
    assert.equal(typeof r.accepted, 'boolean');
    assert.ok(['unreadable', 'blocked', 'ignores-instructions', 'approximated', 'unflagged'].includes(r.fidelity), r.fidelity);
    assert.ok(['cited-test', 'citation-broken', 'unverified'].includes(r.verification.status));
  }
  assert.deepEqual(rows, JSON.parse(JSON.stringify(census.rows)), 'CLI and module agree');
});

test('flags are the catalogue analysis verbatim, and fidelity follows them', gate, () => {
  const magic = loadMagicDef(ARENA2);
  const art = artifactResolver(magic.records.filter((r) => r.type === 1 || r.type === 2));
  const cat = loadCatalog({ dataPath: ARENA2, artifact: (r) => !!art(r.detail ?? r.classicItem?.index) });
  assert.equal(census.rows.length, cat.quests.size + cat.failures.length);
  for (const q of cat.quests.values()) {
    const r = byId.get(q.name);
    assert.deepEqual(r.approximations, q.analysis.approximations, `${q.name} approximations`);
    assert.deepEqual(r.ignored, q.analysis.ignored, `${q.name} ignored`);
    assert.deepEqual(r.notAccepted, q.analysis.unsupported, `${q.name} reasons outside the pool`);
    assert.equal(r.accepted, q.analysis.offerable, `${q.name} accepted is the analyser result`);
    assert.equal(r.flags.length, r.approximations.length + r.ignored.length);
    assert.ok(r.flags.every((f) => f.reason && (f.status === 'correction' || f.action)), `${q.name}: every flag is classified`);
    const expected = r.engine === 'blocked' ? 'blocked' : r.ignored.length ? 'ignores-instructions' : r.approximations.length ? 'approximated' : 'unflagged';
    assert.equal(r.fidelity, expected, q.name);
  }
  assert.equal(censusTotals(census).accepted, catalogReport(cat).offerable.length, 'same pool as the operator report');
});

test('opcode 0x3c: decoded once, in B0B71Y03, which emits a one-shot sound', gate, () => {
  const with3c = census.rows.filter((r) => r.flags.some((f) => f.action === 'playSound' && f.line === 'play sound 19'));
  assert.deepEqual(with3c.map((r) => r.id), ['B0B71Y03']);
  const b = byId.get('B0B71Y03');
  assert.equal(b.engine, 'runs');
  assert.deepEqual(b.blockers, []);
  assert.equal(b.accepted, true);
  assert.equal(b.fidelity, 'approximated');
  assert.deepEqual(b.ignored, []);
  assert.equal(b.verification.status, 'cited-test');
  assert.equal(b.objectiveRoute.strategy, 'talk');
  assert.ok(!census.rows.some((r) => r.notAccepted.some((u) => /0x3c|unknown opcode/i.test(u))));
});

test('accepted (static) and verified (cited check) are independent facts', gate, () => {
  const t = censusTotals(census);
  assert.equal(t.acceptedUnverified, 0);
  assert.ok(t.verifiedOutsidePool > 0);
  assert.equal(t.verified + t.citationBroken, t.cited);
  assert.equal(t.citationBroken, 0, census.rows.filter((r) => r.verification.status === 'citation-broken').map((r) => `${r.id}: ${r.verification.missing}`).join('; '));
  for (const r of census.rows) {
    if (!r.played) { assert.equal(r.verification.status, 'unverified'); continue; }
    for (const f of r.verification.tests) {
      const src = readFileSync(join(ROOT, f), 'utf8');
      if (f === r.objectiveRoute?.test) assert.ok(readFileSync(join(ROOT, r.objectiveRoute.table), 'utf8').includes(r.id));
      else if (!DAEDRA_QUESTS.has(r.id)) assert.ok(src.includes(r.id), `${f} names ${r.id}`);
    }
  }
  assert.equal(byId.get('A0C00Y14').verification.kind, 'live-walk');
  assert.deepEqual(byId.get('A0C00Y14').verification.tests, ['test/rpg-natural-delivery.test.mjs']);
  assert.equal(byId.get('A0C00Y12').verification.kind, 'installed-data-fixture');
  assert.equal(byId.get('K0C00Y08').verification.kind, 'live-walk');
  assert.deepEqual(byId.get('K0C00Y08').verification.tests, ['test/rpg-quest-dungeon.test.mjs', 'test/rpg-quest-rare-book-walk.test.mjs']);
  for (const id of Object.keys(EVIDENCE_KIND)) assert.ok(PLAYED[id], `${id} has an evidence kind but no citation`);
  assert.equal(census.rows.filter((r) => DAEDRA_QUESTS.has(r.id) && r.verification.status === 'cited-test').length, 16);
});

test('the offer sweep is reported beside citations, never as one', gate, () => {
  const t = censusTotals(census);
  assert.ok(existsSync(join(ROOT, SWEEP_TEST)), SWEEP_TEST);
  for (const r of census.rows) {
    assert.equal(r.sweep?.route ?? null, sweepRoute(r), r.id);
    if (r.sweep) assert.equal(r.sweep.test, SWEEP_TEST);
    if (!r.accepted) assert.equal(r.sweep, null, `${r.id}: outside the pool, not swept`);
    // A sweep never turns into a citation: a named objective or a separate citation is required.
    if (!r.played) assert.equal(r.verification.status, 'unverified', r.id);
  }
  assert.equal(t.swept, t.sweptOrdinary + t.sweptClan);
  assert.equal(t.acceptedNotSwept, 0, 'every accepted file has a sweep route');
  assert.equal(t.sweepOnly, t.acceptedUnverified, 'accepted files without a citation are exactly the sweep-only ones');
});

test('the executable objective tables cover the ordinary pool and cover every clan trigger', gate, () => {
  const ids = route => census.rows.filter(r => r.sweep?.route === route).map(r => r.id).sort();
  assert.deepEqual(Object.keys({ ...ROUTES, ...SCRIPTED }).sort(), ids('ordinary'));
  assert.deepEqual(Object.keys(CLAN).sort(), census.rows.filter(r => r.group === 'Vampires').map(r => r.id).sort());
  assert.deepEqual(Object.keys(NO_AWARD).sort(), ['A0C00Y06', 'A0C0XY04', 'A0C41Y18']);
  for (const r of census.rows.filter(r => r.accepted)) {
    assert.ok(r.objectiveRoute, r.id);
    assert.ok(existsSync(join(ROOT, r.objectiveRoute.test)));
    assert.equal(r.objectiveRoute.result, NO_AWARD[r.id] ? 'failed' : 'success');
  }
});

test('published counts and claims match the installation', gate, () => {
  const t = censusTotals(census);
  const ignoredIds = census.rows.filter((r) => r.ignored.length).length;
  const census_md = doc('quest-census.md');
  const backlog = doc('classic-feature-backlog.md');
  for (const s of [
    `**${t.runs} passed static engine analysis**`,
    `**${t.accepted} of ${t.files - t.unreadable} pass the ordinary-offer analyser.**`,
    `${t.withApproximation} of the ${t.files - t.unreadable} parsed files have at least one approximation`,
    `${ignoredIds} have an ignored instruction`,
    `${t.unflagged} have neither`,
    `${t.verified} quests have a cited check`,
    `${t.acceptedUnverified} accepted files have none`,
    `**${t.swept} files run through the offer sweep**`,
    `${t.sweptOrdinary} through an ordinary offer and ${t.sweptClan} through the clan trigger`,
    `${t.acceptedNotSwept} accepted files are outside it`,
  ]) assert.ok(census_md.includes(s), `quest-census.md: ${s}`);
  for (const s of [`no known engine blocker in ${t.runs}`, `admitted ${t.accepted} to the ordinary-offer pool`]) {
    assert.ok(backlog.includes(s), `classic-feature-backlog.md: ${s}`);
  }
  // Stale claims from before 0x3c was decoded and before the uninterrupted Rare Book walk passed.
  for (const [name, text] of [['quest-census.md', census_md], ['classic-feature-backlog.md', backlog]]) {
    assert.doesNotMatch(text, /unresolved (opcode|instruction) `?0x3c|except 0x3c|reports `unknown opcode 0x3c`|does not offer B0B71Y03|\(one blocked\)/, name);
    assert.doesNotMatch(text, /uninterrupted outward walk still needs confirmation|continuous walk (back|to the entrance)[^.]*still need/i, name);
  }
});

test('every installed flag belongs to a behavior, with distinct quest IDs and independent feature counts', gate, () => {
  const report = JSON.parse(execFileSync(process.execPath, [join(ROOT, 'tools/quest-eligibility.mjs'), '--behaviors'],
    { cwd: ROOT, env: { ...process.env, ARENA2_DIR: ARENA2 } }).toString());
  assert.deepEqual(report, census.behaviors);
  assert.deepEqual(report.flagged, census.rows.filter(r => r.flags.length).map(r => r.id));
  assert.equal(report.groups.Unclassified, undefined);
  const groups = Object.values(report.groups);
  assert.deepEqual([...new Set(groups.flatMap(g => g.ids))].sort(), report.flagged.slice().sort());
  assert.equal(groups.reduce((sum, g) => sum + g.flags, 0), census.rows.flatMap(r => r.flags).length);
  for (const [label, group] of Object.entries(report.groups)) {
    assert.equal(new Set(group.ids).size, group.ids.length, label);
    assert.equal(Object.values(group.actions).reduce((a, b) => a + b, 0), group.flags);
    assert.ok(doc('quest-census.md').includes(`| ${label} | ${group.ids.length} | ${group.flags} |`), label);
  }
  assert.deepEqual(report.groups['Unknown location instruction'].ids, ['A0C10Y05', 'B0C00Y13', 'K0C10Y11', 'S0000007']);
  assert.ok(report.uses['Scaled gold'].includes('M0B00Y00'));
  assert.ok(report.uses['Scripted gold range'].includes('A0C00Y14'));
  assert.ok(!report.uses['Scaled gold'].includes('A0C00Y14'));
  assert.equal(report.uses['Active quest rumour'].length, 278);
  assert.equal(report.uses['Until monitor'].length, 16);
});
