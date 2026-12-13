import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { offlineCheck, summary as dfuSummary } from './dfu/check.mjs';
import { resistanceRate } from './distribution.mjs';
import { checkCareers } from './careers.mjs';
import { observe } from './probes.mjs';
import { register, suites } from './register.mjs';
import { fingerprint, referenceFiles, worksheet, compareDos, regressionChanges } from './comparison.mjs';
import { questResults } from './quest-results.mjs';
import { buildCensus, censusTotals } from '../quest-eligibility.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = resolve(process.env.ARENA2_DIR || join(root, 'gamedata/DaggerfallGameFiles/arena2'));
const dos = resolve(process.env.DFW_DOS_DIR || join(root, '.ref/dos'));
const captures = join(root, '.ref/observations');
const { values: opt } = parseArgs({ options: {
  installed: { type: 'boolean' }, reference: { type: 'boolean' }, worksheet: { type: 'boolean' },
} });
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const json = value => JSON.stringify(value, null, 2) + '\n';
const portable = [...observe(), resistanceRate()];
function withClassFiles(arena2) {
  const { careers, summary } = checkCareers(arena2);
  return { observations: [...observe(careers), resistanceRate()], classes: summary };
}
if (opt.worksheet) {
  if (opt.installed || opt.reference) {
    console.error('Use --worksheet separately from --installed or --reference.');
    process.exit(1);
  }
  try {
    const { identity, arena2 } = referenceFiles(dos);
    mkdirSync(captures, { recursive: true });
    const path = join(captures, 'worksheet.json');
    writeFileSync(path, json(worksheet(withClassFiles(arena2).observations, identity)), { flag: 'wx' });
    console.log('Blank DOS worksheet written to', path);
  } catch (error) {
    console.error(error.code === 'EEXIST' ? 'Worksheet already exists. Archive it before creating another.' : error.message);
    process.exitCode = 1;
  }
  process.exit(process.exitCode ?? 0);
}
const mode = opt.reference ? 'reference' : opt.installed ? 'classic' : 'portable';
const out = join(root, 'progress/parity', mode);
mkdirSync(out, { recursive: true });
for (const name of ['report.json', 'report.md']) rmSync(join(out, name), { force: true });
const report = {
  mode, started: new Date().toISOString(), node: process.version, errors: [],
  changes: regressionChanges(portable, read(join(root, 'tools/parity/local-baseline.json'))),
  observations: portable, register, dos: { status: 'unmeasured', comparisons: [] },
};
if (report.changes.length) report.errors.push('Local probe drift. Inspect changes in report.json.');
for (const file of suites) if (!existsSync(join(root, file))) report.errors.push('Missing test ' + file);

function run(name, args, extraEnv = {}) {
  console.log('Running', name);
  const result = spawnSync(process.execPath, args, {
    cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, ARENA2_DIR: dir, RPG_INTEGRATION_STRICT: '1', ...extraEnv },
  });
  const log = (result.stdout ?? '') + (result.stderr ?? '');
  writeFileSync(join(out, name + '.log'), log);
  if (result.error || result.status !== 0) report.errors.push(name + ' failed. See ' + name + '.log');
  return result.stdout ?? '';
}

