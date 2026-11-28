// Daggerfall World desktop client: Electron main process.
//
// One sandboxed window that shows either a bundled page (launcher, connection error) or the
// selected server's /play.html. Policy lives in small Electron-free modules (servers.js,
// policy.js, config.js, arena2.js); this file wires them to Electron.
import { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } from 'electron';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createConfigStore } from './config.js';
import { createArena2Reader, detectArena2, validateArena2Dir } from './arena2.js';
import {
  LOCAL_ORIGIN, OFFICIAL_ORIGIN, classifyNavigation, isHttpsUpgrade, isSafeExternalUrl, normalizeServerUrl, resolveServer,
} from './servers.js';
import { classifySender, isFullscreenShortcut, isPermissionAllowed, isReadRequest, shellShortcut } from './policy.js';
import { DEFAULT_RELEASES_API_URL, RELEASES_PAGE_URL, checkForUpdates, isTrustedReleaseAssetUrl } from './updater.js';

const SRC_DIR = fileURLToPath(new URL('.', import.meta.url));
const RENDERER_DIR = join(SRC_DIR, '..', 'renderer');
const APP_URL = pathToFileURL(RENDERER_DIR).href.replace(/\/?$/, '/');
const ICON = join(SRC_DIR, '..', 'build', 'icon.png');
const PARTITION = 'persist:daggerfallworld';
const isDev = !app.isPackaged;
const OPTION_KEYS = new Set(['showLauncherOnStart', 'startFullscreen', 'hardwareAcceleration', 'autoCheckUpdates']);

function loadBuildMeta() {
  try {
    const pkg = JSON.parse(readFileSync(join(SRC_DIR, '..', 'package.json'), 'utf8'));
    const meta = pkg?.dfwBuild && typeof pkg.dfwBuild === 'object' ? pkg.dfwBuild : {};
    return {
      commit: typeof meta.commit === 'string' ? meta.commit : null,
      publishedAt: typeof meta.publishedAt === 'string' ? meta.publishedAt : null,
    };
  } catch {
    return { commit: null, publishedAt: null };
  }
}
const buildMeta = loadBuildMeta();

// Tests and portable setups may relocate all state. Must happen before anything reads userData.
const dataOverride = process.env.DFW_DESKTOP_USER_DATA;
if (dataOverride && isAbsolute(dataOverride)) app.setPath('userData', dataOverride);

const store = createConfigStore({ dir: app.getPath('userData') });
let config = store.load();

if (!config.hardwareAcceleration) app.disableHardwareAcceleration();
// The world renderer needs WebGL2; do not let a conservative driver blocklist switch it off.
else app.commandLine.appendSwitch('ignore-gpu-blocklist');

/** @type {BrowserWindow | null} */
let win = null;
let view = 'launcher'; // 'launcher' | 'game' | 'offline'
let active = resolveServer(config.server); // the server the window is allowed to show
let arena2 = { ok: false, dir: null, fileCount: 0, problem: null }; // launcher-facing status
let reader = null; // createArena2Reader for the validated folder
let boundsTimer = null;
let lastUpdate = null; // last update check result for this session

// ------------------------------------------------------------------------------ ARENA2 folder

async function refreshArena2() {
  reader = null;
  if (!config.arena2Dir) {
    arena2 = { ok: false, dir: null, fileCount: 0, problem: null };
    return arena2;
  }
  const res = await validateArena2Dir(config.arena2Dir);
  if (res.ok) {
    reader = createArena2Reader(res.dir);
    arena2 = { ok: true, dir: res.dir, fileCount: res.fileCount, problem: null };
  } else {
    arena2 = { ok: false, dir: config.arena2Dir, fileCount: 0, problem: res.problem };
  }
  return arena2;
}

/** Validate a folder and, when it is a real ARENA2, remember it permanently. */
async function adoptArena2(dir) {
  const res = await validateArena2Dir(dir);
  if (!res.ok) return { ok: false, problem: res.problem };
  config = store.update({ arena2Dir: res.dir });
  await refreshArena2();
  return { ok: true };
}

async function pickArena2() {
  // Unpackaged test runs answer the dialog from the environment; packaged builds always ask the player.
  const stub = isDev ? process.env.DFW_DESKTOP_TEST_PICK : '';
  if (stub) return adoptArena2(stub);
  const res = await dialog.showOpenDialog(win, {
    title: 'Choose your Daggerfall ARENA2 folder',
    message: 'Choose the ARENA2 folder from your Daggerfall install, or the install folder that contains it.',
    buttonLabel: 'Use this folder',
    defaultPath: arena2.dir || undefined,
    properties: ['openDirectory', 'dontAddToRecent'],
  });
  if (res.canceled || !res.filePaths[0]) return { ok: false, canceled: true };
  return adoptArena2(res.filePaths[0]);
}

