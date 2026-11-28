// Server selection and URL policy for the desktop client. Pure logic: no Electron imports, so the
// same rules are unit-tested under plain Node (test/desktop-servers.test.mjs).

export const OFFICIAL_ORIGIN = 'https://daggerfall.world';
export const LOCAL_ORIGIN = 'http://127.0.0.1:8080';
export const PLAY_PATH = '/play.html';
export const SERVER_MODES = Object.freeze(['official', 'local', 'custom']);

const MAX_URL_LENGTH = 2048;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** True for hosts that never leave this computer. */
export function isLoopbackHost(hostname) {
  const h = String(hostname ?? '').toLowerCase();
  return LOOPBACK_HOSTS.has(h) || h.endsWith('.localhost') || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

function isPrivateHost(hostname) {
  const h = String(hostname ?? '').toLowerCase();
  if (isLoopbackHost(h)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) || /^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  return h.endsWith('.local') || h.endsWith('.lan') || (!h.includes('.') && !h.includes(':'));
}

/**
 * Validate a server address typed by the player and reduce it to an origin.
 * A missing scheme defaults to https, or http for loopback/LAN hosts ("localhost:8080").
 * @returns {{ ok: true, origin: string, insecure: boolean } | { ok: false, error: string }}
 */
export function normalizeServerUrl(input) {
  if (typeof input !== 'string') return { ok: false, error: 'Enter a server address.' };
  let text = input.trim();
  if (!text) return { ok: false, error: 'Enter a server address.' };
  if (text.length > MAX_URL_LENGTH) return { ok: false, error: 'That address is too long.' };
  if (/[\s\\<>"'`{}|^]/.test(text) || /[\u0000-\u001f\u007f]/.test(text)) {
    return { ok: false, error: 'That address contains characters that are not allowed.' };
  }
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text);
  if (scheme) {
    const s = scheme[1].toLowerCase();
    if (s !== 'http' && s !== 'https') return { ok: false, error: 'Only http:// and https:// servers are supported.' };
  } else {
    // "javascript:alert(1)", "file:/etc/passwd", "data:..." have a scheme but no "//".
    if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) return { ok: false, error: 'Only http:// and https:// servers are supported.' };
    const host = text.split(/[/?#]/)[0].replace(/:\d+$/, '');
    text = `${isPrivateHost(host) ? 'http' : 'https'}://${text}`;
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: 'That is not a valid server address.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// and https:// servers are supported.' };
  }
  if (url.username || url.password) return { ok: false, error: 'Remove the user name and password from the address.' };
  if (!url.hostname) return { ok: false, error: 'That is not a valid server address.' };
  return { ok: true, origin: url.origin, insecure: url.protocol === 'http:' && !isLoopbackHost(url.hostname) };
}

/**
 * The server a config points at. An unusable custom address falls back to the official server
 * so a damaged config file can never strand the player on a dead window.
 * @returns {{ mode: 'official'|'local'|'custom', origin: string, playUrl: string, label: string, insecure: boolean }}
 */
export function resolveServer(server) {
  const mode = SERVER_MODES.includes(server?.mode) ? server.mode : 'official';
  const make = (m, origin, label, insecure = false) => ({ mode: m, origin, playUrl: origin + PLAY_PATH, label, insecure });
  if (mode === 'local') return make('local', LOCAL_ORIGIN, 'Local server');
  if (mode === 'custom') {
    const res = normalizeServerUrl(server.customUrl);
    if (res.ok) return make('custom', res.origin, new URL(res.origin).host, res.insecure);
  }
  return make('official', OFFICIAL_ORIGIN, 'Official server');
}

function parse(url) {
  try {
    return new URL(String(url));
  } catch {
    return null;
  }
}

/** Exact origin match (scheme, host and port). */
export function isSameOrigin(url, origin) {
  const u = parse(url);
  if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) return false;
  return typeof origin === 'string' && u.origin === origin;
}

/** Only plain https links without embedded credentials may be handed to the system browser. */
export function isSafeExternalUrl(url) {
  if (typeof url !== 'string' || url.length > MAX_URL_LENGTH) return false;
  const u = parse(url);
  return !!u && u.protocol === 'https:' && !u.username && !u.password && !!u.hostname;
}

/**
 * Decide what the game window does with a navigation or window.open target.
 *  - 'allow':    same origin as the selected server; stays in the window
 *  - 'external': a safe https link; opens in the system browser instead
 *  - 'deny':     everything else (file:, javascript:, data:, http to other hosts, ...)
 */
export function classifyNavigation(url, origin) {
  if (isSameOrigin(url, origin)) return 'allow';
  return isSafeExternalUrl(url) ? 'external' : 'deny';
}

/** True when `to` is the https version of the http origin `from` (same host, default ports). */
export function isHttpsUpgrade(from, to) {
  const a = parse(from);
  const b = parse(to);
  return !!a && !!b && a.protocol === 'http:' && b.protocol === 'https:' && a.hostname === b.hostname && !a.port && !b.port;
}
