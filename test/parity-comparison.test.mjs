import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resistanceRate, compareRate } from '../tools/parity/distribution.mjs';
import { CLASSES } from '../client/gameplay/character/rules.js';
import { encodeClassCfg } from '../client/gameplay/character/cfg.js';
import { checkCareers } from '../tools/parity/careers.mjs';
import { observe } from '../tools/parity/probes.mjs';
import { questResults } from '../tools/parity/quest-results.mjs';
import { register, suites } from '../tools/parity/register.mjs';
import { compareDos, fingerprint, localSnapshot, referenceFiles, regressionChanges, sha256, worksheet } from '../tools/parity/comparison.mjs';

const probes = [{ id: 'fixture.a', domain: 'fixture', setup: 'Controlled fixture', action: 'Read value', actual: { n: 12, flag: false } }];
const identity = { executable: sha256('fake executable'), data: sha256('fixture data') };
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dfw-comparison-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sheet = worksheet(probes, identity);
  sheet.emulator = 'synthetic unit test';
  const row = sheet.observations[0];
  const evidence = 'synthetic fixture only';
  writeFileSync(join(dir, 'test.txt'), evidence);
  Object.assign(row, { values: { n: 12 }, evidence: 'test.txt', sha256: sha256(evidence), capturedAt: '2026-01-02T10:00:00Z' });
  return { dir, sheet, row, compare: () => compareDos(probes, sheet, identity, dir) };
}

test('local baseline locks definitions and results, without granting DOS status', async () => {
  const observed = [...await observe(), resistanceRate()];
  const baseline = JSON.parse(readFileSync(new URL('../tools/parity/local-baseline.json', import.meta.url)));
  assert.deepEqual(regressionChanges(observed, baseline), []);
  const domains = new Set(register.map(r => r.domain));
  for (const p of observed) assert.ok(domains.has(p.domain));
  assert.equal(domains.size, register.length);
  for (const file of suites) assert.ok(readFileSync(new URL('../' + file, import.meta.url)).length > 0);
  const local = localSnapshot(probes);
  local['fixture.a'].values = { n: 11 };
  assert.deepEqual(regressionChanges(probes, local).map(c => c.field), ['n', 'flag']);
  assert.ok(regressionChanges([], local).length);
  assert.throws(() => compareDos(probes, local, identity, '.'), /DOS observation/);
});

test('blank worksheets contain no answers, partial comparisons count only measured fields', t => {
  const { row, compare } = fixture(t);
  const blank = worksheet(probes, identity);
  assert.deepEqual(blank.observations[0].values, {});
  assert.equal(Object.hasOwn(blank.observations[0], 'actual'), false);
  assert.equal(compare().length, 1);
  assert.equal(compare()[0].match, true);
  row.values.flag = true;
  assert.equal(compare()[1].match, false);
  row.values = {};
  assert.throws(compare, /No original-game/);
});

test('rejects stale scenarios, mismatched source, ambiguous evidence and invalid values', t => {
  const { row, sheet, compare } = fixture(t);
  for (const [obj, key, bad] of [[row, 'id', 'unknown'], [row, 'action', 'changed'], [row, 'scenario', 'stale'],
    [row, 'values', { missing: 1 }], [row, 'values', { n: '12' }], [row, 'values', { n: Infinity }],
    [row, 'capturedAt', ''], [row, 'sha256', 'fake'], [row, 'evidence', '../test.txt'],
    [sheet, 'source', 'dfw'], [sheet, 'version', 'other'], [sheet, 'executable', sha256('different')],
    [sheet, 'data', ''], [sheet, 'emulator', '']]) {
    const good = obj[key];
    obj[key] = bad;
    assert.throws(compare, Error, key);
    obj[key] = good;
  }
  sheet.observations.push(row);
  assert.throws(compare, /duplicate/);
});

test('reference identity handles case differences and notices data drift independently of saves', t => {
  const { dir } = fixture(t);
  const folder = join(dir, 'Arena2');
  mkdirSync(folder);
  for (const file of ['maps.bsa', 'BLOCKS.BSA', 'ARCH3D.BSA', 'SPELLS.STD', 'TEXT.RSC']) writeFileSync(join(folder, file), 'mock');
  assert.throws(() => referenceFiles(dir), /FALL.EXE/);
  writeFileSync(join(dir, 'fall.exe'), 'MZ' + 'x'.repeat(100));
  const original = referenceFiles(dir).identity;
  writeFileSync(join(folder, 'slot.sav'), 'new save');
  assert.deepEqual(referenceFiles(dir).identity, original);
  writeFileSync(join(folder, 'maps.bsa'), 'data changed');
  assert.notEqual(fingerprint(folder).sha256, original.data);
});

test('independent rate evidence distinguishes equivalence, mismatch and inadequate sample size', t => {
  const { dir } = fixture(t);
  const rate = resistanceRate();
  const sheet = worksheet([rate], identity);
  sheet.emulator = 'synthetic fixture';
  const row = sheet.observations[0];
  Object.assign(row, { evidence: 'test.txt', sha256: sha256('synthetic fixture only'), capturedAt: '2026-01-02T10:00:00Z' });
  const result = (successes, trials) => {
    row.values = { fullResistance: { successes, trials } };
    return compareDos([rate], sheet, identity, dir)[0].match;
  };
  assert.equal(result(Math.round(rate.actual.fullResistance * 10000), 10000), true);
  assert.equal(result(9000, 10000), false);
  assert.equal(result(3, 10), null);
  for (const sample of [null, 0.3, {}, { successes: 2, trials: 1 }, { successes: 0, trials: 0 }]) {
    assert.throws(() => compareRate(0.3, sample), /trials/);
  }
});

test('installed observations use published class records and reject silent fallbacks', t => {
  const { dir } = fixture(t);
  for (const [i, career] of CLASSES.entries()) {
    const bytes = encodeClassCfg({ ...career, hitPointsPerLevel: 37 });
    writeFileSync(join(dir, 'CLASS' + String(i).padStart(2, '0') + '.CFG'), bytes);
  }
  const { careers, summary } = checkCareers(dir);
  assert.equal(summary.checked, CLASSES.length);
  assert.equal(summary.differences.length, CLASSES.length);
  const fields = Object.assign({}, ...observe(careers).map(p => p.actual));
  for (const name of ['knight', 'mage', 'warrior']) assert.equal(fields[name + 'HitPointsPerLevel'], 37);
  writeFileSync(join(dir, 'CLASS00.CFG'), 'invalid');
  assert.throws(() => checkCareers(dir), /fell back/);
  rmSync(join(dir, 'CLASS00.CFG'));
  assert.throws(() => checkCareers(dir), /Expected exactly one/);
});

test('installed quest coverage requires separate passing cases and deduplicates alternate routes', () => {
  const rows = ['A0C00Y10', 'A0C00Y11', 'P0B10L07'].map(id => ({ id, accepted: true }));
  const tap = [
    'ok 1 - A0C00Y10: ordinary route through production actions',
    'ok 2 - A0C00Y10: fight route to success, paid once',
    'ok 3 - A0C00Y10 scripted route and restart',
    'ok 4 - A0C00Y11: ordinary route through production actions',
    'not ok 5 - A0C00Y11 scripted route and restart',
    'ok 6 - A0C00Y11 scripted route and restart # SKIP',
    'ok 7 - P0B10L07 clan objective and restart',
  ].join('\n');
  assert.deepEqual(questResults(rows, tap), {
    offers: 2, objectives: 2, missingOffers: ['P0B10L07'], missingObjectives: ['A0C00Y11'],
  });
});
