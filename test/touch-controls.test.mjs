// Comprehensive unit tests for client/lib/touch.js:
// - Existing local ARENA2 .zip archive parser & extractor (Stored + Deflate)
// - Virtual thumbstick math (deadzone, radial clamping, auto-sprint > 0.85, 8-way + analog WASD + Sprint)
// - Touch-look delta math (sensitivity scaling, invertY, pitch clamping)
// - Tap-vs-drag gesture discrimination (< 180ms & < 10px triggers Interact, excursion prevents false taps)
// - Responsive layout profiles (phone-portrait, phone-landscape, tablet)
// - Persisted touch preferences, query param overrides (?touch=1 / ?touch=0), and activation precedence
// - Clean Node installation & CSS contract checks

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import zlib from 'node:zlib';

import {
  AUTO_SPRINT_THRESHOLD,
  DEFAULT_STICK_DEADZONE,
  DEFAULT_STICK_RADIUS,
  DEFAULT_TOUCH_PREFS,
  TAP_MAX_DISTANCE_PX,
  TAP_MAX_DURATION_MS,
  TOUCH_PITCH_LIMIT,
  TOUCH_PREFS_KEY,
  clampPitch,
  classifyLookGesture,
  computeLookDelta,
  computeStickVector,
  createTouchState,
  detectLayoutProfile,
  extractArena2FromZip,
  extractZipEntryBytes,
  install as installTouch,
  isTouchDevice,
  loadTouchPrefs,
  mapStickToMoveKeys,
  normalizeTouchPrefs,
  parseTouchQueryOverride,
  parseZipEntries,
  resolveTouchEnabled,
  saveTouchPrefs,
} from '../client/lib/touch.js';
import { createGameplayApi } from '../client/gameplay/api.js';