/** What the game page may know: file names and sizes, and the folder's own name (not its path). */
async function gameManifest() {
  if (!reader) return { ok: false, reason: config.arena2Dir ? 'invalid' : 'unset' };
  try {
    const m = await reader.manifest();
    if (m.missing.length) return { ok: false, reason: 'invalid' };
    return { ok: true, dir: m.name, files: m.files };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}

// ---------------------------------------------------------------------------------- navigation

function loadLauncher() {
  if (!win) return;
  view = 'launcher';
  win.loadFile(join(RENDERER_DIR, 'launcher.html')).catch(() => {});
}

function loadOffline(reason) {
  if (!win) return;
  view = 'offline';
  win.loadFile(join(RENDERER_DIR, 'offline.html'), { query: { reason: String(reason).slice(0, 120), server: active.origin } }).catch(() => {});
}

function loadGame() {
  if (!win) return false;
  if (!arena2.ok) {
    loadLauncher();
    return false;
  }
  active = resolveServer(config.server);
  view = 'game';
  // Failures surface through did-fail-load / did-navigate below.
  win.loadURL(active.playUrl).catch(() => {});
  return true;
}

const externalLog = []; // unpackaged test runs record links instead of opening a browser

function openExternal(url) {
  if (!isSafeExternalUrl(url)) return;
  if (isDev && process.env.DFW_DESKTOP_TEST_EXTERNAL) {
    externalLog.push(url);
    globalThis.__dfwExternal = externalLog;
    return;
  }
  shell.openExternal(url).catch(() => {});
}

/** Keep the window on the selected server; hand other https links to the system browser. */
function guardNavigation(event, url, isMainFrame) {
  if (!isMainFrame) return;
  if (view !== 'game') return event.preventDefault(); // bundled pages never navigate by themselves
  const verdict = classifyNavigation(url, active.origin);
  if (verdict === 'allow') return;
  let target = null;
  try { target = new URL(url); } catch { /* denied below */ }
  if (target && isHttpsUpgrade(active.origin, target.origin)) {
    // The server redirected http -> https on the same host: follow it and trust the secure origin.
    active = { ...active, origin: target.origin, insecure: false };
    return;
  }
  event.preventDefault();
  if (verdict === 'external') openExternal(url);
}

function toggleFullscreen() {
  if (win) win.setFullScreen(!win.isFullScreen());
}

// -------------------------------------------------------------------------------------- window

function saveBounds() {
  if (!win || win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return;
  const maximized = win.isMaximized();
  const b = maximized ? {} : win.getBounds();
  config = store.update({ window: { ...b, maximized } });
}

function createWindow() {
  const w = config.window;
  win = new BrowserWindow({
    width: w.width,
    height: w.height,
    ...(w.x !== null && w.y !== null ? { x: w.x, y: w.y } : {}),
    minWidth: 800,
    minHeight: 560,
    show: false,
    backgroundColor: '#120f0c',
    title: 'Daggerfall World',
    icon: process.platform === 'darwin' ? undefined : ICON,
    webPreferences: {
      preload: join(SRC_DIR, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      devTools: isDev,
      partition: PARTITION, // cookies, localStorage and IndexedDB persist across launches
      additionalArguments: [`--dfw-version=${app.getVersion()}`],
    },
  });
  // Alt is a held movement key in game: never let it pop the menu bar open.
  win.setMenuBarVisibility(false);
  win.webContents.setUserAgent(`${win.webContents.getUserAgent()} DaggerfallWorldDesktop/${app.getVersion()}`);

  const wc = win.webContents;
  wc.on('will-navigate', (e) => guardNavigation(e, e.url, e.isMainFrame));
  wc.on('will-redirect', (e) => guardNavigation(e, e.url, e.isMainFrame));
  wc.setWindowOpenHandler(({ url }) => {
    openExternal(url); // only validated https; everything else is dropped
    return { action: 'deny' };
  });
  wc.on('will-attach-webview', (e) => e.preventDefault());
  // A page's beforeunload handler must not be able to keep the window from closing.
  wc.on('will-prevent-unload', (e) => e.preventDefault());

  wc.on('did-fail-load', (_e, code, description, _url, isMainFrame) => {
    if (!isMainFrame || code === -3 || view !== 'game') return; // -3: navigation superseded
    loadOffline(description || `error ${code}`);
  });
  wc.on('did-navigate', (_e, _url, httpStatus) => {
    if (view === 'game' && httpStatus >= 400) loadOffline(`HTTP ${httpStatus}`);
  });
  wc.on('render-process-gone', (_e, details) => {
    if (details.reason !== 'clean-exit' && view === 'game') loadOffline('The game view stopped unexpectedly');
  });

  wc.on('before-input-event', (e, input) => {
    if (isFullscreenShortcut(input)) {
      e.preventDefault();
      return toggleFullscreen();
    }
    const action = shellShortcut(input);
    if (!action) return;
    e.preventDefault();
    if (action === 'launcher') loadLauncher();
    else if (view === 'game') wc.reload();
    else loadGame();
  });

  const scheduleSave = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(saveBounds, 400);
  };
  win.on('resize', scheduleSave);
  win.on('move', scheduleSave);
  win.on('close', () => {
    clearTimeout(boundsTimer);
    saveBounds();
  });
  win.on('closed', () => { win = null; });
  win.once('ready-to-show', () => {
    if (config.window.maximized) win.maximize();
    if (config.startFullscreen) win.setFullScreen(true);
    win.show();
    if (isDev && process.argv.includes('--dev')) win.webContents.openDevTools({ mode: 'detach' });
  });
}

function buildMenu() {
  const mac = process.platform === 'darwin';
  // Shortcuts are handled in before-input-event (the menu bar is hidden on Windows and Linux),
  // so the items only display them. No default "close window" or "reload" accelerators exist:
  // Ctrl+W and Ctrl+R are ordinary key combinations while playing.
  const game = [
    { label: 'Launcher && Settings…', accelerator: 'CmdOrCtrl+,', registerAccelerator: false, click: loadLauncher },
    { label: 'Reload Game', accelerator: 'CmdOrCtrl+Shift+R', registerAccelerator: false, click: () => (view === 'game' ? win?.webContents.reload() : loadGame()) },
    { label: 'Toggle Full Screen', accelerator: mac ? 'Ctrl+Cmd+F' : 'F11', registerAccelerator: mac, click: toggleFullscreen },
    ...(isDev ? [{ label: 'Developer Tools', click: () => win?.webContents.openDevTools({ mode: 'detach' }) }] : []),
  ];
  const template = mac
    ? [
        { label: app.name, submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
        { label: 'Game', submenu: game },
        { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
        { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }] },
      ]
    : [{ label: 'Game', submenu: [...game, { type: 'separator' }, { role: 'quit' }] }];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ------------------------------------------------------------------------------------- session

function hardenSession() {
  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const url = details?.requestingUrl || wc?.getURL() || '';
    callback(view === 'game' && isPermissionAllowed(permission, url, active.origin));
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
    view === 'game' && isPermissionAllowed(permission, requestingOrigin, active.origin));
  ses.setDevicePermissionHandler(() => false);
}

// ----------------------------------------------------------------------------------------- IPC

function senderKind(event) {
  const frame = event.senderFrame;
  if (!win || win.isDestroyed() || !frame) return null;
  return classifySender(
    { url: frame.url, isMainFrame: frame === win.webContents.mainFrame, isGameWindow: event.sender === win.webContents },
    { appUrl: APP_URL, origin: active.origin },
  );
}

/** Register a channel that only the listed kinds of page may call. */
function handle(channel, kinds, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!kinds.includes(senderKind(event))) throw new Error('Not allowed.');
    return fn(...args);
  });
}

