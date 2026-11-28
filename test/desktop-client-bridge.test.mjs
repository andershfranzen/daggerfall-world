// Client side of the desktop ARENA2 bridge (client/lib/desktop-bridge.js), wired here to the real
// reader the desktop app uses (desktop/src/arena2.js) through a fake window.dfwDesktop.
// Fixture data only: synthetic files named like Daggerfall archives, never real game content.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopBridge, discoverDesktopArena2, chooseDesktopArena2 } from '../client/lib/desktop-bridge.js';
import { LocalFile } from '../client/lib/local-assets.js';
import { selectArena2 } from '../client/lib/files.js';
import { indexFiles } from '../client/world/files.js';
import { readBlob } from '../client/world/bsa.js';
import { createArena2Reader, validateArena2Dir } from '../desktop/src/arena2.js';

const bytes = (n, seed) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 7 + seed) & 0xff));
const ARCH = bytes(5000, 1);
let tmp, arena2;

before(() => {
  tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'dfw-desktop-bridge-')));
  arena2 = join(tmp, 'Daggerfall', 'ARENA2');
  mkdirSync(arena2, { recursive: true });
  writeFileSync(join(arena2, 'ARCH3D.BSA'), ARCH);
  writeFileSync(join(arena2, 'BLOCKS.BSA'), bytes(300, 2));
  writeFileSync(join(arena2, 'MAPS.BSA'), bytes(200, 3));
  writeFileSync(join(arena2, 'TEXTURE.000'), bytes(64, 5));
  writeFileSync(join(tmp, 'SECRET.BSA'), 'outside the folder');
});
after(() => rmSync(tmp, { recursive: true, force: true }));

/** window.dfwDesktop as the preload exposes it, backed by the real main-process reader. */
function fakeDesktop(dir, { chooseResult } = {}) {
  const reader = dir ? createArena2Reader(dir) : null;
  const reads = [];
  const manifest = async () => {
    if (!reader) return { ok: false, reason: 'unset' };
    const m = await reader.manifest();
    return m.missing.length ? { ok: false, reason: 'invalid' } : { ok: true, dir: m.name, files: m.files };
  };
  return {
    reads,
    bridge: Object.freeze({
      isDesktop: true,
      platform: 'linux',
      version: '0.0.0',
      arena2: Object.freeze({
        manifest,
        read: async (name, start, end) => {
          reads.push([name, start, end]);
          return new Uint8Array(await reader.read(name, start, end)); // structured clone delivers a Uint8Array
        },
        choose: async () => chooseResult ?? manifest(),
      }),
    }),
  };
}

test('in a browser there is no bridge and discovery is a no-op', async () => {
  assert.equal(desktopBridge({}), null);
  assert.equal(desktopBridge(undefined), null);
  assert.equal(desktopBridge({ dfwDesktop: { isDesktop: 'yes', arena2: {} } }), null);
  assert.equal(desktopBridge({ dfwDesktop: { isDesktop: true } }), null);
  assert.equal(desktopBridge({ dfwDesktop: { isDesktop: true, arena2: { manifest() {} } } }), null);
  assert.equal(await discoverDesktopArena2({ bridge: null }), null);
  assert.equal(await discoverDesktopArena2(), null, 'Node has no window: same as a browser');
});

test('the remembered folder loads without a prompt and satisfies the game readers', async () => {
  const { bridge, reads } = fakeDesktop(arena2);
  assert.equal(desktopBridge({ dfwDesktop: bridge }), bridge);
  const found = await discoverDesktopArena2({ bridge });
  assert.equal(found.dir, 'ARENA2');
  assert.deepEqual(found.files.map((f) => f.name), ['ARCH3D.BSA', 'BLOCKS.BSA', 'MAPS.BSA', 'TEXTURE.000']);
  assert.ok(found.files.every((f) => f instanceof LocalFile && f.webkitRelativePath === `ARENA2/${f.name}`));
  assert.deepEqual(reads, [], 'only the listing is fetched up front');

  const sel = selectArena2(found.files);
  assert.equal(sel.problem, null);
  assert.deepEqual(sel.missing, []);
  assert.equal(sel.dir, 'ARENA2');

  const index = indexFiles(sel.files);
  const arch = index.get('ARCH3D.BSA');
  assert.equal(arch.size, 5000);
  assert.deepEqual(Buffer.from(await readBlob(arch, 100, 50)), ARCH.subarray(100, 150));
  assert.deepEqual(Buffer.from(await arch.arrayBuffer()), ARCH);
  assert.deepEqual(Buffer.from(await arch.slice(-16).arrayBuffer()), ARCH.subarray(4984));
  assert.deepEqual(reads[0], ['ARCH3D.BSA', 100, 150], 'ranges are read lazily, exactly as asked');
});

test('whole small files are cached; a second read does not cross the bridge again', async () => {
  const { bridge, reads } = fakeDesktop(arena2);
  const { files } = await discoverDesktopArena2({ bridge });
  const tex = files.find((f) => f.name === 'TEXTURE.000');
  const a = await tex.arrayBuffer();
  const b = await tex.arrayBuffer();
  assert.equal(reads.length, 1);
  assert.notEqual(a, b, 'each caller gets its own buffer');
  assert.deepEqual(Buffer.from(b), bytes(64, 5));
});

