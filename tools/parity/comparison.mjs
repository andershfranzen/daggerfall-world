// External observations are recorded separately from the local regression snapshot.
// A definition digest binds each measurement to the procedure and observable names.
import { rateId, compareRate } from './distribution.mjs';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const text = x => typeof x === 'string' && x.trim().length > 0;
const check = (condition, message) => { if (!condition) throw new Error(message); };
export const target = '1.07.213';

export function scenarioKey({ id, domain, setup, action, actual }) {
  return sha256(JSON.stringify([id, domain, setup, action, Object.keys(actual).sort()]));
}

export function localSnapshot(probes) {
  return Object.fromEntries(probes.map(p => [p.id, { scenario: scenarioKey(p), values: p.actual }]));
}

export function regressionChanges(probes, baseline) {
  const changes = [];
  const current = localSnapshot(probes);
  for (const id of new Set([...Object.keys(current), ...Object.keys(baseline)])) {
    const before = baseline[id], after = current[id];
    if (!before || !after || before.scenario !== after.scenario) {
      changes.push({ id, field: 'scenario', before: before?.scenario, after: after?.scenario });
    }
    for (const field of new Set([...Object.keys(before?.values ?? {}), ...Object.keys(after?.values ?? {})])) {
      const a = before?.values[field], b = after?.values[field];
      if (a !== b) changes.push({ id, field, before: a, after: b });
    }
  }
  return changes;
}

// Hash the immutable top-level inputs used by the classic loaders. Exclude saves,
// configuration and mutable caches so a DOS save or a control change cannot repin the data.
export function fingerprint(dir) {
  const records = [];
  const seen = new Set();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = entry.name.toUpperCase();
    if (!/\.(BSA|QBN|QRC|STD|DEF|RSC|TXT|PAK|CLS|WLD)$/.test(name) &&
        !/^(CLASS\d+\.CFG|FLATS\.CFG|CLASSES\.DAT|BIO\.DAT|DAGGER\.SND)$/.test(name)) continue;
    check(entry.isFile() && !seen.has(name), 'Ambiguous or non-file input ' + name);
    seen.add(name);
    records.push([name, sha256(readFileSync(join(dir, entry.name)))]);
  }
  for (const key of ['MAPS.BSA', 'BLOCKS.BSA', 'ARCH3D.BSA', 'SPELLS.STD', 'TEXT.RSC']) {
    check(seen.has(key), 'Missing ARENA2 input ' + key);
  }
  records.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return { files: records.length, sha256: sha256(JSON.stringify(records)) };
}

export function referenceFiles(root) {
  check(existsSync(root), 'Missing DOS installation at ' + root + '. Set DFW_DOS_DIR to a folder containing FALL.EXE and ARENA2.');
  const entries = readdirSync(root);
  const find = name => {
    const names = entries.filter(n => n.toUpperCase() === name);
    check(names.length === 1, 'Expected one ' + name + ' under the DOS reference root');
    return join(root, names[0]);
  };
  const exe = readFileSync(find('FALL.EXE'));
  check(exe.length > 64 && exe[0] === 77 && exe[1] === 90, 'Invalid FALL.EXE header');
  const arena2 = find('ARENA2');
  return { arena2, identity: { executable: sha256(exe), data: fingerprint(arena2).sha256 } };
}

// An empty form never supplies local answers as reference values.
export function worksheet(probes, identity) {
  return {
    format: 1, source: 'dos', version: target, ...identity, emulator: '',
    observations: probes.map(p => ({
      id: p.id, scenario: scenarioKey(p), setup: p.setup, action: p.action,
      fields: Object.keys(p.actual), values: {}, capturedAt: '', evidence: '', sha256: '',
    })),
  };
}

export function compareDos(probes, document, identity, evidenceDir) {
  check(document?.format === 1 && document.source === 'dos' && document.version === target,
    'Expected a DOS observation sheet for ' + target);
  check(text(document.emulator), 'Record the emulator version and timing settings');
  for (const key of ['executable', 'data']) {
    check(/^[0-9a-f]{64}$/.test(identity[key]) && document[key] === identity[key], 'Reference mismatch for ' + key);
  }
  check(Array.isArray(document.observations), 'Missing observations');
  const byId = new Map(probes.map(p => [p.id, p]));
  const seen = new Set();
  const results = [];
  for (const row of document.observations) {
    const p = byId.get(row?.id);
    check(p && !seen.has(p.id), 'Unknown or duplicate observation ' + row?.id);
    seen.add(p.id);
    check(row.scenario === scenarioKey(p) && row.setup === p.setup && row.action === p.action, 'Stale procedure ' + p.id);
    check(isObject(row.values), 'Invalid values for ' + p.id);
    if (!Object.keys(row.values).length) continue;
    check(text(row.capturedAt) && Number.isFinite(Date.parse(row.capturedAt)), 'Missing capture date for ' + p.id);
    check(text(row.evidence) && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(row.evidence), 'Invalid evidence filename');
    const path = join(evidenceDir, row.evidence);
    const stat = lstatSync(path);
    check(stat.isFile() && stat.size > 0 && sha256(readFileSync(path)) === row.sha256, 'Missing or changed capture for ' + p.id);
    for (const [field, expected] of Object.entries(row.values)) {
      check(Object.hasOwn(p.actual, field), 'Unknown field ' + p.id + '.' + field);
      const actual = p.actual[field];
      if (p.id === rateId && field === 'fullResistance') {
        results.push({ id: p.id, field, actual, expected, ...compareRate(actual, expected), evidence: row.evidence });
        continue;
      }
      check(typeof actual === typeof expected && (typeof expected !== 'number' || Number.isFinite(expected)),
        'Invalid type for ' + p.id + '.' + field);
      results.push({ id: p.id, field, actual, expected, match: actual === expected, evidence: row.evidence });
    }
  }
  check(results.length > 0, 'No original-game observations recorded');
  return results;
}
