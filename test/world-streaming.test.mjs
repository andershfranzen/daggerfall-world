// Seamless world streaming tests: LRU warm-cache, velocity-weighted wilderness & gate prediction,
// doorway proximity ranking, concurrency throttling, teleport cancellation, and feature hooks.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  createStreamCache,
  estimateByteSize,
  predictWildernessNeighbors,
  predictNearbyDoors,
  resolveDoorTarget,
  createStreamingScheduler,
  registerStreamingSource,
  exposeStreamingStats,
  collectStreamingStats,
} from '../client/world/streaming.js';
import { install as installInteriors, townDoors } from '../client/gameplay/interiors.js';
import { install as installWilderness } from '../client/gameplay/wilderness.js';
import { getTownBlockCache, clearTownBlockCache } from '../client/world/town.js';
import { createGameplayApi } from '../client/gameplay/api.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n = 15) => { for (let i = 0; i < n; i++) await tick(); };

describe('createStreamCache (LRU + byte cap + pinning)', () => {
  test('evicts least-recently-used entries when exceeding maxEntries and refreshes recency on get()', () => {
    const evicted = [];
    const cache = createStreamCache({
      maxEntries: 3,
      maxBytes: 1024 * 1024,
      onEvict: (k, v) => evicted.push([k, v]),
    });
    cache.set('a', { id: 1 }, { bytes: 100 });
    cache.set('b', { id: 2 }, { bytes: 100 });
    cache.set('c', { id: 3 }, { bytes: 100 });
    // Access 'a' so 'b' becomes LRU; peek('b') must NOT refresh recency or stats.
    assert.deepEqual(cache.get('a'), { id: 1 });
    assert.deepEqual(cache.peek('b'), { id: 2 });
    assert.equal(cache.get('missing'), undefined);

    cache.set('d', { id: 4 }, { bytes: 100 });
    assert.equal(cache.has('b'), false, 'oldest unreferenced entry evicted');
    assert.deepEqual(cache.keys(), ['c', 'a', 'd']);
    assert.deepEqual(evicted, [['b', { id: 2 }]]);

    const s = cache.stats();
    assert.equal(s.hits, 1);
    assert.equal(s.misses, 1);
    assert.equal(s.evictions, 1);
    assert.equal(s.cachedEntries, 3);
    assert.equal(s.cachedBytes, 300);
    assert.equal(s.hitRate, 0.5);
  });

  test('enforces maxBytes cap and estimates scene mesh typed-array byte size', () => {
    const meshA = { positions: new Float32Array(256), uv: new Float32Array(128), atlas: { pixels: new Uint8Array(1024) } };
    const meshB = { positions: new Float32Array(256), uv: new Float32Array(128), atlas: { pixels: new Uint8Array(1024) } };
    const est = estimateByteSize(meshA);
    assert.ok(est >= 256 * 4 + 128 * 4 + 1024, 'includes typed arrays and atlas pixels');

    const evicted = [];
    const cache = createStreamCache({
      maxEntries: 10,
      maxBytes: est + 512,
      onEvict: (k) => evicted.push(k),
    });
    cache.set('cell:1', meshA);
    assert.equal(cache.size, 1);
    cache.set('cell:2', meshB);
    assert.deepEqual(evicted, ['cell:1'], 'byte cap evicted older mesh');
    assert.equal(cache.has('cell:1'), false);
    assert.equal(cache.has('cell:2'), true);
    assert.equal(cache.stats().cachedBytes, est);
  });

  test('pinned entries survive eviction until unpinned', () => {
    const cache = createStreamCache({ maxEntries: 2, maxBytes: 1024 });
    cache.set('pinned', 'P', { bytes: 100, pinned: true });
    cache.set('u1', '1', { bytes: 100 });
    cache.set('u2', '2', { bytes: 100 });
    assert.equal(cache.has('pinned'), true);
    assert.equal(cache.has('u1'), false, 'unpinned entry evicted instead of pinned');
    assert.equal(cache.has('u2'), true);

    cache.set('u3', '3', { bytes: 100 });
    assert.equal(cache.has('pinned'), true);
    assert.equal(cache.has('u2'), false);
    cache.unpin('pinned');
    cache.set('u4', '4', { bytes: 100 });
    assert.equal(cache.has('pinned'), false, 'evicted once unpinned');
  });
});

