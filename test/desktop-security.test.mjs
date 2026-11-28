// Desktop client: trust decisions (desktop/src/policy.js), the preload bridge surface
// (desktop/src/preload.cjs, run here against a fake `electron`), and the window's hardening
// settings and packaging rules checked from source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { classifySender, isPermissionAllowed, isReadRequest, isFullscreenShortcut, shellShortcut, GAME_PERMISSIONS } from '../desktop/src/policy.js';

const DESKTOP = fileURLToPath(new URL('../desktop/', import.meta.url));
const read = (rel) => readFileSync(join(DESKTOP, rel), 'utf8').replace(/\r\n/g, '\n');
const MAIN = read('src/main.js');
const PRELOAD = read('src/preload.cjs');

// ------------------------------------------------------------------------------ IPC callers

const trust = { appUrl: 'file:///opt/Daggerfall%20World/resources/app.asar/renderer/', origin: 'https://daggerfall.world' };
const frame = (url, over = {}) => ({ url, isMainFrame: true, isGameWindow: true, ...over });

test('bundled pages are "app", the selected server is "game", everything else gets nothing', () => {
  assert.equal(classifySender(frame('file:///opt/Daggerfall%20World/resources/app.asar/renderer/launcher.html'), trust), 'app');
  assert.equal(classifySender(frame('file:///opt/Daggerfall%20World/resources/app.asar/renderer/offline.html?reason=x&server=y'), trust), 'app');
  assert.equal(classifySender(frame('https://daggerfall.world/play.html'), trust), 'game');
  assert.equal(classifySender(frame('https://daggerfall.world/play.html?guest#x'), trust), 'game');
  for (const url of [
    'https://evil.test/play.html', 'http://daggerfall.world/play.html', 'https://daggerfall.world.evil.test/', 'https://daggerfall.world:444/',
    'file:///etc/passwd', 'file:///opt/Daggerfall%20World/resources/app.asar/renderer/../src/main.js',
    'file:///opt/Daggerfall%20World/resources/app.asar/renderer/sub/launcher.html', 'file:///opt/Daggerfall%20World/resources/app.asar/rendererX/launcher.html',
    'file://evil.test/opt/Daggerfall%20World/resources/app.asar/renderer/launcher.html',
    'about:blank', 'data:text/html,x', 'javascript:1', 'blob:https://daggerfall.world/1', '', null, undefined,
  ]) assert.equal(classifySender(frame(url), trust), null, String(url));
});

test('sub-frames and other windows are never trusted, whatever their URL', () => {
  for (const url of ['https://daggerfall.world/play.html', 'file:///opt/Daggerfall%20World/resources/app.asar/renderer/launcher.html']) {
    assert.equal(classifySender(frame(url, { isMainFrame: false }), trust), null);
    assert.equal(classifySender(frame(url, { isGameWindow: false }), trust), null);
  }
  assert.equal(classifySender(null, trust), null);
  assert.equal(classifySender(frame('https://daggerfall.world/'), {}), null);
});

test('a remote page can never be classified as the launcher', () => {
  // The launcher-only channels (server, folder choice, quit) require 'app'.
  const remote = ['https://daggerfall.world/renderer/launcher.html', 'https://daggerfall.world/opt/Daggerfall%20World/resources/app.asar/renderer/launcher.html'];
  for (const url of remote) assert.equal(classifySender(frame(url), trust), 'game');
  assert.equal(classifySender(frame('https://evil.test/renderer/launcher.html'), trust), null);
});

test('permissions: the game set, for the selected server only', () => {
  const o = 'https://daggerfall.world';
  for (const p of ['pointerLock', 'fullscreen']) assert.ok(isPermissionAllowed(p, 'https://daggerfall.world/play.html', o), p);
  for (const p of ['media', 'geolocation', 'notifications', 'midi', 'midiSysex', 'openExternal', 'display-capture', 'clipboard-read', 'hid', 'serial', 'usb', 'unknown', '', undefined]) {
    assert.equal(isPermissionAllowed(p, 'https://daggerfall.world/play.html', o), false, String(p));
  }
  for (const p of GAME_PERMISSIONS) {
    assert.equal(isPermissionAllowed(p, 'https://evil.test/', o), false);
    assert.equal(isPermissionAllowed(p, 'file:///x/launcher.html', o), false);
    assert.equal(isPermissionAllowed(p, '', o), false);
  }
});

