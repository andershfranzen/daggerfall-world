// End-to-end: the real desktop app (Electron, unpackaged) against the real game server on a
// random port, with all state in a temp directory. Opt-in, because it opens a window:
//   cd desktop && npm test            (wraps it in xvfb-run on Linux)
// Skipped by the root `npm test`, and wherever desktop/node_modules is not installed.
// Fixture data only: synthetic files named like Daggerfall archives, never real game content.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { DESKTOP_DIR, fixtureBytes, launchApp, loadToolchain, makeArena2Fixture, makeTempRoot, startFixtureServer } from '../desktop/scripts/harness.mjs';

const tools = loadToolchain();
const skip = !process.env.DFW_DESKTOP_E2E
  ? 'set DFW_DESKTOP_E2E=1 (or run "npm test" in desktop/) to run the Electron end-to-end test'
  : !tools ? 'desktop/node_modules is not installed' : false;

let temp, server, fixture, userData, app, page;
const readConfig = () => JSON.parse(readFileSync(join(userData, 'config.json'), 'utf8'));
const isFullScreen = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen());

// Native key presses. Playwright's own keyboard injects at the page level and would bypass the
// window-level shortcut handling (before-input-event) that this is meant to exercise.
async function pressNative(keyCode, modifiers = []) {
  await app.evaluate(({ BrowserWindow }, key) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    wc.sendInputEvent({ type: 'keyDown', ...key });
    wc.sendInputEvent({ type: 'keyUp', ...key });
  }, { keyCode, modifiers });
  await page.waitForTimeout(700);
}

async function closedPort() {
  const s = createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

async function start(env = {}) {
  ({ app, page } = await launchApp({ userData, pick: fixture.install, env }));
}

before(async () => {
  if (skip) return;
  temp = makeTempRoot('dfw-desktop-e2e-');
  try {
    userData = join(temp.root, 'user-data');
    fixture = makeArena2Fixture(temp.root);
    server = await startFixtureServer(temp.root);
    await start();
  } catch (err) {
    await server?.close().catch(() => {});
    temp.cleanup();
    throw err;
  }
});

after(async () => {
  if (skip) return;
  try {
    await app?.close().catch(() => {});
    await server?.close().catch(() => {});
  } finally {
    temp?.cleanup();
  }
});

test('first run opens the launcher on the official server with no folder chosen', { skip }, async () => {
  await page.waitForSelector('#play');
  assert.match(page.url(), /^file:.*\/renderer\/launcher\.html$/);
  await page.waitForFunction(() => document.querySelector('#version').textContent.startsWith('v'));
  assert.equal(await page.isChecked('input[name="server"][value="official"]'), true);
  assert.equal(await page.textContent('#official-origin'), 'daggerfall.world');
  assert.equal(await page.textContent('#local-origin'), '127.0.0.1:8080');
  assert.match(await page.textContent('#arena2-status'), /No ARENA2 folder chosen yet|Found/);
  assert.equal(await page.title(), 'Daggerfall World');
});

test('bundled pages are sandboxed: no Node, no ipcRenderer, frozen bridge', { skip }, async () => {
  const seen = await page.evaluate(() => ({
    require: typeof require, process: typeof process, module: typeof module, buffer: typeof Buffer, ipc: typeof ipcRenderer,
    electron: typeof window.electron,
    launcher: Object.keys(window.dfwLauncher).sort(),
    desktop: Object.keys(window.dfwDesktop).sort(),
    frozen: Object.isFrozen(window.dfwDesktop) && Object.isFrozen(window.dfwDesktop.arena2) && Object.isFrozen(window.dfwLauncher),
  }));
  assert.deepEqual([seen.require, seen.process, seen.module, seen.buffer, seen.ipc, seen.electron], Array(6).fill('undefined'));
  assert.deepEqual(seen.desktop, ['arena2', 'isDesktop', 'openLauncher', 'platform', 'toggleFullscreen', 'version']);
  assert.ok(seen.launcher.includes('setServer') && seen.launcher.includes('chooseArena2'));
  assert.equal(seen.frozen, true);
  const prefs = await app.evaluate(({ BrowserWindow }) => {
    const p = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
    return { contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, sandbox: p.sandbox, webSecurity: p.webSecurity, webviewTag: p.webviewTag };
  });
  assert.deepEqual(prefs, { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, webviewTag: false });
});

test('custom server addresses are validated before anything is saved', { skip }, async () => {
  await page.check('input[name="server"][value="custom"]', { force: true });
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.org', 'https://user:pw@example.org']) {
    await page.fill('#custom-url', bad);
    await page.click('#custom-save');
    await page.waitForFunction(() => document.querySelector('#server-note').dataset.state === 'error');
    assert.match(await page.textContent('#server-note'), /http|password|valid/i, bad);
    await page.fill('#custom-url', ''); // typing clears the message
  }
  assert.equal(existsSync(join(userData, 'config.json')) ? readConfig().server.mode : 'official', 'official');

  await page.fill('#custom-url', `${server.origin}/play.html?x=1`);
  await page.click('#custom-save');
  await page.waitForFunction((o) => document.querySelector('#custom-url').value === o, server.origin);
  assert.deepEqual(readConfig().server, { mode: 'custom', customUrl: server.origin });
});