describe('predictWildernessNeighbors (velocity-weighted forward-cone & city gates)', () => {
  test('prioritizes forward-cone wilderness cells ahead of lateral neighbors when heading north', () => {
    // yaw = 0 faces north (0, -1), i.e. py - 1
    const ranked = predictWildernessNeighbors({
      px: 109, py: 159, x: 0, z: -200, vx: 0, vz: -6, yaw: 0,
    });
    assert.ok(ranked.length >= 3);
    assert.equal(ranked[0].key, 'wilderness:109,158', 'direct forward north cell ranks first');
    assert.equal(ranked[0].cone, 'forward');

    const forwardKeys = ranked.filter((c) => c.cone === 'forward').map((c) => c.key);
    assert.ok(forwardKeys.includes('wilderness:109,158'));
    assert.ok(forwardKeys.includes('wilderness:108,158'));
    assert.ok(forwardKeys.includes('wilderness:110,158'));

    const minForwardScore = Math.min(...ranked.filter((c) => c.cone === 'forward').map((c) => c.score));
    const maxLateralScore = Math.max(...ranked.filter((c) => c.cone === 'lateral').map((c) => c.score));
    assert.ok(minForwardScore > maxLateralScore, 'every forward-cone cell outranks every lateral cell');
    assert.ok(!ranked.some((c) => c.key === 'wilderness:109,160'), 'rear cell excluded when not near rear edge');
  });

  test('uses velocity vector over look yaw when moving quickly', () => {
    // Player is moving briskly east (+x) while glancing slightly north
    const ranked = predictWildernessNeighbors({
      location: 'wilderness:109,159', x: 250, z: 0, vx: 10, vz: 0, yaw: 0,
    });
    assert.equal(ranked[0].key, 'wilderness:110,159', 'east velocity prioritizes east pixel');
    assert.equal(ranked[0].cone, 'forward');
  });

  test('boosts approaching city gate town from wilderness and exterior cell from inside town', () => {
    const approachingTown = predictWildernessNeighbors({
      px: 109, py: 159, x: 0, z: 0, vx: 0, vz: -5, yaw: 0,
      towns: [{ id: 'town:Daggerfall/Gothway Garden', px: 109, py: 159, gateX: 0, gateZ: -120 }],
    });
    assert.equal(approachingTown[0].key, 'town:Daggerfall/Gothway Garden');
    assert.equal(approachingTown[0].kind, 'town');
    assert.equal(approachingTown[0].gateApproach, true);

    const leavingTown = predictWildernessNeighbors({
      px: 109, py: 159, x: 0, z: -170, vx: 0, vz: -4, yaw: 0,
      inTown: true,
      townBounds: { minX: -200, maxX: 200, minZ: -200, maxZ: 200 },
    });
    assert.equal(leavingTown[0].key, 'wilderness:109,159', 'surrounding exterior cell prioritized when approaching town exit gate');
    assert.equal(leavingTown[0].gateApproach, true);
  });

  test('respects map edges (0..999, 0..499)', () => {
    const corner = predictWildernessNeighbors({ px: 0, py: 0, x: -300, z: -300, yaw: 0 }, { includeRear: true });
    for (const c of corner) {
      assert.ok(c.px >= 0 && c.py >= 0, `valid pixel ${c.key}`);
    }
  });
});

