// One encoder per synchronous snapshot pass. The runtime has already filtered
// private fields, selected each viewer's deltas and serialized the sheet to
// detect changes. Only identical projected objects can reuse encoded bytes.
export function snapshotEncoder() {
  const records = new WeakMap();
  function record(value) {
    let json = records.get(value);
    if (json === undefined) {
      json = JSON.stringify(value);
      records.set(value, json);
    }
    return json;
  }
  const list = values => '[' + values.map(record).join(',') + ']';
  function delta(value) {
    const fields = [];
    for (const [k, rows] of Object.entries(value)) {
      fields.push(JSON.stringify(k) + ':' + (k === 'remove' ? JSON.stringify(rows) : list(rows)));
    }
    return '{' + fields.join(',') + '}';
  }
  return (msg, characterJson) => {
    const fields = [];
    for (const [key, value] of Object.entries(msg)) {
      let json;
      switch (key) {
        case 'character': json = characterJson; break;
        case 'entities': case 'peers': json = list(value); break;
        case 'entityDelta': case 'peerDelta': json = delta(value); break;
        default: json = JSON.stringify(value);
      }
      if (json !== undefined) fields.push(JSON.stringify(key) + ':' + json);
    }
    return '{' + fields.join(',') + '}';
  };
}

// Saves may clear dirty flags before delivery. Walk all data on every pass,
// copying only changed branches. No node retains mutable input or its predecessor.
const useNativeJSON = Symbol('use native JSON');

function updateTree(value, old, depth) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function' || typeof value === 'bigint') throw useNativeJSON;
    return value;
  }
  // Delegate custom serialization, unusual prototypes and excessively deep or
  // cyclic data to the native serializer, with the original root and key context.
  if (depth > 32 || 'toJSON' in value) throw useNativeJSON;
  if (Array.isArray(value)) {
    const prior = old?.keys === null ? old.values : null;
    const length = value.length;
    let values = prior?.length === length ? prior : new Array(length);
    for (let i = 0; i < length; i++) {
      const current = value[i], before = prior?.[i];
      const next = current === before ? before : updateTree(current, before, depth + 1);
      if (next !== before || values !== prior) {
        if (values === prior) values = prior.slice();
        values[i] = next;
      }
    }
    return values === prior ? old : { keys: null, values, json: undefined, cacheChildren: prior !== null };
  }

  // With these two prototypes and no enumerable Object.prototype properties
  // (checked once per sheet), for-in visits exactly Object.keys in JSON order.
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw useNativeJSON;
  const prior = old?.keys ? old.values : null;
  if (!prior) {
    const keys = Object.keys(value);
    const values = new Array(keys.length);
    for (let i = 0; i < keys.length; i++) values[i] = updateTree(value[keys[i]], undefined, depth + 1);
    return { keys, values, json: undefined, cacheChildren: false };
  }
  let keys = old.keys;
  let values = prior;
  let i = 0;
  for (const key in value) {
    const current = value[key], before = values[i];
    if (current !== before || key !== keys[i]) {
      const next = updateTree(current, before, depth + 1);
      if (next !== before || key !== keys[i]) {
        if (values === prior) {
          values = prior.slice();
          keys = keys.slice();
        }
        keys[i] = key;
        values[i] = next;
      }
    }
    i++;
  }
  if (i !== keys.length) {
    keys = keys.slice(0, i);
    values = values.slice(0, i);
  }
  return values === prior ? old : { keys, values, json: undefined, cacheChildren: true };
}

function fragment(node, depth, cache = true) {
  if (node === null || typeof node !== 'object') return JSON.stringify(node);
  if (node.json !== undefined) return node.json;
  const { keys, values } = node;
  const parts = [];
  for (let i = 0; i < values.length; i++) {
    const json = fragment(values[i], depth + 1, node.cacheChildren);
    if (!keys) parts.push(json ?? 'null');
    else if (json !== undefined) parts.push(JSON.stringify(keys[i]) + ':' + json);
  }
  const json = keys ? '{' + parts.join(',') + '}' : '[' + parts.join(',') + ']';
  // Cache child fragments only once their parent changes. Keep at most
  // three levels below the root, enough for inventory items and quest rows.
  if (cache && depth <= 3) node.json = json;
  return json;
}

export function sheetEncoder() {
  const sheets = new WeakMap();
  return (player, sheet) => {
    const old = sheets.get(player);
    let tree;
    try {
      if (Object.keys(Object.prototype).length) throw useNativeJSON;
      tree = updateTree(sheet, old?.tree, 0);
    } catch (error) {
      if (error !== useNativeJSON) throw error;
      sheets.delete(player);
      return { json: JSON.stringify(sheet) ?? 'null', tree: null };
    }
    if (old && tree === old.tree) return old;
    const entry = { json: fragment(tree, 0) ?? 'null', tree };
    sheets.set(player, entry);
    return entry;
  };
}
