// Desktop client: settings persistence (desktop/src/config.js). Temp directories only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, statSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfigStore, sanitizeConfig, DEFAULT_CONFIG, CONFIG_FILE } from '../desktop/src/config.js';

function withDir(fn) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'dfw-desktop-config-')));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const ABS = process.platform === 'win32' ? 'C:\\Games\\Daggerfall\\ARENA2' : '/games/Daggerfall/ARENA2';

test('first run uses defaults: official server, no folder, straight to the game', () => withDir((dir) => {
  const cfg = createConfigStore({ dir }).load();
  assert.deepEqual(cfg, structuredClone(DEFAULT_CONFIG));
  assert.deepEqual(cfg.server, { mode: 'official', customUrl: '' });
  assert.equal(cfg.arena2Dir, null);
  assert.equal(cfg.hardwareAcceleration, true);
}));

test('settings survive a restart', () => withDir((dir) => {
  const a = createConfigStore({ dir: join(dir, 'nested', 'user-data') }); // created on first save
  a.update({ server: { mode: 'custom', customUrl: 'https://play.example.org/play.html' }, arena2Dir: ABS, startFullscreen: true });
  a.update({ window: { width: 1600, height: 900, x: 40, y: 60 } });

  const b = createConfigStore({ dir: join(dir, 'nested', 'user-data') }).load();
  assert.deepEqual(b.server, { mode: 'custom', customUrl: 'https://play.example.org' });
  assert.equal(b.arena2Dir, ABS);
  assert.equal(b.startFullscreen, true);
  assert.deepEqual(b.window, { width: 1600, height: 900, x: 40, y: 60, maximized: false });
}));

test('switching server keeps the remembered custom address and the ARENA2 folder', () => withDir((dir) => {
  const s = createConfigStore({ dir });
  s.update({ server: { mode: 'custom', customUrl: 'http://127.0.0.1:9000' }, arena2Dir: ABS });
  const next = s.update({ server: { mode: 'local' } });
  assert.deepEqual(next.server, { mode: 'local', customUrl: 'http://127.0.0.1:9000' });
  assert.equal(next.arena2Dir, ABS);
  assert.equal(s.update({ arena2Dir: null }).arena2Dir, null);
}));

test('the file is written atomically, privately, and leaves no temp files', () => withDir((dir) => {
  const s = createConfigStore({ dir });
  s.update({ startFullscreen: true });
  assert.deepEqual(readdirSync(dir), [CONFIG_FILE]);
  assert.equal(JSON.parse(readFileSync(s.path, 'utf8')).startFullscreen, true);
  if (process.platform !== 'win32') assert.equal(statSync(s.path).mode & 0o077, 0, 'not readable by other users');
}));

test('a damaged or hostile config file can only produce a valid config', () => withDir((dir) => {
  const path = join(dir, CONFIG_FILE);
  for (const text of ['', '{ not json', 'null', '[]', '"string"', '42']) {
    writeFileSync(path, text);
    assert.deepEqual(createConfigStore({ dir }).load(), structuredClone(DEFAULT_CONFIG), JSON.stringify(text));
  }
  writeFileSync(path, JSON.stringify({
    server: { mode: 'custom', customUrl: 'javascript:alert(1)' },
    arena2Dir: '../../etc',
    startFullscreen: 'yes',
    hardwareAcceleration: 0,
    window: { width: 5, height: 1e9, x: 'left', y: null, maximized: 'true' },
    __proto__: { polluted: true },
    extra: { nodeIntegration: true },
  }));
  const cfg = createConfigStore({ dir }).load();
  assert.deepEqual(cfg, structuredClone(DEFAULT_CONFIG));
  assert.equal(Object.hasOwn(cfg, 'extra'), false);
  assert.equal({}.polluted, undefined);
}));

test('sanitizeConfig validates each field on its own', () => {
  assert.equal(sanitizeConfig({ arena2Dir: `${ABS}\0x` }).arena2Dir, null);
  assert.equal(sanitizeConfig({ arena2Dir: 'relative/ARENA2' }).arena2Dir, null);
  assert.equal(sanitizeConfig({ arena2Dir: ABS }).arena2Dir, ABS);
  assert.deepEqual(sanitizeConfig({ server: { mode: 'custom', customUrl: 'file:///etc/passwd' } }).server, { mode: 'official', customUrl: '' });
  assert.deepEqual(sanitizeConfig({ server: { mode: 'local', customUrl: 'https://a.example' } }).server, { mode: 'local', customUrl: 'https://a.example' });
  assert.equal(sanitizeConfig({ window: { width: 1920, height: 1080 } }).window.width, 1920);
  assert.equal(sanitizeConfig({ window: { width: 100 } }).window.width, DEFAULT_CONFIG.window.width);
});

test('get() returns a copy and the store refuses a relative directory', () => withDir((dir) => {
  const s = createConfigStore({ dir });
  const copy = s.get();
  copy.server.mode = 'local';
  assert.equal(s.get().server.mode, 'official');
  assert.throws(() => createConfigStore({ dir: 'relative' }), TypeError);
}));

test('no credentials or tokens are ever part of the config schema', () => {
  const keys = JSON.stringify(sanitizeConfig({ token: 'x', password: 'y', cookie: 'z', session: 's' }));
  assert.doesNotMatch(keys, /token|password|cookie|session/i);
});