describe('predictNearbyDoors (distance + look alignment + deduplication)', () => {
  const TOWN = 'town:Daggerfall/Gothway Garden';
  const doors = [
    { portalId: 'b:1,1:0', label: 'Behind Tavern', x: 0, z: 8, kind: 'building' }, // 8m behind (yaw 0 looks -z)
    { portalId: 'b:1,1:1', label: 'Ahead Shop', x: 0, z: -10, kind: 'building' }, // 10m directly ahead
    { portalId: 'b:1,1:1', label: 'Ahead Shop Side', x: 12, z: -10, kind: 'building' }, // duplicate building farther away
    { portalId: 'b:1,1:2', label: 'Very Close Side', x: 2.5, z: 0, kind: 'building' }, // 2.5m imminent
    { portalId: 'b:2,2:9', label: 'Far House', x: 0, z: -30, kind: 'building' }, // outside 18m radius
    { portalId: 'b:3,3:1', label: 'Upper Deck Cabin', x: 0, z: -3, kind: 'building', floor: 6.6 }, // wrong deck
  ];

  test('filters by radius and floor, deduplicates multi-door buildings, and ranks by distance + look alignment', () => {
    const ranked = predictNearbyDoors(doors, { x: 0, y: 1.6, z: 0, yaw: 0 }, { radius: 18, townLocation: TOWN });
    const ids = ranked.map((d) => d.portalId);
    assert.ok(!ids.includes('b:2,2:9'), 'outside 18m radius excluded');
    assert.ok(!ids.includes('b:3,3:1'), 'door on another floor excluded');
    assert.equal(ids.filter((id) => id === 'b:1,1:1').length, 1, 'multi-door building deduplicated');
    assert.equal(ranked[0].portalId, 'b:1,1:2', 'imminent 2.5m doorway ranks first');
    const aheadIdx = ids.indexOf('b:1,1:1');
    const behindIdx = ids.indexOf('b:1,1:0');
    assert.ok(aheadIdx < behindIdx, 'door directly ahead outranks slightly closer door behind camera');
    assert.equal(ranked[aheadIdx].target, 'interior:Daggerfall/Gothway Garden/1,1/1');
  });

  test('resolveDoorTarget supports building and dungeon portals', () => {
    assert.equal(resolveDoorTarget({ portalId: 'b:2,3:4' }, TOWN), 'interior:Daggerfall/Gothway Garden/2,3/4');
    assert.equal(resolveDoorTarget({ portalId: 'dungeon', kind: 'dungeon' }, TOWN), 'dungeon:Daggerfall/Gothway Garden');
  });
});

describe('createStreamingScheduler (concurrency cap, idle scheduling, teleport cancellation, cache hit reuse)', () => {
  test('caps concurrent background prefetches to maxConcurrent and honors priority order', async () => {
    let active = 0;
    let maxObserved = 0;
    const started = [];
    const resolvers = new Map();
    const idleCallbacks = [];
    let clock = 100;

    const scheduler = createStreamingScheduler({
      maxConcurrent: 2,
      now: () => clock,
      scheduleIdle: (fn) => { idleCallbacks.push(fn); return idleCallbacks.length; },
      cancelIdle: () => {},
    });

    const makeLoader = (key) => () => {
      active++;
      maxObserved = Math.max(maxObserved, active);
      started.push(key);
      return new Promise((resolve) => {
        resolvers.set(key, () => {
          clock += 12;
          active--;
          resolve({ key, data: new Uint8Array(64) });
        });
      });
    };

    const pLow = scheduler.prefetch('low', makeLoader('low'), { priority: 1, scope: 'town:A' });
    const pHigh = scheduler.prefetch('high', makeLoader('high'), { priority: 5, scope: 'town:A' });
    const pMid = scheduler.prefetch('mid', makeLoader('mid'), { priority: 3, scope: 'town:A' });
    const pMed2 = scheduler.prefetch('med2', makeLoader('med2'), { priority: 2, scope: 'town:A' });

    assert.equal(started.length, 0, 'deferred until idle callback fires');
    while (idleCallbacks.length) idleCallbacks.shift()();
    await tick();

    assert.deepEqual(started, ['high', 'mid'], 'highest priority jobs start first up to concurrency cap');
    assert.equal(maxObserved, 2);
    assert.equal(scheduler.stats().inFlight, 2);
    assert.equal(scheduler.stats().queued, 2);

    resolvers.get('high')();
    await tick();
    assert.deepEqual(started, ['high', 'mid', 'med2'], 'drains next queued job upon slot free');
    assert.equal(maxObserved, 2);

    resolvers.get('mid')();
    await tick();
    assert.deepEqual(started, ['high', 'mid', 'med2', 'low']);
    assert.equal(maxObserved, 2);

    resolvers.get('med2')();
    resolvers.get('low')();
    await Promise.all([pLow, pHigh, pMid, pMed2]);

    const s = scheduler.stats();
    assert.equal(s.prefetched, 4);
    assert.equal(s.inFlight, 0);
    assert.equal(s.queued, 0);
    assert.equal(s.cachedEntries, 4);
    assert.ok(s.avgPrefetchMs >= 12, `avgPrefetchMs tracked (${s.avgPrefetchMs})`);

    // Warm cache reuse on load(): loader must not run again, hits increments.
    let reloadCalls = 0;
    const hit = await scheduler.load('high', async () => { reloadCalls++; return { key: 'reloaded' }; });
    assert.equal(reloadCalls, 0, 'warm cache hit skips loader');
    assert.equal(hit.key, 'high');
    assert.equal(scheduler.stats().hits, 1);
  });

  test('onTeleport aborts stale queued & in-flight prefetches and discards late completions', async () => {
    const signals = new Map();
    const resolvers = new Map();
    const scheduler = createStreamingScheduler({
      maxConcurrent: 2,
      scheduleIdle: (fn) => { queueMicrotask(fn); return 1; },
      cancelIdle: () => {},
    });

    const loader = (key) => ({ signal }) => {
      signals.set(key, signal);
      return new Promise((resolve) => { resolvers.set(key, resolve); });
    };

    const pStaleRunning = scheduler.prefetch('interior:A/1', loader('interior:A/1'), { priority: 3, scope: 'town:A' });
    const pTargetDoor = scheduler.prefetch('interior:A/2', loader('interior:A/2'), { priority: 2, scope: 'town:A' });
    const pStaleQueued = scheduler.prefetch('interior:A/3', loader('interior:A/3'), { priority: 1, scope: 'town:A' });
    await tick();

    // Player steps through door 'interior:A/2': keep key 'interior:A/2', abort 'interior:A/1' and queued 'interior:A/3'.
    const cancelledCount = scheduler.onTeleport('interior:A/2');
    assert.equal(cancelledCount, 2);
    assert.equal(signals.get('interior:A/1').aborted, true, 'in-flight stale job signal aborted');
    assert.equal(signals.get('interior:A/2').aborted, false, 'destination doorway prefetch preserved');

    // Late resolution of aborted job must NOT pollute cache.
    resolvers.get('interior:A/1')({ stale: true });
    resolvers.get('interior:A/2')({ fresh: true });
    await settle();

    assert.equal(scheduler.has('interior:A/1'), false, 'aborted result discarded');
    assert.equal(scheduler.has('interior:A/3'), false, 'queued stale job discarded');
    assert.deepEqual(scheduler.get('interior:A/2'), { fresh: true });
    assert.equal(scheduler.stats().cancelled, 2);
    await Promise.allSettled([pStaleRunning, pTargetDoor, pStaleQueued]);
  });
});