test('read requests are shape-checked before they reach the file system', () => {
  assert.ok(isReadRequest('MAPS.BSA', 0, 10));
  assert.ok(isReadRequest('MAPS.BSA', 5, 5));
  for (const args of [['MAPS.BSA', -1, 2], ['MAPS.BSA', 3, 2], ['MAPS.BSA', 0, 1.5], ['MAPS.BSA', '0', 2], ['', 0, 1], [null, 0, 1], [{}, 0, 1], ['x'.repeat(64), 0, 1], ['MAPS.BSA', 0, NaN], ['MAPS.BSA']]) {
    assert.equal(isReadRequest(...args), false, JSON.stringify(args));
  }
});

test('fullscreen and shell shortcuts', () => {
  const key = (over) => ({ type: 'keyDown', key: '', control: false, alt: false, meta: false, shift: false, isAutoRepeat: false, ...over });
  assert.ok(isFullscreenShortcut(key({ key: 'F11' })));
  assert.ok(isFullscreenShortcut(key({ key: 'Enter', alt: true })));
  assert.equal(isFullscreenShortcut(key({ key: 'Enter' })), false, 'plain Enter is chat');
  assert.equal(isFullscreenShortcut(key({ key: 'Enter', alt: true, control: true })), false);
  assert.equal(isFullscreenShortcut(key({ key: 'F11', type: 'keyUp' })), false);
  assert.equal(isFullscreenShortcut(key({ key: 'F11', isAutoRepeat: true })), false, 'holding the key toggles once');
  assert.equal(isFullscreenShortcut(key({ key: 'F10' })), false, 'F10 belongs to the game');
  assert.equal(isFullscreenShortcut(null), false);

  assert.equal(shellShortcut(key({ key: ',', control: true }), 'linux'), 'launcher');
  assert.equal(shellShortcut(key({ key: ',', meta: true }), 'darwin'), 'launcher');
  assert.equal(shellShortcut(key({ key: ',', control: true }), 'darwin'), null);
  assert.equal(shellShortcut(key({ key: 'R', control: true, shift: true }), 'win32'), 'reload');
  assert.equal(shellShortcut(key({ key: 'r', control: true }), 'win32'), null, 'Ctrl+R stays a game key');
  assert.equal(shellShortcut(key({ key: 'w', control: true }), 'linux'), null, 'Ctrl+W never closes the game');
  assert.equal(shellShortcut(key({ key: ',' }), 'linux'), null);
});

// ---------------------------------------------------------------------------- preload bridge

function runPreload({ protocol }) {
  const exposed = {};
  const calls = [];
  const electron = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } },
    ipcRenderer: {
      invoke: (channel, ...args) => { calls.push([channel, ...args]); return Promise.resolve('ok'); },
      send: () => { throw new Error('preload must not use ipcRenderer.send'); },
      sendSync: () => { throw new Error('preload must not use ipcRenderer.sendSync'); },
      on: () => { throw new Error('preload must not subscribe to channels'); },
    },
  };
  const sandbox = {
    require: (id) => {
      if (id !== 'electron') throw new Error(`preload required "${id}" (unavailable in a sandboxed renderer)`);
      return electron;
    },
    process: { argv: ['electron', '--dfw-version=9.9.9'], platform: 'linux' },
    location: { protocol },
  };
  vm.runInNewContext(PRELOAD, sandbox, { filename: 'preload.cjs' });
  return { exposed, calls };
}

function leaves(obj, path = []) {
  return Object.entries(obj).flatMap(([k, v]) => (v && typeof v === 'object' ? leaves(v, [...path, k]) : [[[...path, k].join('.'), v]]));
}

test('preload: a remote page gets only the small game surface', () => {
  const { exposed } = runPreload({ protocol: 'https:' });
  assert.deepEqual(Object.keys(exposed), ['dfwDesktop'], 'no launcher API outside bundled pages');
  const names = leaves(exposed.dfwDesktop).map(([k]) => k).sort();
  assert.deepEqual(names, ['arena2.choose', 'arena2.manifest', 'arena2.read', 'isDesktop', 'openLauncher', 'platform', 'toggleFullscreen', 'version']);
  assert.equal(exposed.dfwDesktop.isDesktop, true);
  assert.equal(exposed.dfwDesktop.version, '9.9.9');
  assert.ok(Object.isFrozen(exposed.dfwDesktop) && Object.isFrozen(exposed.dfwDesktop.arena2));
});

test('preload: bundled pages also get the launcher surface', () => {
  const { exposed } = runPreload({ protocol: 'file:' });
  assert.deepEqual(Object.keys(exposed).sort(), ['dfwDesktop', 'dfwLauncher']);
  assert.ok(Object.isFrozen(exposed.dfwLauncher));
  assert.ok(leaves(exposed.dfwLauncher).every(([, v]) => typeof v === 'function'));
});