test('a folder without game files is refused; a real ARENA2 is validated and remembered', { skip }, async () => {
  const invalid = await page.evaluate((dir) => window.dfwLauncher.useArena2(dir), join(temp.root, 'site'));
  assert.equal(invalid.ok, false);
  assert.match(invalid.problem, /No Daggerfall game files/);
  assert.equal(readConfig().arena2Dir, null);

  await page.click('#arena2-choose'); // the native picker is answered with the install folder
  await page.waitForFunction(() => document.querySelector('#arena2-status').dataset.state === 'ready');
  assert.match(await page.textContent('#arena2-status'), /5 game files found/);
  assert.equal(await page.textContent('#arena2-path'), fixture.arena2);
  assert.equal(readConfig().arena2Dir, fixture.arena2, 'the ARENA2 folder inside the install is what gets saved');
});

test('Play loads the game from the selected server and the world data loads with no prompt', { skip }, async () => {
  await page.click('#play');
  await page.waitForURL(`${server.origin}/play`);
  await page.waitForFunction(() => document.querySelector('#data-drop')?.dataset.source === 'desktop', null, { timeout: 30000 });
  assert.equal(await page.getAttribute('#data-drop', 'data-state'), 'ready');
  assert.match(await page.textContent('#data-status'), /5 files from the ARENA2 folder saved in the desktop app/);
  assert.equal(await page.isHidden('#data-field'), true, 'the complete game-data picker hides when desktop files are ready');
  assert.match(await page.evaluate(() => navigator.userAgent), /DaggerfallWorldDesktop\/\d/);
  await page.evaluate(() => { document.cookie = 'dfw_e2e=kept; max-age=3600; path=/'; localStorage.setItem('dfw.e2e', 'kept'); });
});

test('the game page gets the read-only bridge, never the launcher API or Node', { skip }, async () => {
  const seen = await page.evaluate(() => ({
    launcher: typeof window.dfwLauncher, require: typeof require, process: typeof process,
    desktop: Object.keys(window.dfwDesktop).sort(), isDesktop: window.dfwDesktop.isDesktop,
  }));
  assert.deepEqual(seen, { launcher: 'undefined', require: 'undefined', process: 'undefined', desktop: ['arena2', 'isDesktop', 'openLauncher', 'platform', 'toggleFullscreen', 'version'], isDesktop: true });

  const m = await page.evaluate(() => window.dfwDesktop.arena2.manifest());
  assert.equal(m.ok, true);
  assert.equal(m.dir, 'ARENA2');
  assert.deepEqual(m.files.map((f) => f.name), ['ARCH3D.BSA', 'ART_PAL.COL', 'BLOCKS.BSA', 'MAPS.BSA', 'TEXTURE.000']);
  assert.equal(JSON.stringify(m).includes(temp.root), false, 'the page never learns where the folder is');

  const got = await page.evaluate(async () => {
    const u8 = await window.dfwDesktop.arena2.read('ARCH3D.BSA', 100, 132);
    return { type: u8.constructor.name, bytes: [...u8] };
  });
  assert.equal(got.type, 'Uint8Array');
  assert.deepEqual(got.bytes, [...fixtureBytes(5000, 1).subarray(100, 132)]);
});

test('the bridge refuses path traversal and files outside the folder', { skip }, async () => {
  const attempts = ['../SECRET.TXT', '..\\SECRET.TXT', 'SECRET.TXT', join(fixture.install, 'SECRET.TXT'), '/etc/passwd', 'ARENA2/../SECRET.TXT', '%2e%2e/SECRET.TXT', 'ARCH3D.BSA/../../SECRET.TXT', '', 'config.json'];
  const results = await page.evaluate(async (names) => {
    const out = [];
    for (const name of names) {
      try {
        const data = await window.dfwDesktop.arena2.read(name, 0, 8);
        out.push(`READ ${data.byteLength}`);
      } catch (err) {
        out.push('refused');
      }
    }
    for (const range of [[-1, 4], [4, 2], [0, 1e12], [0.5, 2]]) {
      try {
        await window.dfwDesktop.arena2.read('ARCH3D.BSA', ...range);
        out.push('READ');
      } catch {
        out.push('refused');
      }
    }
    return out;
  }, attempts);
  assert.deepEqual(results, Array(attempts.length + 4).fill('refused'));
});