test('listings from the bridge are filtered again on the page side', async () => {
  const bridge = {
    isDesktop: true,
    arena2: {
      read: async () => new Uint8Array(0),
      manifest: async () => ({
        ok: true,
        dir: '../../etc',
        files: [
          { name: 'MAPS.BSA', size: 10, mtime: 1 },
          { name: '../SECRET.BSA', size: 10, mtime: 1 },
          { name: 'a/b.BSA', size: 10, mtime: 1 },
          { name: 'MAPS.BSA', size: -1, mtime: 1 },
          { name: 'BLOCKS.BSA', size: 1.5, mtime: 1 },
          { name: 42, size: 10 },
          null,
        ],
      }),
    },
  };
  const found = await discoverDesktopArena2({ bridge });
  assert.deepEqual(found.files.map((f) => f.name), ['MAPS.BSA']);
  assert.equal(found.dir, 'ARENA2', 'an odd folder name falls back to ARENA2');
});

test('no folder, an invalid folder or a failing bridge all mean "nothing found"', async () => {
  assert.equal(await discoverDesktopArena2({ bridge: fakeDesktop(null).bridge }), null);
  const throwing = { isDesktop: true, arena2: { manifest: async () => { throw new Error('Not allowed.'); }, read: async () => null } };
  assert.equal(await discoverDesktopArena2({ bridge: throwing }), null);
  for (const body of [null, {}, { ok: true }, { ok: true, files: [] }, { ok: 'true', files: [{ name: 'MAPS.BSA', size: 1 }] }]) {
    const b = { isDesktop: true, arena2: { manifest: async () => body, read: async () => null } };
    assert.equal(await discoverDesktopArena2({ bridge: b }), null, JSON.stringify(body));
  }
});

test('short or malformed reads surface as errors instead of corrupt data', async () => {
  const mk = (read) => ({ isDesktop: true, arena2: { manifest: async () => ({ ok: true, dir: 'ARENA2', files: [{ name: 'MAPS.BSA', size: 200, mtime: 1 }] }), read } });
  for (const read of [async () => new Uint8Array(3), async () => 'bytes', async () => null, async () => ({ byteLength: 200 })]) {
    const { files } = await discoverDesktopArena2({ bridge: mk(read) });
    await assert.rejects(files[0].slice(0, 100).arrayBuffer(), /short read/);
  }
  // A view into a larger buffer is copied out correctly.
  const big = new Uint8Array(400).map((_, i) => i & 0xff);
  const { files } = await discoverDesktopArena2({ bridge: mk(async (_n, s, e) => big.subarray(100 + s, 100 + e)) });
  assert.deepEqual(new Uint8Array(await files[0].slice(0, 4).arrayBuffer()), big.subarray(100, 104));
});

test('the page cannot use the bridge to read outside the chosen folder', async () => {
  const { bridge } = fakeDesktop(arena2);
  for (const name of ['../SECRET.BSA', join(tmp, 'SECRET.BSA'), 'SECRET.BSA', '..\\SECRET.BSA', 'ARENA2/../../SECRET.BSA']) {
    await assert.rejects(bridge.arena2.read(name, 0, 4), RangeError, name);
  }
});

test('choosing a folder: accepted, cancelled, and rejected', async () => {
  const ok = await chooseDesktopArena2({ bridge: fakeDesktop(arena2).bridge });
  assert.equal(ok.files.length, 4);
  assert.deepEqual(await chooseDesktopArena2({ bridge: fakeDesktop(arena2, { chooseResult: { ok: false, reason: 'canceled' } }).bridge }), { canceled: true });

  const empty = join(tmp, 'empty');
  mkdirSync(empty, { recursive: true });
  const problem = (await validateArena2Dir(empty)).problem;
  const bad = await chooseDesktopArena2({ bridge: fakeDesktop(arena2, { chooseResult: { ok: false, reason: 'invalid', problem } }).bridge });
  assert.match(bad.problem, /No Daggerfall game files/);
  assert.equal((await chooseDesktopArena2({ bridge: null })).problem, 'The desktop folder picker is not available.');
  const throwing = { isDesktop: true, arena2: { manifest() {}, read() {}, choose: async () => { throw new Error('x'); } } };
  assert.equal((await chooseDesktopArena2({ bridge: throwing })).problem, 'Could not open the folder picker.');
});

test('client hook: desktop data is tried first and the browser paths are untouched', () => {
  const main = readFileSync(fileURLToPath(new URL('../client/main.js', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
  assert.match(main, /import \{ desktopBridge, discoverDesktopArena2, chooseDesktopArena2 \} from '\.\/lib\/desktop-bridge\.js';/);
  assert.match(main, /discoverDesktopData\(\)\.then\(discoverInstalledData\)\.then\(restoreSavedData\);/);
  assert.match(main, /async function discoverDesktopData\(\) \{\n  if \(!desktop\) return;/, 'a browser returns before touching any state');
  assert.match(main, /async function pickFolder\(\) \{\n  if \(desktop\) return pickDesktopFolder\(\);\n  if \(!canPickDir\) return ui\.dataInput\.click\(\);/);
  // The bridge module itself has no side effects at import time and never touches the network.
  const lib = readFileSync(fileURLToPath(new URL('../client/lib/desktop-bridge.js', import.meta.url)), 'utf8');
  assert.doesNotMatch(lib, /\bfetch\(|XMLHttpRequest|WebSocket|localStorage|indexedDB|document\./);
});
