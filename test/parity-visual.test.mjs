import test from 'node:test';
import assert from 'node:assert/strict';
import { checkNpc, comparePixels, passesShopCounter, passesRegression, regions, alternateRegions } from '../tools/parity/visual/metrics.mjs';
import { scenes, alternateScenes } from '../tools/parity/visual/browser.mjs';
import { checkTextures, archives } from '../tools/parity/visual/dfu.mjs';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('visual comparison measures RGB error and luma without exposure normalization', () => {
  const img = Uint8Array.from([0, 0, 0, 255, 255, 255, 255, 255]);
  const same = comparePixels(img, img, 2, 1);
  assert.equal(same.mae, 0);
  assert.equal(same.browserLuma, 127.5);
  assert.equal(same.browserContrast, 127.5);
  assert.ok(passesRegression(same));
  const changed = img.slice();
  changed[0] = 60;
  const result = comparePixels(changed, img, 2, 1);
  assert.equal(result.mae, 10);
  assert.equal(result.changedPercent, 50);
  assert.equal(result.browserLuma, 133.878);
  assert.equal(result.referenceLuma, 127.5);
  assert.equal(passesRegression(result), false);
  assert.equal(comparePixels(changed, img, 2, 1, [1, 0, 1, 1]).mae, 0);
  assert.throws(() => comparePixels(img, changed, 2, 1, [1, 0, 2, 1]), /region/);
  assert.throws(() => comparePixels(img, changed.slice(4), 2, 1), /size/);
});

test('regression rejects blank captures and localized changes even with low global error', () => {
  const flat = new Uint8Array(400);
  assert.equal(passesRegression(comparePixels(flat, flat, 10, 10)), false);
  for (let i = 0; i < flat.length; i += 8) flat[i] = 200;
  const changed = flat.slice();
  for (let i = 0; i < 3; i++) changed[i * 4 + 2] = 13;
  const result = comparePixels(changed, flat, 10, 10);
  assert.ok(result.mae < 1);
  assert.equal(result.changedPercent, 3);
  assert.equal(passesRegression(result), false);
});

test('the alternate shop rejects the reverse side of the wall covering the counter', () => {
  // Measured on the same camera before and after culling the back-facing wall.
  assert.equal(passesShopCounter({ browserContrast: 5.677, referenceContrast: 20.31 }), false);
  assert.equal(passesShopCounter({ browserContrast: 12.776, referenceContrast: 20.31 }), true);
  assert.equal(passesShopCounter({ browserContrast: 0, referenceContrast: 0 }), false);
});

test('DFU shopkeeper comparison requires a drawn matching sprite and position in the same room', () => {
  const npc = { x: -.8, y: 0, z: -3.8, faction: 510, sprite: { archive: 182, record: 16 }, drawn: true };
  const log = 'Location Daggerfall\nNPC 510 182 16 -0.7999878 -1.221895E-05 -3.799988\n';
  assert.ok(checkNpc(npc, log));
  for (const change of [{ drawn: false }, { x: -.81 }, { z: 3.8 }, { faction: 511 }, { sprite: { archive: 182, record: 17 } }])
    assert.equal(checkNpc({ ...npc, ...change }, log), false);
  for (const altered of ['', log + log, log.replace('-0.7999878', 'NaN')]) assert.equal(checkNpc(npc, altered), false);
});

test('alternate poses preserve the original map and location but use independent cameras', () => {
  assert.deepEqual(scenes.map(s => s.id), ['hold', 'town', 'shop']);
  assert.deepEqual(alternateScenes.map(s => s.id), scenes.map(s => s.id));
  for (const [i, { location, pixel, camera }] of alternateScenes.entries()) {
    assert.equal(location, scenes[i].location);
    assert.deepEqual(pixel, scenes[i].pixel);
    assert.notDeepEqual(camera, scenes[i].camera);
  }
  assert.deepEqual(scenes.map(s => s.camera), [[12.75, 1.62, -41.8, 180], [0, 1.595, 0, 0], [-.8, 1.17, -1.9, 0]]);
});

test('both camera sets cover the measured features and place every region inside the framebuffer', () => {
  for (const [views, areas] of [[scenes, regions], [alternateScenes, alternateRegions]]) {
    for (const { id, camera } of views) {
      assert.equal(camera.length, 4);
      assert.ok(camera.every(Number.isFinite));
      assert.equal(Object.keys(areas[id]).length, 3);
      for (const rect of Object.values(areas[id])) {
        const [x, y, w, h] = rect;
        assert.ok(rect.every(Number.isInteger));
        assert.ok(w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= 960 && y + h <= 540);
      }
    }
    assert.deepEqual(Object.keys(areas.hold).sort(), ['door', 'floor', 'leftWall']);
  }
  assert.ok(alternateRegions.hold.door[2] > regions.hold.door[2]);
  assert.ok(alternateRegions.shop.rightWall);
});

test('palette, frame dimensions, bytes and missing texture rows are checked independently', () => {
  const path = mkdtempSync(join(tmpdir(), 'dfw-texture-fixture-'));
  const hash = data => createHash('sha256').update(data).digest('base64');
  try {
    const pal = Buffer.alloc(768);
    writeFileSync(join(path, 'ART_PAL.COL'), pal);
    const bytes = Buffer.alloc(75);
    bytes.writeInt16LE(1, 0);
    bytes.writeInt32LE(46, 28);
    bytes.writeInt16LE(1, 50);
    bytes.writeInt16LE(1, 52);
    bytes.writeUInt32LE(28, 60);
    bytes[74] = 42;
    const rows = [hash(pal)];
    for (const n of archives) {
      writeFileSync(join(path, 'TEXTURE.' + String(n).padStart(3, '0')), bytes);
      rows.push([n, 0, 1, 1, hash(Buffer.from([42]))].join('\t'));
    }
    const ok = checkTextures(path, rows.join('\n'));
    assert.ok(ok.palette);
    assert.equal(ok.actual, archives.length);
    assert.deepEqual(ok.differing, []);
    rows[0] = 'wrong';
    rows[1] = rows[1].replace('\t1\t1\t', '\t2\t1\t');
    rows[2] += 'wrong';
    rows.pop();
    const bad = checkTextures(path, rows.join('\n'));
    assert.equal(bad.palette, false);
    assert.equal(bad.differing.length, 3);
    assert.notEqual(bad.actual, bad.expected);
  } finally { rmSync(path, { recursive: true, force: true }); }
});