function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { path, data, compress = false } of files) {
    const nameBytes = new TextEncoder().encode(path);
    const raw = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
    const body = compress ? zlib.deflateRawSync(raw) : raw;
    const method = compress ? 8 : 0;

    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    locals.push(lh, body);
    centrals.push(ch);
    offset += lh.length + body.length;
  }
  const cdSize = centrals.reduce((sum, b) => sum + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let p = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

describe('ARENA2 .zip archive loader (backwards-compatible exports)', () => {
  test('parses and extracts Stored + Deflate entries from nested ARENA2/ folder', async () => {
    const zipBuf = makeZip([
      { path: 'Daggerfall/ARENA2/ARCH3D.BSA', data: 'ARCH3D-BIN', compress: false },
      { path: 'Daggerfall/ARENA2/BLOCKS.BSA', data: 'BLOCKS-PAYLOAD-'.repeat(24), compress: true },
      { path: 'Daggerfall/ARENA2/MAPS.BSA', data: 'MAPS-PAYLOAD-'.repeat(18), compress: true },
      { path: 'Daggerfall/README.TXT', data: 'ignored', compress: false },
    ]);

    const entries = parseZipEntries(zipBuf);
    assert.equal(entries.length, 4);
    const blocksRaw = await extractZipEntryBytes(zipBuf, entries[1]);
    assert.equal(new TextDecoder().decode(blocksRaw), 'BLOCKS-PAYLOAD-'.repeat(24));

    const res = await extractArena2FromZip(zipBuf);
    assert.equal(res.fromZip, true);
    assert.equal(res.problem, null);
    assert.deepEqual(res.missing, []);
    assert.equal(res.files.length, 3);
  });

  test('rejects invalid or truncated ZIP buffers cleanly', () => {
    assert.throws(() => parseZipEntries(new Uint8Array(10)), /too small/i);
    assert.throws(() => parseZipEntries(new Uint8Array(64)), /missing central directory/i);
  });
});

describe('Virtual thumbstick math, auto-sprint (> 0.85), and 8-way / analog WASD mapping', () => {
  test('zeroes input inside radial deadzone and preserves exact return shape', () => {
    const dead = computeStickVector(2, 2, DEFAULT_STICK_RADIUS, DEFAULT_STICK_DEADZONE);
    assert.deepEqual(dead, {
      forward: 0,
      strafe: 0,
      running: false,
      magnitude: 0,
      clampedX: 0,
      clampedY: 0,
    });
    // Exactly at deadzone boundary -> still zeroed
    const edge = computeStickVector(DEFAULT_STICK_RADIUS * DEFAULT_STICK_DEADZONE, 0, DEFAULT_STICK_RADIUS);
    assert.equal(edge.magnitude, 0);
    assert.equal(edge.running, false);
  });

  test('clamps radial distance beyond radius and triggers auto-sprint strictly above 0.85', () => {
    const r = 100;
    // At 0.85 exactly -> NOT running yet
    const atThreshold = computeStickVector(0, -85, r);
    assert.equal(atThreshold.running, false);
    assert.ok(atThreshold.forward > 0.8);

    // Just past 0.85 -> auto-sprint engages!
    const pastThreshold = computeStickVector(0, -86, r);
    assert.equal(pastThreshold.running, true);
    assert.equal(AUTO_SPRINT_THRESHOLD, 0.85);

    // Far beyond pad radius -> clamped radially to radius
    const clamped = computeStickVector(200, -200, 56);
    assert.ok(Math.abs(Math.hypot(clamped.clampedX, clamped.clampedY) - 56) < 1e-6);
    assert.equal(clamped.running, true);
    assert.equal(clamped.magnitude, 1);
    assert.ok(Math.abs(clamped.forward - Math.SQRT1_2) < 1e-6);
    assert.ok(Math.abs(clamped.strafe - Math.SQRT1_2) < 1e-6);
  });

  test('maps stick vectors cleanly into 8-way directions and WASD + Shift keys', () => {
    const idle = mapStickToMoveKeys(computeStickVector(1, 1, 56));
    assert.equal(idle.direction, 'idle');
    assert.deepEqual(idle.keys, { w: false, a: false, s: false, d: false, shift: false });

    const cases = [
      [0, -40, 'N', { w: true, a: false, s: false, d: false, shift: false }],
      [40, -40, 'NE', { w: true, a: false, s: false, d: true, shift: true }],
      [40, 0, 'E', { w: false, a: false, s: false, d: true, shift: false }],
      [40, 40, 'SE', { w: false, a: false, s: true, d: true, shift: true }],
      [0, 54, 'S', { w: false, a: false, s: true, d: false, shift: true }],
      [-30, 30, 'SW', { w: false, a: true, s: true, d: false, shift: false }],
      [-52, 0, 'W', { w: false, a: true, s: false, d: false, shift: true }],
      [-32, -32, 'NW', { w: true, a: true, s: false, d: false, shift: false }],
    ];

    for (const [dx, dy, expectedDir, expectedKeys] of cases) {
      const vec = computeStickVector(dx, dy, 56);
      const mapped = mapStickToMoveKeys(vec);
      assert.equal(mapped.direction, expectedDir, `dx=${dx}, dy=${dy}`);
      assert.deepEqual(mapped.keys, expectedKeys, `keys for ${expectedDir}`);
    }
  });
});

describe('Touch-look delta math, pitch clamping, and tap-vs-drag discrimination', () => {
  test('scales look delta by sensitivity, supports invertY, and clamps vertical pitch', () => {
    const d1 = computeLookDelta(100, -50, { sensitivity: 1.5, baseSens: 0.005, currentPitch: 0 });
    assert.ok(Math.abs(d1.yaw - 0.75) < 1e-6);
    assert.ok(Math.abs(d1.pitch - 0.375) < 1e-6);
    assert.ok(Math.abs(d1.clampedPitch - 0.375) < 1e-6);

    const inv = computeLookDelta(0, -50, { sensitivity: 1, baseSens: 0.01, invertY: true, currentPitch: 0 });
    assert.ok(Math.abs(inv.pitch + 0.5) < 1e-6);

    // Pitch clamping near upper ceiling
    const nearTop = computeLookDelta(0, -400, { sensitivity: 1, baseSens: 0.01, currentPitch: 1.2, pitchLimit: TOUCH_PITCH_LIMIT });
    assert.equal(nearTop.clampedPitch, TOUCH_PITCH_LIMIT);
    assert.ok(Math.abs(nearTop.pitch - (TOUCH_PITCH_LIMIT - 1.2)) < 1e-6);

    // clampPitch bounds extreme values
    assert.equal(clampPitch(99), TOUCH_PITCH_LIMIT);
    assert.equal(clampPitch(-99), -TOUCH_PITCH_LIMIT);
  });

  test('touchState accumulates and consumes look deltas cleanly', () => {
    const ts = createTouchState();
    ts.addLook(20, -10, 0.01, false);
    ts.addLookDelta({ yaw: 0.05, pitch: -0.02 });
    const d = ts.consumeLook();
    assert.ok(Math.abs(d.yaw - 0.25) < 1e-6);
    assert.ok(Math.abs(d.pitch - 0.08) < 1e-6);
    assert.deepEqual(ts.consumeLook(), { yaw: 0, pitch: 0 });
  });

  test('short tap (< 180ms & < 10px) triggers contextual Interact, while drag/hold/excursion do not', () => {
    assert.equal(TAP_MAX_DURATION_MS, 180);
    assert.equal(TAP_MAX_DISTANCE_PX, 10);

    const tap = classifyLookGesture({
      startX: 300, startY: 200, endX: 304, endY: 203, startTime: 1000, endTime: 1120, maxDistance: 5,
    });
    assert.equal(tap.type, 'tap');
    assert.equal(tap.triggersInteract, true);

    // Moving >= 10px counts as drag even if quick
    const quickDrag = classifyLookGesture({
      startX: 300, startY: 200, endX: 312, endY: 200, startTime: 1000, endTime: 1080, maxDistance: 12,
    });
    assert.equal(quickDrag.type, 'drag');
    assert.equal(quickDrag.triggersInteract, false);

    // Dragging away and returning to start point MUST NOT trigger tap
    const dragAndReturn = classifyLookGesture({
      startX: 300, startY: 200, endX: 301, endY: 200, startTime: 1000, endTime: 1110, maxDistance: 24,
    });
    assert.equal(dragAndReturn.type, 'drag');
    assert.equal(dragAndReturn.triggersInteract, false);

    // Long press >= 180ms without movement counts as hold, not tap
    const hold = classifyLookGesture({
      startX: 300, startY: 200, endX: 301, endY: 201, startTime: 1000, endTime: 1250, maxDistance: 1.5,
    });
    assert.equal(hold.type, 'hold');
    assert.equal(hold.triggersInteract, false);
  });
});

import {
  TOUCH_ICON_GRIDS,
  compileIconRects,
  renderPixelIconMarkup,
} from '../client/lib/touch-icons.js';

describe('1996 pixelated icon set and chiseled-stone touch UI contracts', () => {
  test('ships custom 16x16 crispEdges pixel-art SVG icons for every mobile action and menu', () => {
    const expected = ['attack', 'use', 'cast', 'jump', 'crouch', 'journal', 'map', 'inventory', 'rest', 'settings', 'sprint'];
    for (const name of expected) {
      const grid = TOUCH_ICON_GRIDS[name];
      assert.ok(Array.isArray(grid), `missing icon grid: ${name}`);
      assert.equal(grid.length, 16, `${name} must be 16 rows`);
      for (const row of grid) assert.equal(row.length, 16, `${name} row must be 16 columns`);
      const rects = compileIconRects(name);
      assert.ok(rects.length >= 10, `${name} should compile into pixel rects`);
      const svg = renderPixelIconMarkup(name, { size: 20 });
      assert.match(svg, /viewBox="0 0 16 16"/);
      assert.match(svg, /shape-rendering="crispEdges"/);
      assert.match(svg, /<rect /);
    }
  });

  test('touch.css enforces 1996 hard 0px pixel geometry with zero soft rounded circles', () => {
    const css = readFileSync(new URL('../client/lib/touch.css', import.meta.url), 'utf8');
    assert.match(css, /border-radius:\s*0/);
    assert.match(css, /image-rendering:\s*pixelated/);
    assert.match(css, /shape-rendering:\s*crispEdges/);
    assert.doesNotMatch(css, /border-radius:\s*50%/, 'no smooth modern circles in 1996 touch UI');
  });
});

describe('Responsive layout profile, persisted preferences, and activation precedence', () => {
  test('detects phone-portrait, phone-landscape, and tablet profiles accurately', () => {
    assert.equal(detectLayoutProfile(390, 844), 'phone-portrait');
    assert.equal(detectLayoutProfile(375, 667), 'phone-portrait');
    assert.equal(detectLayoutProfile(844, 390), 'phone-landscape');
    assert.equal(detectLayoutProfile(667, 375), 'phone-landscape');
    assert.equal(detectLayoutProfile(768, 1024), 'tablet');
    assert.equal(detectLayoutProfile(1024, 768), 'tablet');
    assert.equal(detectLayoutProfile(600, 960), 'tablet');
  });

  test('normalizes, saves, and loads touch preferences safely with bounds', () => {
    const store = new Map();
    const mockStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
    };

    assert.deepEqual(loadTouchPrefs(mockStorage), DEFAULT_TOUCH_PREFS);

    const saved = saveTouchPrefs({ mode: 'on', sensitivity: 99, scale: 0.2, leftHanded: true }, mockStorage);
    assert.deepEqual(saved, { mode: 'on', sensitivity: 2.5, scale: 0.75, leftHanded: true });
    assert.ok(store.has(TOUCH_PREFS_KEY));
    assert.deepEqual(loadTouchPrefs(mockStorage), saved);

    // Corrupt storage falls back cleanly to defaults
    mockStorage.setItem(TOUCH_PREFS_KEY, '{bad-json');
    assert.deepEqual(loadTouchPrefs(mockStorage), DEFAULT_TOUCH_PREFS);

    // Unknown mode falls back to auto
    assert.equal(normalizeTouchPrefs({ mode: 'weird' }).mode, 'auto');
  });

  test('resolves touch activation across ?touch=1/0 query override, persisted mode, shell setting, and hardware', () => {
    assert.equal(parseTouchQueryOverride('?touch=1'), 'on');
    assert.equal(parseTouchQueryOverride('?foo=bar&touch=true'), 'on');
    assert.equal(parseTouchQueryOverride('?touch=0'), 'off');
    assert.equal(parseTouchQueryOverride('?touch=false'), 'off');
    assert.equal(parseTouchQueryOverride('?foo=bar'), null);

    // Query param wins over persisted off/on and desktop hardware
    assert.equal(resolveTouchEnabled({
      prefs: { mode: 'off' }, querySearch: '?touch=1', coarsePointer: false, maxTouchPoints: 0,
    }), true);
    assert.equal(resolveTouchEnabled({
      prefs: { mode: 'on' }, querySearch: '?touch=0', coarsePointer: true, maxTouchPoints: 5,
    }), false);

    // Persisted mode wins over hardware auto-detection
    assert.equal(resolveTouchEnabled({
      prefs: { mode: 'off' }, coarsePointer: true, maxTouchPoints: 5, shellTouchControls: true,
    }), false);
    assert.equal(resolveTouchEnabled({
      prefs: { mode: 'on' }, coarsePointer: false, maxTouchPoints: 0,
    }), true);

    // Auto mode follows shell setting or hardware touch capability
    assert.equal(resolveTouchEnabled({
      prefs: { mode: 'auto' }, coarsePointer: true, maxTouchPoints: 0,
    }), true);
    assert.equal(resolveTouchEnabled({
      prefs: { mode: 'auto' }, coarsePointer: false, maxTouchPoints: 2,
    }), true);
    assert.equal(resolveTouchEnabled({
      prefs: { mode: 'auto' }, shellTouchControls: true, coarsePointer: false, maxTouchPoints: 0,
    }), true);
    assert.equal(resolveTouchEnabled({
      prefs: { mode: 'auto' }, shellTouchControls: false, coarsePointer: false, maxTouchPoints: 0,
    }), false);

    assert.equal(isTouchDevice({ coarsePointer: true, maxTouchPoints: 0 }), true);
    assert.equal(isTouchDevice({ coarsePointer: false, maxTouchPoints: 5 }), true);
    assert.equal(isTouchDevice({ coarsePointer: false, maxTouchPoints: 0 }), false);
  });

  test('installs cleanly in Node and ships dedicated safe-area touch.css stylesheet', () => {
    const api = createGameplayApi({ send: () => true });
    const touchApi = installTouch(api);
    assert.ok(touchApi.state);
    assert.equal(typeof touchApi.extractArena2FromZip, 'function');
    assert.equal(typeof touchApi.getPrefs, 'function');
    assert.equal(typeof touchApi.setPrefs, 'function');
    assert.equal(typeof touchApi.getLayoutProfile, 'function');

    const updated = touchApi.setPrefs({ sensitivity: 1.35, leftHanded: true });
    assert.equal(updated.sensitivity, 1.35);
    assert.equal(updated.leftHanded, true);

    const css = readFileSync(new URL('../client/lib/touch.css', import.meta.url), 'utf8');
    assert.match(css, /env\(safe-area-inset-top/);
    assert.match(css, /env\(safe-area-inset-bottom/);
    assert.match(css, /touch-action:\s*none/);
    assert.match(css, /user-select:\s*none/);
    assert.match(css, /data-touch-layout="phone-landscape"/);
    assert.match(css, /data-touch-layout="phone-portrait"/);
    assert.match(css, /data-touch-layout="tablet"/);
    assert.match(css, /data-touch-handed="left"/);
  });
});