function installed() {
  report.data = fingerprint(dir);
  const versionFile = join(dir, 'VERSTR.DAT');
  if (existsSync(versionFile)) {
    const marker = readFileSync(versionFile, 'latin1').match(/Daggerfall Build #\x00\s*(\d+)\x00/);
    if (marker) report.data.buildMarker = marker[1];
  }
  Object.assign(report, withClassFiles(dir));
  for (const name of ['A0C00Y10.QBN', 'SPELLS.STD']) {
    if (!existsSync(join(dir, name))) throw new Error('Missing installed test input ' + name);
  }
  const census = buildCensus({ dir });
  report.quests = censusTotals(census);
  writeFileSync(join(out, 'quests.json'), json(census.rows));
  const q = report.quests;
  if (!q.files || q.blocked || q.citationBroken || q.acceptedNotSwept || q.acceptedRouted !== q.accepted) report.errors.push('Quest catalogue or citation issue. See quests.json');
  console.log('Quest files', q.files, 'with approximation or correction', q.withApproximation, 'with ignored actions', q.withIgnored);
  const world = join(out, 'world');
  const summary = join(world, 'classic/summary.json');
  rmSync(summary, { force: true });
  run('world', ['tools/world-audit/index.mjs', '--mode', 'classic', '--strict', '--arena2', dir, '--out', world]);
  const { reconcile, coverage, failures } = read(summary);
  report.world = { reconcile, geometry: coverage.geometry, reachable: coverage.reachable, failures };
  if (!reconcile.ok || !reconcile.records || failures.implementation || !coverage.geometry.routeScenes.n ||
      coverage.geometry.routeScenes.n !== coverage.geometry.routeScenes.d) report.errors.push('Incomplete world audit');
  // A local World of Daggerfall pack otherwise auto-activates in live servers
  // even when the map auditor explicitly selects classic mode.
  const emptyPack = mkdtempSync(join(tmpdir(), 'dfw-classic-'));
  let tap;
  try {
    tap = run('foundation', ['--test', '--test-reporter=tap', '--test-concurrency=2', ...suites], { WOD_PATH: emptyPack });
  } finally {
    rmSync(emptyPack, { recursive: true, force: true });
  }
  if (/\[worlddata\] \d+ block and |\[wilderness\] World of Daggerfall:/.test(tap)) {
    report.errors.push('World of Daggerfall replacements activated during classic suite');
  }
  const tests = Object.fromEntries([...tap.matchAll(/^# (tests|pass|fail|skipped|cancelled|todo) (\d+)$/gm)].map(m => [m[1], Number(m[2])]));
  report.tests = tests;
  const results = report.questResults = questResults(census.rows, tap);
  if (results.missingOffers.length || results.missingObjectives.length) {
    report.errors.push('Missing passing quest cases. See questResults in report.json');
  }
  if (!tests.tests || tests.tests !== tests.pass || tests.skipped !== 0 || tests.todo !== 0 ||
      tests.fail !== 0 || tests.cancelled !== 0) report.errors.push('Foundation suite incomplete. See foundation.log');
}

function compare() {
  const { identity, arena2 } = referenceFiles(dos);
  const doc = read(join(captures, 'observations.json'));
  if (opt.installed && fingerprint(dir).sha256 !== identity.data) throw new Error('Reference and installed ARENA2 fingerprints differ');
  Object.assign(report, withClassFiles(arena2));
  const comparisons = compareDos(report.observations, doc, identity, captures);
  report.dos = { status: 'compared', identity, version: doc.version, emulator: doc.emulator, comparisons };
  if (comparisons.some(c => c.match === null)) report.errors.push('Inconclusive DOS sample. More independent trials needed.');
  if (comparisons.some(c => c.match === false)) report.errors.push('DOS observations differ');
}

async function checkDfu() {
  report.dfu = await offlineCheck(opt.installed ? dir : undefined);
  if (report.dfu.failed.length) {
    const command = 'npm run parity:dfu' + (opt.installed ? '' : ' -- --portable');
    report.errors.push('DFU differences in ' + report.dfu.failed.join(', ') + '. Run ' + command + ' for examples.');
  }
  console.log(dfuSummary(report.dfu));
}

for (const step of [checkDfu, opt.reference && compare, opt.installed && installed]) {
  if (step) try { await step(); } catch (error) { report.errors.push(error.message); }
}

const probes = report.observations;
const total = probes.reduce((n, p) => n + Object.keys(p.actual).length, 0);
const compared = report.dos.comparisons;
const lines = ['# Daggerfall World evidence register', '',
  'Run ' + report.started + ' (' + mode + ')', '',
  probes.length + ' local scenarios, ' + total + ' readings, ' + report.changes.length + ' portable baseline changes.',
  !compared.length ? 'DOS behavior unmeasured. No original-game observations were compared.' :
  compared.length + ' DOS readings compared, ' + compared.filter(c => c.match === false).length + ' differences, ' + compared.filter(c => c.match === null).length + ' inconclusive. ' +
  (total - compared.length) + ' local readings without a DOS comparison.', '',
  'Local checks and citations do not establish original-game equivalence.', ''];
if (report.data?.buildMarker) lines.push('VERSTR.DAT identifies data build ' + report.data.buildMarker + '. This does not establish an executable version.', '');
if (report.dfu) {
  lines.push('## Independent reference checks', '', dfuSummary(report.dfu), '',
    'These hashes come from standalone Daggerfall Unity methods and tables. Each map row covers 1,000 lookups.', '',
    '| Group | Scored rows | Result |', '| --- | ---: | --- |',
    ...report.dfu.groups.map(g => '| ' + g.name + ' | ' + g.scored + ' | ' + (g.match ? 'matched' : 'different') + ' |'), '');
  if (report.dfu.unresolved.length) {
    const rows = report.dfu.unresolved;
    const matched = rows.filter(r => r.normalizedMatch).length;
    lines.push(`The raw reference raised division by zero for ${rows.length} spell 79 inputs. The project fallback matched ${matched} of ${rows.length} costs after the separate DFU divisor conversion. See report.json for both results.`, '');
  }
}
if (report.classes) lines.push(report.classes.checked + ' standard classes checked against installed hit points and spell multipliers. ' +
  report.classes.differences.length + ' values differ from built-in fallbacks. Character probes use the installed records.', '');
if (report.world) lines.push(report.world.reconcile.records + ' map records, ' +
  report.world.geometry.routeScenes.n + ' sampled scenes built. ' + report.quests.files + ' quest files, ' +
  report.quests.withIgnored + ' with ignored instructions. See [quest evidence](quests.json).', '',
  report.quests.unreadable + ' unreadable, ' + report.quests.withApproximation + ' with approximations or corrections. ' +
  (report.questResults?.offers ?? 0) + ' accepted quests passed the offer and restart suite. ' +
  (report.questResults?.objectives ?? 0) + ' passed their objective checks. ' + report.quests.acceptedUnverified +
  ' lack a separate quest-specific citation. Of ' + report.quests.acceptedRouted + ' staged objective routes, ' +
  report.quests.acceptedRouteSuccess + ' expect success. See foundation.log for executed results.', '',
  ...Object.entries(report.world.failures.byClass).map(([key, value]) => key + ' issues in the world audit — ' + value.issues), '');
if (report.tests) lines.push(report.tests.pass + ' foundation tests passed, ' + report.tests.skipped + ' skipped.', '');
if (report.errors.length) lines.push('## Failed checks', '', ...report.errors.map(e => '- ' + e), '');
lines.push('## Scope and next checks', '', '| Area | Current evidence | Local test | Next check |',
  '| --- | --- | --- | --- |', ...register.map(r =>
    '| ' + r.domain + ' | ' + r.status + ' | [' + r.scope + '](../../../' + r.suite + ') | ' + r.next + ' |'));
lines.push('', '## Observations', '', '| Scenario | Local readings | DOS comparisons | Different or inconclusive |',
  '| --- | ---: | ---: | ---: |');
for (const p of probes) {
  const rows = compared.filter(row => row.id === p.id);
  lines.push('| ' + p.id + ' | ' + Object.keys(p.actual).length + ' | ' + rows.length + ' | ' + rows.filter(row => !row.match).length + ' |');
}
writeFileSync(join(out, 'report.json'), json(report));
writeFileSync(join(out, 'report.md'), lines.join('\n') + '\n');
console.log(lines.slice(4, 7).join('\n'));
console.log('Report', join(out, 'report.md'));
for (const error of report.errors) console.error(error);
if (report.errors.length) process.exitCode = 1;