function launcherState() {
  const server = resolveServer(config.server);
  return {
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    server: { mode: server.mode, origin: server.origin, label: server.label, insecure: server.insecure, customUrl: config.server.customUrl },
    officialOrigin: OFFICIAL_ORIGIN,
    localOrigin: LOCAL_ORIGIN,
    arena2: { ...arena2 },
    options: {
      showLauncherOnStart: config.showLauncherOnStart,
      startFullscreen: config.startFullscreen,
      hardwareAcceleration: config.hardwareAcceleration,
      autoCheckUpdates: config.autoCheckUpdates,
    },
    update: lastUpdate ? { ...lastUpdate } : null,
    fullscreen: !!win?.isFullScreen(),
  };
}

async function runUpdateCheck() {
  // Unpackaged test runs may point at a local fixture server; packaged builds only talk to GitHub.
  const testUpdateUrl = isDev ? process.env.DFW_DESKTOP_TEST_UPDATE_URL : '';
  const result = await checkForUpdates({
    currentVersion: app.getVersion(),
    currentCommit: config.buildCommit || buildMeta.commit,
    currentPublishedAt: config.buildPublishedAt || buildMeta.publishedAt,
    platform: process.platform,
    arch: process.arch,
    apiUrl: testUpdateUrl || DEFAULT_RELEASES_API_URL,
    allowLoopback: Boolean(testUpdateUrl),
  });
  lastUpdate = result;
  return result;
}

