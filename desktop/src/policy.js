// Trust decisions of the main process, kept free of Electron so they are unit-tested directly.
import { isSameOrigin } from './servers.js';

// What the game needs: mouse look, fullscreen, copying text, and keeping its local data.
export const GAME_PERMISSIONS = Object.freeze(new Set([
  'pointerLock', 'fullscreen', 'keyboardLock', 'clipboard-sanitized-write', 'persistent-storage',
  // Folder pickers the page opens itself (servers running a client without the desktop bridge hook).
  'fileSystem',
]));

function filePathOf(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'file:' && !u.host ? decodeURIComponent(u.pathname) : null;
  } catch {
    return null;
  }
}

/**
 * Who is calling an IPC channel.
 *  - 'app':  a bundled page (launcher, connection error) in the main frame of the game window
 *  - 'game': the selected server's page in the main frame of the game window
 *  - null:   anything else (sub-frames, other origins, other windows) and gets no access
 * @param {{ url: string, isMainFrame: boolean, isGameWindow: boolean }} sender
 * @param {{ appUrl: string, origin: string }} trust appUrl is the file:// URL of the bundled
 *   renderer directory, with a trailing slash
 */
export function classifySender(sender, trust) {
  if (!sender || !sender.isGameWindow || !sender.isMainFrame || typeof sender.url !== 'string') return null;
  const appPath = filePathOf(trust?.appUrl);
  const path = filePathOf(sender.url);
  // Compare parsed, decoded paths (dot segments already collapsed), so neither "renderer/../x"
  // nor a differently escaped spelling of the same folder changes the answer.
  if (appPath && appPath.endsWith('/') && path && path.startsWith(appPath) && !path.slice(appPath.length).includes('/')) return 'app';
  return isSameOrigin(sender.url, trust?.origin) ? 'game' : null;
}

/** Permissions are granted only to the selected server's own pages, and only the game's set. */
export function isPermissionAllowed(permission, requestingUrl, origin) {
  return GAME_PERMISSIONS.has(permission) && isSameOrigin(requestingUrl, origin);
}

/** Shape check for a read request arriving over IPC (the reader validates the name itself). */
export function isReadRequest(name, start, end) {
  return typeof name === 'string' && name.length > 0 && name.length <= 32
    && Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end >= start;
}

/** Fullscreen shortcuts handled natively: F11 everywhere, Alt+Enter (classic PC games). */
export function isFullscreenShortcut(input) {
  if (!input || input.type !== 'keyDown' || input.isAutoRepeat) return false;
  if (input.key === 'F11') return !input.control && !input.alt && !input.meta;
  return input.key === 'Enter' && input.alt === true && !input.control && !input.meta && !input.shift;
}

/** Ctrl/Cmd+, opens the launcher; Ctrl/Cmd+Shift+R reloads the game. Returns the action or null. */
export function shellShortcut(input, platform = process.platform) {
  if (!input || input.type !== 'keyDown' || input.isAutoRepeat || input.alt) return null;
  const mod = platform === 'darwin' ? input.meta && !input.control : input.control && !input.meta;
  if (!mod) return null;
  if (input.key === ',' && !input.shift) return 'launcher';
  if ((input.key === 'R' || input.key === 'r') && input.shift) return 'reload';
  return null;
}