test('preload: never hands out ipcRenderer, Node, or a generic channel', () => {
  for (const protocol of ['https:', 'file:']) {
    const { exposed } = runPreload({ protocol });
    for (const api of Object.values(exposed)) {
      for (const [name, value] of leaves(api)) {
        assert.ok(['function', 'string', 'boolean'].includes(typeof value), `${name} is a ${typeof value}`);
        assert.doesNotMatch(name, /ipc|invoke|send|require|process|fs|exec|eval|path$/i, name);
      }
    }
  }
  assert.doesNotMatch(PRELOAD, /require\((?!'electron'\))/, 'preload requires nothing but electron');
  assert.doesNotMatch(PRELOAD, /\beval\b|new Function|child_process|node:fs|executeJavaScript/);
});

test('preload: channels are fixed and arguments are coerced to primitives', async () => {
  const { exposed, calls } = runPreload({ protocol: 'file:' });
  const d = exposed.dfwDesktop;
  await d.arena2.read('MAPS.BSA', 4, 8);
  await d.arena2.read({ toString: () => '../../etc/passwd' }, '0', { valueOf: () => 9 });
  await d.arena2.read('X.BSA', NaN, Infinity);
  await d.arena2.manifest('ignored', { extra: true });
  await d.arena2.choose('/etc');
  await exposed.dfwLauncher.setServer(['custom'], { href: 'https://evil.test' });
  await exposed.dfwLauncher.setOption('startFullscreen', 'true');
  await exposed.dfwLauncher.setOption('startFullscreen', true);
  await exposed.dfwLauncher.useArena2({ path: '/etc' });
  await exposed.dfwLauncher.openExternal(42);
  await exposed.dfwLauncher.checkUpdate('ignored');
  await exposed.dfwLauncher.openUpdate({ href: 'https://evil.test' });
  assert.deepEqual(calls, [
    ['dfw:arena2:read', 'MAPS.BSA', 4, 8],
    ['dfw:arena2:read', '', -1, -1],
    ['dfw:arena2:read', 'X.BSA', -1, -1],
    ['dfw:arena2:manifest'],
    ['dfw:arena2:choose'],
    ['dfw:launcher:set-server', '', ''],
    ['dfw:launcher:set-option', 'startFullscreen', false],
    ['dfw:launcher:set-option', 'startFullscreen', true],
    ['dfw:launcher:use-arena2', ''],
    ['dfw:launcher:open-external', ''],
    ['dfw:launcher:check-update'],
    ['dfw:launcher:open-update', ''],
  ]);
  assert.ok(calls.every(([channel]) => /^dfw:(arena2|shell|launcher):[a-z0-9-]+$/.test(channel)));
});