function openUpdateTarget(url) {
  const allowLoopback = isDev && Boolean(process.env.DFW_DESKTOP_TEST_UPDATE_URL);
  const target = typeof url === 'string' && url.trim()
    ? url.trim()
    : (lastUpdate?.asset?.url || lastUpdate?.releaseUrl || RELEASES_PAGE_URL);
  if (!isTrustedReleaseAssetUrl(target, { allowLoopback })) {
    return { ok: false, error: 'Untrusted update URL.' };
  }
  if (allowLoopback && !isSafeExternalUrl(target)) {
    if (isDev && process.env.DFW_DESKTOP_TEST_EXTERNAL) {
      externalLog.push(target);
      globalThis.__dfwExternal = externalLog;
      return { ok: true, url: target };
    }
    return { ok: false, error: 'Only https update links can be opened.' };
  }
  openExternal(target);
  return { ok: true, url: target };
}

function registerIpc() {
  const BOTH = ['game', 'app'];
  const APP = ['app'];

  handle('dfw:arena2:manifest', BOTH, gameManifest);
  handle('dfw:arena2:read', BOTH, async (name, start, end) => {
    if (!reader || !isReadRequest(name, start, end)) throw new Error('Invalid read request.');
    return reader.read(name, start, end);
  });
  handle('dfw:arena2:choose', BOTH, async () => {
    const res = await pickArena2();
    if (!res.ok) return { ok: false, reason: res.canceled ? 'canceled' : 'invalid', problem: res.problem };
    return gameManifest();
  });
  handle('dfw:shell:launcher', BOTH, () => { loadLauncher(); });
  handle('dfw:shell:fullscreen', BOTH, () => { toggleFullscreen(); });

  handle('dfw:launcher:state', APP, async () => {
    await refreshArena2(); // the folder may have been moved or unplugged since launch
    return launcherState();
  });
  handle('dfw:launcher:set-server', APP, (mode, customUrl) => {
    if (mode === 'custom') {
      const res = normalizeServerUrl(customUrl);
      if (!res.ok) return { ok: false, error: res.error };
      config = store.update({ server: { mode: 'custom', customUrl: res.origin } });
    } else if (mode === 'official' || mode === 'local') {
      config = store.update({ server: { mode } });
    } else {
      return { ok: false, error: 'Unknown server.' };
    }
    return { ok: true, state: launcherState() };
  });
  handle('dfw:launcher:choose-arena2', APP, async () => ({ ...(await pickArena2()), state: launcherState() }));
  handle('dfw:launcher:detect-arena2', APP, () => detectArena2({ home: homedir() }));
  handle('dfw:launcher:use-arena2', APP, async (dir) => ({ ...(await adoptArena2(dir)), state: launcherState() }));
  handle('dfw:launcher:forget-arena2', APP, async () => {
    config = store.update({ arena2Dir: null });
    await refreshArena2();
    return launcherState();
  });
  handle('dfw:launcher:set-option', APP, (key, value) => {
    if (OPTION_KEYS.has(key) && typeof value === 'boolean') config = store.update({ [key]: value });
    return launcherState();
  });
  handle('dfw:launcher:play', APP, async () => {
    await refreshArena2();
    if (!arena2.ok) {
      return { ok: false, error: arena2.problem || 'Choose your Daggerfall ARENA2 folder before playing.', state: launcherState() };
    }
    loadGame();
    return { ok: true };
  });
  handle('dfw:launcher:open-external', APP, (url) => { openExternal(url); });
  handle('dfw:launcher:check-update', APP, runUpdateCheck);
  handle('dfw:launcher:open-update', APP, (url) => openUpdateTarget(url));
  handle('dfw:launcher:quit', APP, () => { app.quit(); });
}

// ----------------------------------------------------------------------------------- lifecycle

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  // Defence in depth for any web contents that ever gets created: no webviews, no popups.
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-attach-webview', (e) => e.preventDefault());
    if (!win || contents !== win.webContents) contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });

  app.on('window-all-closed', () => app.quit());

  app.whenReady().then(async () => {
    hardenSession();
    registerIpc();
    buildMenu();
    await refreshArena2();
    createWindow();
    // First run (or a missing folder) lands on the launcher; afterwards straight into the game.
    if (config.showLauncherOnStart || !arena2.ok) loadLauncher();
    else loadGame();
  });
}