test('a sub-frame, even same-origin, cannot call the bridge', { skip }, async () => {
  const result = await page.evaluate(() => new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.src = '/play.html';
    frame.hidden = true;
    frame.onload = async () => {
      try {
        const api = frame.contentWindow.dfwDesktop;
        if (!api) return resolve('no bridge in frame');
        const m = await api.arena2.manifest();
        resolve(`LEAK ${JSON.stringify(m).slice(0, 80)}`);
      } catch (err) {
        resolve('refused');
      } finally {
        frame.remove();
      }
    };
    document.body.append(frame);
  }));
  assert.match(result, /^(refused|no bridge in frame)$/);
});

test('navigation guard: other origins never load in the window; https links go to the browser', { skip }, async () => {
  const before = page.url();
  await page.evaluate(() => { window.open('https://example.org/help', '_blank', 'noopener'); });
  await page.evaluate(() => { window.open('file:///etc/passwd'); window.open('javascript:alert(1)'); window.open('http://example.org/insecure'); });
  await page.evaluate(() => { const a = document.createElement('a'); a.href = 'https://example.net/away'; document.body.append(a); a.click(); a.remove(); });
  await page.waitForTimeout(500);
  assert.equal(page.url(), before, 'the window stayed on the game');
  assert.equal((await app.windows()).length, 1, 'no popup window was created');
  const opened = await app.evaluate(() => globalThis.__dfwExternal ?? []);
  assert.deepEqual(opened, ['https://example.org/help', 'https://example.net/away']);

  await page.evaluate(() => { location.href = '/play.html?same-origin=1'; });
  await page.waitForURL(`${server.origin}/play?same-origin=1`);
  await page.waitForFunction(() => document.querySelector('#data-drop')?.dataset.source === 'desktop', null, { timeout: 30000 });
});

