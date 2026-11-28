// Progress captures of the running desktop client (AGENTS.md "Visual progress").
//
//   node scripts/capture.mjs [--arena2 <folder>] [--out <dir>]
//
// Starts a throwaway game server on a random port with temp databases, launches the unpackaged
// app against it and saves screenshots of the launcher, the connection-error screen and the game.
// With --arena2 (your own Daggerfall install) it also signs up a throwaway account and enters the
// world. Captures of player-supplied game content stay in the git-ignored progress/ directory.
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { launchApp, makeArena2Fixture, makeTempRoot, startFixtureServer, DESKTOP_DIR } from './harness.mjs';

const argv = process.argv.slice(2);
const opt = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);
const realArena2 = opt('--arena2', '');
const out = resolve(opt('--out', join(DESKTOP_DIR, '..', 'progress', 'screenshots', 'agents')));
mkdirSync(out, { recursive: true });

async function closedPort() {
  const s = createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

const temp = makeTempRoot('dfw-desktop-capture-');
let server = null;
let app = null;
try {
  server = await startFixtureServer(temp.root, { full: !!realArena2, arena2Dir: realArena2 || null });
  const pick = realArena2 || makeArena2Fixture(temp.root).install;
  const launched = await launchApp({ userData: join(temp.root, 'user-data'), pick });
  app = launched.app;
  const page = launched.page;
  const shot = async (name) => {
    await page.screenshot({ path: join(out, name) });
    console.log(`saved ${join(out, name)}`);
  };
  await page.setViewportSize?.({ width: 1280, height: 800 }).catch(() => {});

  // Launcher: pick the ARENA2 folder, then point the app at the fixture server.
  await page.waitForSelector('#play');
  await page.click('#arena2-choose');
  await page.waitForFunction(() => document.querySelector('#arena2-status').dataset.state === 'ready');
  await page.check('input[name="server"][value="custom"]', { force: true });

  // Connection error: a port nothing listens on.
  await page.fill('#custom-url', `http://127.0.0.1:${await closedPort()}`);
  await page.click('#custom-save');
  await page.click('#play');
  await page.waitForSelector('body[data-page="offline"] #retry');
  await shot('desktop-client-offline.png');
  await page.click('#switch');

  await page.waitForSelector('#custom-url');
  await page.fill('#custom-url', server.origin);
  await page.click('#custom-save');
  await page.waitForFunction((o) => document.querySelector('#play-note').textContent.includes(new URL(o).host), server.origin);
  await shot('desktop-client-launcher.png');

  await page.click('#play');
  await page.waitForURL(/\/play\.html/);
  await page.waitForFunction(() => document.querySelector('#data-drop')?.dataset.source === 'desktop', null, { timeout: 30000 });
  await page.waitForTimeout(1500);
  await shot('desktop-client-game-start.png');

  if (realArena2) {
    const { enterWorld } = await import('./capture-ingame.mjs');
    await enterWorld(page);
    await shot('desktop-client-ingame.png');
  }
} finally {
  await app?.close().catch(() => {});
  await server?.close().catch(() => {});
  temp.cleanup();
}
