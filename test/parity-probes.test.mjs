// Contract tests for tools/parity/probes.mjs: the observation format the differential comparison
// relies on, and that the observations are reproducible. These tests deliberately do not assert
// what any rule *should* produce; the probes record what the existing code does.

import test from 'node:test';
import assert from 'node:assert/strict';
import { observe, DOMAINS } from '../tools/parity/probes.mjs';

const ALLOWED = new Set(['movement', 'character', 'time', 'economy', 'magic', 'combat', 'persistence', 'travel']);
const ID = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

test('observe() returns at least eight well-formed observations', async () => {
  const obs = await observe();
  assert.ok(Array.isArray(obs));
  assert.ok(obs.length >= 8, `only ${obs.length} observations`);
  for (const o of obs) {
    assert.deepEqual(Object.keys(o).sort(), ['action', 'actual', 'domain', 'id', 'setup'], `keys of ${o.id}`);
    assert.match(o.id, ID, `id ${o.id}`);
    assert.ok(ALLOWED.has(o.domain), `domain ${o.domain} of ${o.id}`);
    for (const k of ['setup', 'action']) {
      assert.equal(typeof o[k], 'string', `${o.id}.${k}`);
      assert.ok(o[k].trim().length >= 20, `${o.id}.${k} is too short to repeat by hand`);
    }
    assert.equal(Object.getPrototypeOf(o.actual), Object.prototype, `${o.id}.actual is a plain object`);
    const entries = Object.entries(o.actual);
    assert.ok(entries.length > 0, `${o.id}.actual is empty`);
    for (const [k, v] of entries) {
      const t = typeof v;
      assert.ok(t === 'number' || t === 'boolean' || t === 'string', `${o.id}.actual.${k} is ${t}`);
      if (t === 'number') assert.ok(Number.isFinite(v), `${o.id}.actual.${k} is not finite`);
      if (t === 'string') {
        assert.ok(v.length > 0, `${o.id}.actual.${k} is empty`);
        assert.ok(!/^[[{]/.test(v.trim()), `${o.id}.actual.${k} looks like nested JSON`);
      }
    }
  }
});

test('ids are unique and the probes span every declared domain', async () => {
  const obs = await observe();
  const ids = obs.map((o) => o.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate ids');
  assert.deepEqual([...new Set(obs.map((o) => o.domain))].sort(), [...ALLOWED].sort());
  assert.deepEqual([...DOMAINS].sort(), [...ALLOWED].sort());
});

test('observations are reproducible across runs (no hidden randomness or shared state)', async () => {
  const a = await observe();
  const b = await observe();
  assert.deepEqual(b, a);
  assert.equal(JSON.stringify(b), JSON.stringify(a), 'stable key order');
});
