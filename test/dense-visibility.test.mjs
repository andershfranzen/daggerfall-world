import test from 'node:test';
import assert from 'node:assert/strict';
import { visibilityFrame } from '../server/scale/visibility.js';
import { createPeerView } from '../server/rpg/peers.js';

const sceneOf = p => p.scene;
const ids = peers => peers.map(p => p.id);

// Independent reference: scan the whole scene and sort all eligible neighbors.
function exhaustive(players, p, services, config) {
  const priority = new Set(services.partyOf?.(p)?.memberIds);
  priority.add(services.tradePartnerOf?.(p));
  const contacts = [], others = [];
  for (const q of players.values()) {
    if (q.scene !== p.scene || q.arriving || q.id === p.id) continue;
    if (priority.has(q.id)) contacts.push(q);
    else {
      const d = (p.x - q.x) ** 2 + (p.z - q.z) ** 2;
      if (d <= config.aoiRadius ** 2) others.push({ q, d });
    }
  }
  others.sort((a, b) => a.d - b.d || a.q.id - b.q.id);
  const remaining = Math.max(0, (config.maxVisiblePeers || Infinity) - contacts.length);
  return ids(contacts.concat(others.slice(0, remaining).map(o => o.q))).sort((a, b) => a - b);
}

test('moving square matches exhaustive nearest IDs after each frame rebuild', () => {
  const crowd = Array.from({ length: 1000 }, (_, i) => ({
    id: 100000 + ((i * 331) % 1000), scene: 'square', arriving: i % 23 === 0,
  }));
  const services = {
    partyOf: p => ({ memberIds: [p.id, p.id + 19, p.id - 200, p.id + 19] }),
    tradePartnerOf: p => p.id - 7,
  };
  for (let t = 0; t < 3; t++) {
    for (const [i, p] of crowd.entries()) {
      const angle = 2 * Math.PI * i / crowd.length + t * 0.02;
      const radius = 4 + ((i * 7) % 24) + t * Math.sin(i);
      p.x = Math.cos(angle) * radius;
      p.z = Math.sin(angle) * radius;
    }
    const config = { aoiThreshold: 64, aoiRadius: [128, 3, 10][t], maxVisiblePeers: [64, 1, 33][t] };
    const frame = visibilityFrame(crowd, sceneOf, services, config);
    for (let i = 0; i < crowd.length; i += t === 0 ? 1 : 7) {
      const p = crowd[i];
      const result = frame.view(p);
      assert.strictEqual(frame.view(p), result);
      assert.deepEqual(ids(result.nearby), exhaustive(crowd, p, services, config));
    }
  }
});

test('spawn ties, radius edges and priority overflow preserve exact membership and ID order', () => {
  const crowd = Array.from({ length: 256 }, (_, i) => ({
    id: 256 - i, x: i < 128 ? 0 : (i % 2 ? -3 : 3), z: i < 128 ? 0 : 4, scene: 'spawn',
  }));
  const services = { partyOf: () => ({ memberIds: [7, 9, 97] }), tradePartnerOf: () => 10 };
  for (const [aoiRadius, maxVisiblePeers] of [[0, 64], [5, 151], [0, 2], [5, 0]]) {
    const config = { aoiThreshold: 1, aoiRadius, maxVisiblePeers };
    const frame = visibilityFrame(crowd, sceneOf, services, config);
    for (const p of crowd) assert.deepEqual(ids(frame.view(p).nearby), exhaustive(crowd, p, services, config));
  }
});

test('arrivals and private contacts stay out of both local and projected visibility', () => {
  const crowd = Array.from({ length: 128 }, (_, i) => ({ id: i + 1, x: i, z: 0, scene: 'town:a' }));
  const [viewer, arriving, scoped, crossing, loading] = crowd;
  arriving.arriving = loading.arriving = true;
  scoped.scene = 'private';
  crossing.scene = loading.scene = 'town:b';
  const players = new Map(crowd.map(p => [p.id, p]));
  const peerView = createPeerView({
    players, locationOf: p => p === scoped ? 'town:b' : p.scene, scoped: p => p === scoped,
    overland: () => ({ globalOf: (_, e, s) => ({ e, s }), localOf: (_, x, z) => ({ x, z }) }),
  });
  const services = { peerView, partyOf: () => ({ memberIds: [2, 3, 4, 5, 110] }), tradePartnerOf: () => 120 };
  const config = { aoiRadius: 10, maxVisiblePeers: 4 };
  const frame = visibilityFrame(players, sceneOf, services, config);
  const result = frame.view(viewer);
  assert.deepEqual(ids(result.nearby), [6, 7, 110, 120]);
  assert.deepEqual(result.across.map(q => q.player.id), [4]);
  assert.deepEqual(frame.view(scoped).across, []);
  arriving.arriving = false;
  crossing.scene = 'town:a';
  peerView.invalidate();
  const next = visibilityFrame(players, sceneOf, services, config).view(viewer);
  assert.deepEqual(ids(next.nearby), [2, 4, 110, 120]);
  assert.deepEqual(next.across, []);
});
