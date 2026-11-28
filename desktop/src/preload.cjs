// Preload for the single game window. Runs sandboxed (sandbox: true, contextIsolation: true,
// nodeIntegration: false), so it may only use `electron`'s contextBridge and ipcRenderer.
//
// What the page gets is a small, frozen, function-only surface. ipcRenderer itself is never
// exposed, channel names are fixed here, and arguments are coerced to primitives before they
// cross. The main process re-checks every call (calling frame, origin, argument shape) and is
// the only place that touches the file system: see src/main.js and src/arena2.js.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const arg = (key) => {
  const prefix = `--dfw-${key}=`;
  const hit = process.argv.find((a) => typeof a === 'string' && a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : '';
};
const call = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
const str = (v) => (typeof v === 'string' ? v : '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : -1);

// Available to the game page (and the app's own pages).
contextBridge.exposeInMainWorld('dfwDesktop', Object.freeze({
  isDesktop: true,
  platform: process.platform,
  version: arg('version'),
  arena2: Object.freeze({
    /** Listing of the player's ARENA2 folder: { ok, dir, files: [{ name, size, mtime }] }. */
    manifest: () => call('dfw:arena2:manifest'),
    /** Bytes [start, end) of one listed file, as a Uint8Array. */
    read: (name, start, end) => call('dfw:arena2:read', str(name), num(start), num(end)),
    /** Open the native folder picker, validate and remember the choice; resolves like manifest(). */
    choose: () => call('dfw:arena2:choose'),
  }),
  openLauncher: () => call('dfw:shell:launcher'),
  toggleFullscreen: () => call('dfw:shell:fullscreen'),
}));

// Settings surface for the bundled launcher and connection-error pages only. The protocol test
// keeps the name out of remote pages; the main process enforces it by checking the calling frame.
if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('dfwLauncher', Object.freeze({
    state: () => call('dfw:launcher:state'),
    setServer: (mode, customUrl) => call('dfw:launcher:set-server', str(mode), str(customUrl)),
    chooseArena2: () => call('dfw:launcher:choose-arena2'),
    detectArena2: () => call('dfw:launcher:detect-arena2'),
    useArena2: (dir) => call('dfw:launcher:use-arena2', str(dir)),
    forgetArena2: () => call('dfw:launcher:forget-arena2'),
    setOption: (key, value) => call('dfw:launcher:set-option', str(key), value === true),
    play: () => call('dfw:launcher:play'),
    openExternal: (url) => call('dfw:launcher:open-external', str(url)),
    checkUpdate: () => call('dfw:launcher:check-update'),
    openUpdate: (url) => call('dfw:launcher:open-update', str(url)),
    quit: () => call('dfw:launcher:quit'),
  }));
}
