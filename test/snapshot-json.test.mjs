import test from 'node:test';
import assert from 'node:assert/strict';
import { sheetEncoder } from '../server/scale/snapshot-json.js';

test('private sheet identity follows player and ordered data, including direct edits', () => {
  const encode = sheetEncoder();
  const player = {}, other = {};
  const data = {
    inventory: Array.from({ length: 200 }, (_, id) => ({ id, stats: { quality: 4 } })),
    quests: { done: Array.from({ length: 500 }, (_, id) => ({ id, note: 'done' })) },
  };
  let prior = encode(player, data);
  const original = JSON.stringify(data);
  assert.equal(prior.json, original);
  assert.equal(encode(player, structuredClone(data)), prior);
  const distinct = encode(other, structuredClone(data));
  assert.notEqual(distinct, prior);

  function checkChange(edit) {
    const before = prior.json;
    edit();
    const next = encode(player, data);
    assert.notEqual(next, prior);
    assert.equal(next.json, JSON.stringify(data));
    assert.equal(prior.json, before);
    assert.equal(encode(player, data), next);
    prior = next;
  }
  checkChange(() => data.inventory.at(-1).stats.quality++);
  checkChange(() => { data.quests.done.at(-1).note = 'private'; });
  checkChange(() => data.inventory.reverse());
  checkChange(() => data.inventory.splice(7, 3));
  checkChange(() => { data.inventory.length = 205; });
  checkChange(() => { data.quests.done[0] = { note: 'done', id: 0 }; });
  checkChange(() => { data.quests.done[0].hidden = undefined; });
  checkChange(() => { delete data.quests.done[0].hidden; });
  checkChange(() => { data.quests.done = {}; });
  checkChange(() => { data.quests.done = []; });
  checkChange(() => { delete data.quests; });
  assert.equal(distinct.json, original);
});

test('native JSON bytes for escaped keys, sparse arrays, omitted fields and primitive roots', () => {
  const encode = sheetEncoder(), player = {};
  const dict = Object.assign(Object.create(null), { ['__proto__']: 3, ['"\n\\']: '\ud800', 5: 1, 2: 3 });
  Object.defineProperty(dict, 'nonenumerable', { value: 17 });
  const sparse = [, undefined, -0, NaN, Infinity, -Infinity, Symbol(), dict];
  sparse.extra = true;
  for (const data of [{ dict, sparse, missing: undefined, ignored: Symbol() }, sparse,
    42, true, null, undefined, 'text', {}, [], [undefined], { missing: undefined }]) {
    assert.equal(encode(player, data).json, JSON.stringify(data) ?? 'null');
  }
});

test('custom serialization gets the original key and bypasses cached plain data', () => {
  const encode = sheetEncoder(), player = {};
  let count = 0;
  const data = { item: { id: 1 } };
  const initial = encode(player, data);
  data.item.toJSON = key => key + ++count;
  assert.equal(encode(player, data).json, '{"item":"item1"}');
  assert.equal(encode(player, data).json, '{"item":"item2"}');
  delete data.item.toJSON;
  assert.notEqual(encode(player, data), initial);
  for (const item of [new Date(0), Object(5), Object(false), Object.create({ inherited: 2 }),
    { toJSON: () => undefined }, Object.assign(() => {}, { toJSON: key => key })]) {
    assert.equal(encode(player, { item }).json, JSON.stringify({ item }));
  }
});

test('deep data, failed serialization and recovery cannot reuse stale bytes', () => {
  const encode = sheetEncoder(), player = {};
  const data = { items: [] };
  assert.equal(encode(player, data).json, '{"items":[]}');
  data.items.push(data);
  assert.throws(() => encode(player, data), TypeError);
  data.items[0] = 1n;
  assert.throws(() => encode(player, data), TypeError);
  data.items[0] = Array.from({ length: 60 }).reduce(value => ({ value }), 1);
  assert.equal(encode(player, data).json, JSON.stringify(data));
  data.items[0] = 4;
  assert.equal(encode(player, data).json, '{"items":[4]}');
});