test('WebGL2 is available and pointer lock is granted to the game view', { skip }, async () => {
  assert.equal(await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2')), true);
  // Pointer lock needs a real user gesture: click, then ask from the click handler.
  await page.evaluate(() => {
    window.__lock = 'pending';
    document.addEventListener('pointerlockchange', () => { window.__lock = document.pointerLockElement ? 'locked' : 'released'; });
    document.addEventListener('pointerlockerror', () => { window.__lock = 'error'; });
    const target = document.createElement('div');
    target.id = 'e2e-lock';
    target.style.cssText = 'position:fixed;inset:0;z-index:99999';
    target.addEventListener('click', () => target.requestPointerLock());
    document.body.append(target);
  });
  await page.mouse.click(300, 300);
  await page.waitForFunction(() => window.__lock !== 'pending', null, { timeout: 5000 }).catch(() => {});
  const lock = await page.evaluate(() => { document.exitPointerLock(); document.getElementById('e2e-lock').remove(); return window.__lock; });
  assert.equal(lock, 'locked');
  const denied = await page.evaluate(() => navigator.permissions.query({ name: 'geolocation' }).then((p) => p.state, () => 'denied'));
  assert.notEqual(denied, 'granted');
});

test('F11 and Alt+Enter toggle fullscreen', { skip }, async () => {
  assert.equal(await isFullScreen(), false);
  await pressNative('F11');
  assert.equal(await isFullScreen(), true);
  await pressNative('Enter', ['alt']);
  assert.equal(await isFullScreen(), false);
  await page.evaluate(() => window.dfwDesktop.toggleFullscreen());
  await page.waitForTimeout(700);
  assert.equal(await isFullScreen(), true);
  await pressNative('F11');
  assert.equal(await isFullScreen(), false);
  assert.equal(new URL(page.url()).pathname, '/play', 'the game kept running throughout');
});

test('an unreachable server shows the connection-error screen with Retry and Switch Server', { skip }, async () => {
  await pressNative(',', [process.platform === 'darwin' ? 'meta' : 'control']); // back to the launcher
  await page.waitForSelector('#custom-url');
  const dead = `http://127.0.0.1:${await closedPort()}`;
  await page.fill('#custom-url', dead);
  await page.click('#custom-save');
  await page.waitForFunction((o) => document.querySelector('#custom-url').value === o, dead);
  await page.click('#play');

  await page.waitForSelector('body[data-page="offline"] #retry');
  assert.equal(await page.textContent('#server'), dead);
  assert.match(await page.textContent('h1'), /Cannot reach the server/);
  assert.match(await page.textContent('#reason'), /ERR_CONNECTION_REFUSED/);
  assert.equal(await page.evaluate(() => typeof window.dfwDesktop.arena2.manifest), 'function');

  await page.click('#retry'); // still down: back on the same screen
  await page.waitForSelector('body[data-page="offline"] #retry:not([disabled])');

  await page.click('#switch');
  await page.waitForSelector('#custom-url');
  assert.equal(await page.isChecked('input[name="server"][value="custom"]'), true);
  await page.fill('#custom-url', server.origin);
  await page.click('#custom-save');
  await page.waitForFunction((o) => document.querySelector('#custom-url').value === o, server.origin);
});

test('a server without the game page is reported, not shown as a blank window', { skip }, async () => {
  const { createServer: http } = await import('node:http');
  const bare = http((_req, res) => { res.statusCode = 404; res.end('nothing here'); });
  await new Promise((r) => bare.listen(0, '127.0.0.1', r));
  try {
    const origin = `http://127.0.0.1:${bare.address().port}`;
    await page.evaluate((o) => window.dfwLauncher.setServer('custom', o), origin);
    await page.evaluate(() => { window.dfwLauncher.play(); });
    await page.waitForSelector('body[data-page="offline"] #retry');
    assert.match(await page.textContent('#reason'), /HTTP 404/);
    assert.match(await page.textContent('#explain'), /game page is not available/);
    await page.click('#switch');
    await page.waitForSelector('#custom-url');
    await page.evaluate((o) => window.dfwLauncher.setServer('custom', o), server.origin);
  } finally {
    await new Promise((r) => bare.close(r));
  }
});

test('single-instance lock: a second launch exits and leaves the first window running', { skip }, async () => {
  const code = await new Promise((resolve, reject) => {
    const args = [DESKTOP_DIR, ...(process.platform === 'linux' ? ['--ozone-platform=x11', '--no-sandbox'] : [])];
    const child = spawn(tools.electronPath, args, { env: { ...process.env, DFW_DESKTOP_USER_DATA: userData }, stdio: 'ignore' });
    const timer = setTimeout(() => { child.kill(); reject(new Error('second instance kept running')); }, 20000);
    child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
    child.on('error', reject);
  });
  assert.equal(code, 0);
  assert.equal((await app.windows()).length, 1);
  assert.equal(await page.evaluate(() => document.readyState), 'complete');
});

test('after a restart the app goes straight into the game with everything remembered', { skip }, async () => {
  await app.close();
  const saved = readConfig();
  assert.deepEqual(saved.server, { mode: 'custom', customUrl: server.origin });
  assert.equal(saved.arena2Dir, fixture.arena2);
  assert.doesNotMatch(JSON.stringify(saved), /cookie|token|password|dfw_e2e/i);

  await start({ DFW_DESKTOP_TEST_PICK: '' }); // no picker available this time
  await page.waitForURL(`${server.origin}/play`);
  await page.waitForFunction(() => document.querySelector('#data-drop')?.dataset.source === 'desktop', null, { timeout: 30000 });
  assert.match(await page.textContent('#data-status'), /5 files from the ARENA2 folder/);
  const kept = await page.evaluate(() => ({ cookie: document.cookie.includes('dfw_e2e=kept'), storage: localStorage.getItem('dfw.e2e') }));
  assert.deepEqual(kept, { cookie: true, storage: 'kept' }, 'session cookies and localStorage persist');
});

test('forgetting the folder blocks Play and returns the app to requiring ARENA2', { skip }, async () => {
  await page.evaluate(() => { window.dfwDesktop.openLauncher(); });
  await page.waitForSelector('#arena2-forget:not([hidden])');
  await page.click('#arena2-forget');
  await page.waitForFunction(() => document.querySelector('#arena2-status').dataset.state !== 'ready');
  assert.equal(readConfig().arena2Dir, null);
  assert.equal(await page.isDisabled('#play'), true, 'Play is disabled when no ARENA2 folder is configured');
  const playRes = await page.evaluate(() => window.dfwLauncher.play());
  assert.equal(playRes.ok, false, 'dfwLauncher.play() refuses to launch without ARENA2');
  assert.match(page.url(), /^file:.*\/renderer\/launcher\.html$/);
  assert.deepEqual(await page.evaluate(() => window.dfwDesktop.arena2.manifest()), { ok: false, reason: 'unset' });
  await assert.rejects(page.evaluate(() => window.dfwDesktop.arena2.read('ARCH3D.BSA', 0, 4)));
});