test('every channel the preload calls is registered in the main process, with a caller check', () => {
  const used = [...PRELOAD.matchAll(/call\('(dfw:[a-z0-9:-]+)'/g)].map((m) => m[1]).sort();
  const registered = [...MAIN.matchAll(/handle\('(dfw:[a-z0-9:-]+)',\s*(BOTH|APP),/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(registered.map(([c]) => c).sort(), used);
  for (const [channel, kinds] of registered) {
    if (channel.startsWith('dfw:launcher:')) assert.equal(kinds, 'APP', `${channel} must be launcher-only`);
  }
  // ipcMain is only ever reached through handle(), which checks the calling frame first.
  assert.equal((MAIN.match(/ipcMain\./g) ?? []).length, 1);
  assert.match(MAIN, /if \(!kinds\.includes\(senderKind\(event\)\)\) throw new Error/);
});

// ------------------------------------------------------------------------- window hardening

test('the window is sandboxed and isolated', () => {
  for (const setting of [
    /contextIsolation: true/, /nodeIntegration: false/, /sandbox: true/, /webSecurity: true/, /webviewTag: false/,
    /allowRunningInsecureContent: false/, /nodeIntegrationInWorker: false/, /nodeIntegrationInSubFrames: false/,
  ]) assert.match(MAIN, setting);
  assert.doesNotMatch(MAIN, /contextIsolation: false|nodeIntegration: true|sandbox: false|webSecurity: false|enableRemoteModule|@electron\/remote/);
  assert.doesNotMatch(MAIN, /executeJavaScript|insertCSS|ignore-certificate-errors|allow-insecure-localhost|disable-web-security|no-sandbox/);
});

test('navigation, popups, webviews, permissions and the single-instance lock are wired', () => {
  for (const hook of [
    /wc\.on\('will-navigate'/, /wc\.on\('will-redirect'/, /setWindowOpenHandler/, /action: 'deny'/, /will-attach-webview/,
    /setPermissionRequestHandler/, /setPermissionCheckHandler/, /setDevicePermissionHandler/,
    /requestSingleInstanceLock\(\)/, /app\.on\('second-instance'/, /persist:daggerfallworld/, /did-fail-load/,
  ]) assert.match(MAIN, hook);
  // External links go through one validated helper and nowhere else.
  assert.equal((MAIN.match(/shell\.openExternal\(/g) ?? []).length, 1);
  assert.match(MAIN, /if \(!isSafeExternalUrl\(url\)\) return;/);
  assert.doesNotMatch(MAIN, /shell\.openPath|shell\.showItemInFolder/);
});

test('nothing is logged: no cookies, tokens or paths reach the console', () => {
  for (const rel of ['src/main.js', 'src/preload.cjs', 'src/arena2.js', 'src/config.js', 'src/servers.js', 'src/policy.js', 'src/updater.js']) {
    assert.doesNotMatch(read(rel), /console\.(log|info|warn|error|debug)/, rel);
  }
  // The test-only folder, link and update-feed stubs are honoured by unpackaged runs only.
  assert.match(MAIN, /const stub = isDev \? process\.env\.DFW_DESKTOP_TEST_PICK : ''/);
  assert.match(MAIN, /if \(isDev && process\.env\.DFW_DESKTOP_TEST_EXTERNAL\)/);
  assert.match(MAIN, /const testUpdateUrl = isDev \? process\.env\.DFW_DESKTOP_TEST_UPDATE_URL : ''/);
});

test('bundled pages carry a strict content security policy and no inline code', () => {
  for (const page of ['renderer/launcher.html', 'renderer/offline.html']) {
    const html = read(page);
    assert.match(html, /Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'/, page);
    assert.doesNotMatch(html, /unsafe-inline|unsafe-eval|(src|href)="(https?:)?\/\//, page);
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)[^>]*>|\son[a-z]+=|style="/i, page);
  }
  for (const script of ['renderer/launcher.js', 'renderer/offline.js']) {
    assert.doesNotMatch(read(script), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(/, script);
  }
});

// --------------------------------------------------------------------------------- packaging

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

test('packaging: Windows, macOS and Linux targets, and only the app\'s own files', () => {
  const pkg = JSON.parse(read('package.json'));
  const targets = (os) => pkg.build[os].target.map((t) => t.target).sort();
  assert.deepEqual(targets('win'), ['nsis', 'portable']);
  assert.deepEqual(targets('mac'), ['dmg', 'zip']);
  assert.deepEqual(targets('linux'), ['AppImage', 'deb', 'tar.gz']);
  assert.deepEqual(pkg.build.files, ['package.json', 'src/**/*', 'renderer/**/*', 'build/icon.png']);
  assert.equal(pkg.build.publish, null, 'building never uploads anything');
  assert.equal(pkg.main, 'src/main.js');
  assert.equal(pkg.dependencies, undefined, 'the app ships no third-party runtime code');
});

test('packaging: no game data anywhere in the desktop sources', () => {
  const GAME_DATA = /\.(bsa|rdb|rmb|rdi|qbn|qrc|vid|snd|hmi|cif|rci|img|cfa|pak|col|pal|flc|cel|gfx|sav|woo|bss)$/i;
  const files = walk(DESKTOP);
  assert.ok(files.length > 10);
  assert.deepEqual(files.filter((f) => GAME_DATA.test(f) || /^(texture|arch3d|maps|blocks)\./i.test(f.split(/[\\/]/).pop())), []);
  const total = files.reduce((n, f) => n + statSync(f).size, 0);
  assert.ok(total < 2 * 1024 * 1024, `desktop sources stay small (${total} bytes)`);
});

test('CI: one workflow builds and tests all three platforms and only publishes from push/dispatch', () => {
  const yml = readFileSync(join(DESKTOP, '..', '.github', 'workflows', 'desktop.yml'), 'utf8').replace(/\r\n/g, '\n');
  for (const os of ['ubuntu-latest', 'windows-latest', 'macos-latest']) assert.match(yml, new RegExp(os));
  assert.match(yml, /npm test/);
  assert.match(yml, /upload-artifact/);
  assert.match(yml, /download-artifact/);
  assert.match(yml, /\npermissions:\n\s+contents: read/);
  assert.match(yml, /persist-credentials: false/);
  assert.match(yml, /if:\s*github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'/);
  assert.doesNotMatch(yml, /pull_request_target|secrets\.|--publish (always|onTag)/);
  for (const uses of yml.matchAll(/uses:\s*(\S+)/g)) assert.match(uses[1], /@[0-9a-f]{40}$/, `${uses[1]} is pinned to a commit`);
});
