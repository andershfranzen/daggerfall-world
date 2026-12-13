import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cases } from '../tools/parity/dfu/cases.mjs';
import { checkRows, identity, offlineCheck, referenceSummary } from '../tools/parity/dfu/check.mjs';

const id = identity(cases());
const reviewed = JSON.parse(readFileSync(new URL('../tools/parity/dfu/checksums.json', import.meta.url)));

test('portable formula and table results agree with the reviewed external digests offline', async () => {
  const result = await offlineCheck();
  assert.deepEqual(result.failed, []);
  assert.equal(result.groups.length, 13);
  assert.equal(result.groups.reduce((n, g) => n + g.scored, 0), 21787 + 24 + 7);
  assert.deepEqual(result.unresolved, []);
  assert.equal(Object.keys(reviewed.groups).length, 25);
  assert.equal(reviewed.unresolved, 8);
  assert.equal(reviewed.groups.casting.rows, 712);
  // Four records have a zero per-level divisor. Only spell 79 reaches it in the raw formula.
  assert.equal(reviewed.groups.normalized.rows, 32);
  assert.equal(reviewed.groups.travel.rows, cases(true).travel.length);
});

test('missing, extra, reordered, changed and truncated groups fail with distinct inputs', () => {
  const reference = { level: ['1', '2', '3'] };
  const expected = referenceSummary(reference, id);
  const inputs = { level: [[0], [1], [2]] };
  for (const local of [{}, { level: ['2', '1', '3'] }, { level: ['1', '2'] }, { level: ['0', '2', '3'] }]) {
    const result = checkRows(local, expected, id, reference, inputs);
    assert.deepEqual(result.failed, ['level']);
    const example = result.groups[0].examples[0];
    assert.deepEqual(example.input, inputs.level[example.index]);
  }
  assert.deepEqual(checkRows({ ...reference, extra: ['1'] }, expected, id).failed, ['extra']);
  assert.throws(() => referenceSummary({ level: [] }, id), /Empty/);
  assert.throws(() => referenceSummary({}, id), /Empty/);
});

test('reference revision, adapter, grid and data changes invalidate offline evidence', () => {
  const installed = { ...id, data: reviewed.data, travel: reviewed.travel };
  for (const key of Object.keys(installed)) {
    assert.throws(() => checkRows({}, reviewed, { ...installed, [key]: 'changed' }), new RegExp('Unrecognized DFU ' + key));
  }
  assert.notEqual(identity({ ...cases(), level: [[1]] }).inputs, id.inputs);
});

test('only the known eight spell 79 division errors may be unscored', () => {
  const installed = { ...id, data: 'fixture', travel: 'fixture' };
  const casting = Array(568).fill('1,0,123');
  const normalized = [];
  for (const mode of ['item', 0, 25, 50, 75, 100, 110, -1]) {
    casting.push('79,' + mode + ',DIV0');
    normalized.push('79,' + mode + ',10');
  }
  const expected = referenceSummary({ casting, normalized }, installed);
  const local = { casting: casting.map(row => row.replace('DIV0', '10')), normalized };
  const result = checkRows(local, expected, installed);
  assert.deepEqual(result.failed, []);
  assert.equal(result.unresolved.length, 8);
  assert.equal(result.groups[0].scored, 568);
  assert.throws(() => referenceSummary({ casting }, installed), /Missing normalized/);
  assert.throws(() => referenceSummary({ casting: casting.slice(0, -1) }, installed), /Unexpected/);
  assert.throws(() => referenceSummary({ casting: [...casting, '80,0,DIV0'] }, installed), /Unexpected/);
  local.casting[2] = '1,0,999';
  assert.deepEqual(checkRows(local, expected, installed).failed, ['casting']);
  for (const row of ['79,0,10', '79,item,NaN', '79,item,-1', '79,item,', '80,item,1']) {
    local.casting[568] = row;
    assert.throws(() => checkRows(local, expected, installed), /unscored row 568/);
  }
});

test('normalized spell 79 costs are scored separately and never replace the raw exception', () => {
  const installed = { ...id, data: 'fixture', travel: 'fixture' };
  const modes = ['item', 0, 25, 50, 75, 100, 110, -1];
  const casting = Array(568).fill('1,0,123');
  for (const mode of modes) casting.push('79,' + mode + ',DIV0');
  const normalized = modes.map(mode => '79,' + mode + ',10');
  const reference = { casting, normalized };
  const expected = referenceSummary(reference, installed);
  assert.equal(expected.unresolved, 8);
  const local = { casting: casting.map(row => row.replace('DIV0', '10')), normalized };
  const result = checkRows(local, expected, installed, reference);
  assert.deepEqual(result.failed, []);
  assert.equal(result.groups.find(g => g.name === 'casting').scored, 568);
  assert.equal(result.groups.find(g => g.name === 'normalized').scored, 8);
  assert.deepEqual(result.unresolved.map(u => [u.reason, u.normalized, u.normalizedMatch]),
    modes.map(() => ['DFU DivideByZeroException', 10, true]));
  const changed = [...local.casting];
  changed[568] = '79,item,11';
  const fallback = checkRows({ ...local, casting: changed }, expected, installed, reference);
  assert.deepEqual(fallback.failed, ['casting-fallback']);
  assert.deepEqual(fallback.unresolved.filter(u => !u.normalizedMatch).map(u => u.mode), ['item']);
  // A wrong normalized value fails its own group and leaves the raw rows unscored.
  const wrong = checkRows({ ...local, normalized: normalized.map(row => row.replace(',10', ',11')) }, expected, installed, reference);
  assert.deepEqual(wrong.failed, ['normalized']);
  assert.equal(wrong.unresolved.length, 8);
  assert.ok(wrong.unresolved.every(u => u.normalizedMatch === false));
  assert.throws(() => referenceSummary({ casting, normalized: normalized.slice(1) }, installed), /Missing normalized/);
  assert.throws(() => referenceSummary({ casting, normalized: [...normalized, '80,0,DIV0'] }, installed), /after DFU normalization/);
});

test('a map difference identifies the first wrong pixel on the affected row', () => {
  const installed = { ...id, data: 'fixture', travel: 'fixture' };
  const reference = { climate: [Buffer.from([1, 2, 3]).toString('base64')] };
  const local = { climate: [Buffer.from([1, 2, 4]).toString('base64')] };
  const result = checkRows(local, referenceSummary(reference, installed), installed, reference);
  assert.deepEqual(result.groups[0].examples, [{ x: 2, y: 0, actual: 4, reference: 3 }]);
});