describe('feature hooks & live dfwGame.streamingStats telemetry', () => {
  test('interiors feature prefetches nearby doorway and consumes warm cache on entry with zero reload', async () => {
    const TOWN = 'town:Daggerfall/Gothway Garden';
    const INSIDE = 'interior:Daggerfall/Gothway Garden/1,2/3';
    const portals = {
      location: TOWN,
      buildings: [{
        portalId: 'b:1,2:3', target: INSIDE, buildingType: 2,
        doors: [{ x: 10, y: 1, z: 0, local: [0, 1, 0], enter: { x: 1, y: 1, z: 1, yaw: 0 }, exit: { x: 11, y: 0, z: 0, yaw: 1 } }],
        exits: [{ x: 0, y: 1, z: 0 }],
      }],
      dungeon: null,
    };
    const doors = townDoors(portals);
    assert.equal(doors[0].target, INSIDE);

    const listeners = new Map();
    const scenes = [];
    const api = {
      files: [], location: TOWN, town: null, modalOpen: false,
      on(n, fn) { if (!listeners.has(n)) listeners.set(n, []); listeners.get(n).push(fn); },
      emit(n, d) { for (const fn of listeners.get(n) ?? []) fn(d); },
      act() { return true; }, message() {}, refreshPanel() {}, registerPanel() { return true; },
      async setScene(p, o) { const mesh = await p; scenes.push([o.location, mesh]); api.emit('scene', mesh); return true; },
    };

    const loadCalls = [];
    const interiorMesh = { kind: 'interior', location: INSIDE, name: 'Armorer', doors: [{ type: 1, x: 0, y: 1, z: 0 }] };
    const handle = installInteriors(api, {
      portalsFor: async () => portals,
      loadScene: async (loc) => { loadCalls.push(loc); return interiorMesh; },
      scheduler: createStreamingScheduler({
        maxConcurrent: 2,
        scheduleIdle: (fn) => { queueMicrotask(fn); return 1; },
        cancelIdle: () => {},
      }),
    });

    const surveyed = new Promise((r) => api.on('interiors:doors', r));
    api.emit('scene', { name: 'Gothway Garden', region: 'Daggerfall', source: { region: 'Daggerfall', spawnLocal: { x: 0, z: 0 } } });
    await surveyed;

    // Approach within 18m looking toward door at (10, 0) (east -> yaw +PI/2).
    api.emit('frame', { camera: { x: 2, y: 1.6, z: 0, yaw: Math.PI / 2 } });
    await settle();
    assert.deepEqual(loadCalls, [INSIDE], 'nearby doorway interior prefetched in background');
    assert.equal(handle.streaming.stats().prefetched, 1);

    // Entering the doorway hits the warm cache without invoking loadScene a second time.
    api.location = INSIDE;
    api.emit('location', { location: INSIDE, previous: TOWN });
    await settle();
    assert.deepEqual(loadCalls, [INSIDE], 'zero duplicate load on doorway entry');
    assert.equal(scenes.length, 1);
    assert.equal(scenes[0][1], interiorMesh);
    assert.equal(handle.streaming.stats().hits, 1);

    handle.dispose();
  });

  test('wilderness feature prefetches forward-cone descriptors and exposes read-only dfwGame.streamingStats', async () => {
    const prevGame = globalThis.dfwGame;
    const fetched = [];
    const api = createGameplayApi({ send: () => true, applyScene: () => {} });
    globalThis.dfwGame = api;
    api.files = [new File([new Uint8Array(1)], 'WOODS.WLD')];
    api._receiveRpg({ type: 'rpg', character: { location: 'wilderness:109,159' } });

    const build = async (o) => ({
      kind: 'wilderness', location: o.location, positions: new Float32Array(9), warnings: [], stats: {}, flats: null, sky: null,
      wilderness: { px: 109, py: 159, datum: 400, towns: [], sites: [], heightAt: () => 0 },
    });
    const feature = installWilderness(api, {
      build,
      fetchFn: async (url) => {
        fetched.push(decodeURIComponent(url));
        return new Response('{}', { status: 404 });
      },
      loadModels: async () => null,
      loadPack: async () => null,
    });

    try {
      await settle();
      api.frame = {
        location: 'wilderness:109,159',
        camera: { x: 0, y: 1.6, z: -260, yaw: 0 },
        renderer: { setLayers() {}, retain() {}, release() {}, addPass() { return () => {}; } },
      };
      api.emit('frame', api.frame);
      await settle(25);

      assert.ok(
        fetched.some((u) => u.includes('wilderness:109,158')),
        'forward north wilderness neighbor descriptor prefetched',
      );

      const stats = globalThis.dfwGame.streamingStats;
      assert.ok(stats && typeof stats === 'object', 'dfwGame.streamingStats exposed');
      for (const field of ['hits', 'misses', 'prefetched', 'inFlight', 'cachedEntries', 'evictions', 'avgPrefetchMs']) {
        assert.equal(typeof stats[field], 'number', `numeric field ${field}`);
      }
      assert.equal(Object.isFrozen(stats), true, 'streamingStats snapshot is read-only');
      assert.throws(() => { globalThis.dfwGame.streamingStats = {}; }, TypeError, 'getter property is read-only');
    } finally {
      feature.dispose();
      if (prevGame === undefined) delete globalThis.dfwGame;
      else globalThis.dfwGame = prevGame;
    }
  });

  test('town warm block cache exports and integrates with unified streaming telemetry', () => {
    clearTownBlockCache({ resetStats: true });
    const blockCache = getTownBlockCache();
    blockCache.set('test:WALLAA00.RMB', { rmb: { name: 'WALLAA00.RMB' }, bytes: new Uint8Array(512) });
    assert.ok(blockCache.get('test:WALLAA00.RMB'));
    assert.equal(blockCache.get('test:MISSING.RMB'), undefined);

    const target = {};
    const unregister = registerStreamingSource('customCheck', () => ({
      hits: 3, misses: 1, prefetched: 2, inFlight: 0, cachedEntries: 2, evictions: 0, avgPrefetchMs: 5,
    }));
    exposeStreamingStats(target);
    const snap = target.streamingStats;
    assert.ok(snap.hits >= 4);
    assert.ok(snap.misses >= 2);
    assert.ok(snap.cachedEntries >= 3);
    assert.equal(snap.avgPrefetchMs, 5);
    assert.equal(collectStreamingStats().hits, snap.hits);

    unregister();
    clearTownBlockCache({ resetStats: true });
  });
});
