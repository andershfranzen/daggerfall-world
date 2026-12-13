// Reviewed hashes come from the compiled reference process, never from JS
// gameplay output. The portable check reads neither ARENA2 nor upstream code.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cases, requests } from './cases.mjs';
import { sources } from './compile.mjs';
import { localRows } from './local.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const digest = value => hash(JSON.stringify(value));
const installed = new Set(['exteriors', 'dungeons', 'archives', 'locations', 'travel', 'careers', 'items', 'spells', 'casting', 'normalized', 'climate', 'politics']);
const files = ['MAPS.BSA', 'BLOCKS.BSA', 'ARCH3D.BSA', 'CLIMATE.PAK', 'POLITIC.PAK', 'MAGIC.DEF', 'SPELLS.STD',
  ...Array.from({ length: 18 }, (_, i) => 'CLASS' + String(i).padStart(2, '0') + '.CFG')];

export function identity(inputs, dir) {
  const { travel, ...portable } = inputs;
  const adapter = ['Bridge.cs', 'compile.mjs', 'reference.mjs'].map(file =>
    readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n'));
  return {
    format: 1, revision: sources.revision, source: digest([sources, ...adapter]), inputs: hash(requests(portable)),
    ...(dir ? {
      travel: hash(requests({ travel })),
      data: digest(files.map(name => [name, hash(readFileSync(join(dir, name)))])),
    } : {}),
  };
}

// The upstream cost formula throws for all eight modes of hidden spell 79.
// Keep its exact position and mode in the hash. Only the raw cost is unscored.
// The separate normalized group scores the same inputs after the pinned
// settings conversion raises each per-level divisor to one. It never stands in
// for the raw result, and no DOS executable has confirmed either value.
const exceptions = ['item', 0, 25, 50, 75, 100, 110, -1].map((mode, i) =>
  ({ index: 568 + i, key: '79,' + mode + ',' }));

export function referenceSummary(reference, id) {
  if (!Object.keys(reference).length) throw new Error('Empty DFU reference');
  const groups = {};
  for (const [name, rows] of Object.entries(reference)) {
    if (!rows.length) throw new Error('Empty DFU group ' + name);
    groups[name] = { rows: rows.length, sha256: digest(rows) };
  }
  const errors = (reference.casting ?? []).flatMap((row, i) => row.endsWith(',DIV0') ? [i] : []);
  if (errors.length && (errors.length !== exceptions.length ||
      exceptions.some(({ index, key }) => reference.casting[index] !== key + 'DIV0'))) {
    throw new Error('Unexpected DFU division by zero at casting rows ' + errors.join(', '));
  }
  const normalized = reference.normalized ?? [];
  if (normalized.some(row => row.endsWith(',DIV0'))) throw new Error('Division by zero after DFU normalization');
  const missing = exceptions.filter(({ key }) => errors.length && !normalized.some(row => row.startsWith(key)));
  if (missing.length) throw new Error('Missing normalized DFU result for ' + missing.map(e => e.key).join(' '));
  return { ...id, groups, unresolved: errors.length };
}

function checkIdentity(expected, id) {
  for (const key of ['format', 'revision', 'source', 'inputs', ...(id.data ? ['travel', 'data'] : [])]) {
    if (!id[key] || expected[key] !== id[key]) {
      const command = 'npm run parity:dfu' + (id.data ? '' : ' -- --portable');
      throw new Error('Unrecognized DFU ' + key + '. Run ' + command + ' to compare directly.');
    }
  }
}

export function checkRows(local, expected, id, reference, inputs) {
  checkIdentity(expected, id);
  const unresolved = [];
  if (id.data && expected.unresolved) {
    if (expected.unresolved !== exceptions.length) throw new Error('Unknown reference exception count');
    const casting = [...(local.casting ?? [])];
    for (const { index, key } of exceptions) {
      const row = casting[index];
      const cost = Number(row?.slice(key.length));
      if (!row?.startsWith(key) || !Number.isSafeInteger(cost) || cost < 0 || row !== key + cost) {
        throw new Error('Invalid local casting result at unscored row ' + index);
      }
      const raised = local.normalized?.find(other => other.startsWith(key));
      unresolved.push({ index, spell: 79, mode: key.split(',')[1], local: cost, reason: 'DFU DivideByZeroException',
        normalized: raised === undefined ? null : Number(raised.slice(key.length)) });
      casting[index] = key + 'DIV0';
    }
    local = { ...local, casting };
  }
  const groups = [];
  const names = Object.keys(expected.groups).filter(name => id.data || !installed.has(name));
  for (const name of new Set([...names, ...Object.keys(local)])) {
    const target = expected.groups[name];
    const rows = local[name] ?? [];
    const match = rows.length > 0 && rows.length === target?.rows && digest(rows) === target.sha256;
    const unscored = name === 'casting' ? unresolved.length : 0;
    const result = { name, rows: rows.length, expected: target?.rows, scored: rows.length - unscored, match };
    if (!match && reference) {
      const other = reference[name] ?? [];
      result.examples = [];
      for (let i = 0; i < Math.max(rows.length, other.length); i++) {
        if (rows[i] === other[i]) continue;
        if (name === 'climate' || name === 'politics') {
          const a = Buffer.from(rows[i] ?? '', 'base64'), b = Buffer.from(other[i] ?? '', 'base64');
          let x = 0;
          while (x < Math.max(a.length, b.length) && a[x] === b[x]) x++;
          result.examples.push({ x, y: i, actual: a[x], reference: b[x] });
        } else {
          result.examples.push({ index: i, input: inputs?.[name]?.[i], actual: rows[i], reference: other[i] });
        }
        if (result.examples.length >= 5) break;
      }
    }
    groups.push(result);
  }
  const failed = groups.filter(g => !g.match).map(g => g.name);
  const normalizedMatch = groups.find(g => g.name === 'normalized')?.match ?? null;
  // Also compare the actual production fallback to the independently normalized cost.
  // Merely returning any finite integer for a masked DIV0 row must not pass.
  for (const row of unresolved) row.normalizedMatch = normalizedMatch && row.local === row.normalized;
  if (normalizedMatch && unresolved.some(row => !row.normalizedMatch)) failed.push('casting-fallback');
  return { identity: id, groups, unresolved, failed };
}

export async function offlineCheck(dir) {
  const inputs = cases(!!dir);
  const expected = JSON.parse(readFileSync(new URL('checksums.json', import.meta.url)));
  const id = identity(inputs, dir);
  checkIdentity(expected, id);
  return checkRows(await localRows(inputs, dir), expected, id);
}

export function summary(result) {
  const matched = result.groups.filter(g => g.match);
  return 'Daggerfall Unity ' + result.identity.revision.slice(0, 8) + ' — ' +
    matched.length + '/' + result.groups.length + ' groups matched on scored rows.' +
    (result.unresolved.length ? ' ' + result.unresolved.length + ' raw casting costs unscored' +
      (result.unresolved.every(r => r.normalizedMatch) ? '. All fallback costs matched the normalized reference.' : '.') : '') +
    (result.failed.length ? ' Differences in ' + result.failed.join(', ') + '.' : '');
}
