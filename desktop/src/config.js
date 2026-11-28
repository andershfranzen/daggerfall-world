// Persistent desktop settings: one small JSON file in the app's user-data directory.
// Pure Node (no Electron) so it is unit-tested directly. Everything read from disk is sanitised:
// a hand-edited or damaged file can only ever produce a valid config.
import { mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { SERVER_MODES, normalizeServerUrl } from './servers.js';

export const CONFIG_FILE = 'config.json';
export const CONFIG_VERSION = 1;

export const DEFAULT_CONFIG = Object.freeze({
  version: CONFIG_VERSION,
  server: Object.freeze({ mode: 'official', customUrl: '' }),
  arena2Dir: null,
  showLauncherOnStart: false,
  startFullscreen: false,
  hardwareAcceleration: true,
  autoCheckUpdates: true,
  buildCommit: null,
  buildPublishedAt: null,
  window: Object.freeze({ width: 1280, height: 800, x: null, y: null, maximized: false }),
});

const int = (v, min, max, fallback) => (Number.isInteger(v) && v >= min && v <= max ? v : fallback);
const bool = (v, fallback) => (typeof v === 'boolean' ? v : fallback);
const hexCommit = (v) => (typeof v === 'string' && /^[0-9a-f]{7,40}$/i.test(v.trim()) ? v.trim().toLowerCase() : null);
const isoDate = (v) => (typeof v === 'string' && v.length <= 64 && Number.isFinite(Date.parse(v)) ? v.trim() : null);

/** Coerce anything into a valid config object (unknown keys dropped, bad values defaulted). */
export function sanitizeConfig(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const d = DEFAULT_CONFIG;

  const s = src.server && typeof src.server === 'object' ? src.server : {};
  let mode = SERVER_MODES.includes(s.mode) ? s.mode : d.server.mode;
  let customUrl = '';
  if (typeof s.customUrl === 'string' && s.customUrl.trim()) {
    const res = normalizeServerUrl(s.customUrl);
    if (res.ok) customUrl = res.origin;
  }
  if (mode === 'custom' && !customUrl) mode = 'official';

  let arena2Dir = null;
  if (typeof src.arena2Dir === 'string' && src.arena2Dir.length <= 4096 && !src.arena2Dir.includes('\0') && isAbsolute(src.arena2Dir)) {
    arena2Dir = src.arena2Dir;
  }

  const w = src.window && typeof src.window === 'object' ? src.window : {};
  return {
    version: CONFIG_VERSION,
    server: { mode, customUrl },
    arena2Dir,
    showLauncherOnStart: bool(src.showLauncherOnStart, d.showLauncherOnStart),
    startFullscreen: bool(src.startFullscreen, d.startFullscreen),
    hardwareAcceleration: bool(src.hardwareAcceleration, d.hardwareAcceleration),
    autoCheckUpdates: bool(src.autoCheckUpdates, d.autoCheckUpdates),
    buildCommit: hexCommit(src.buildCommit),
    buildPublishedAt: isoDate(src.buildPublishedAt),
    window: {
      width: int(w.width, 640, 16384, d.window.width),
      height: int(w.height, 480, 16384, d.window.height),
      x: int(w.x, -32768, 32768, null),
      y: int(w.y, -32768, 32768, null),
      maximized: bool(w.maximized, d.window.maximized),
    },
  };
}

/**
 * @param {{ dir: string }} options directory that holds config.json (created on first save)
 */
export function createConfigStore({ dir }) {
  if (typeof dir !== 'string' || !isAbsolute(dir)) throw new TypeError('config dir must be an absolute path');
  const path = join(dir, CONFIG_FILE);
  let current = null;

  function load() {
    let raw = null;
    try {
      raw = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      raw = null; // first run, or an unreadable file: start from defaults
    }
    current = sanitizeConfig(raw);
    return current;
  }

  function save() {
    mkdirSync(dir, { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    try {
      // Write-then-rename so a crash mid-write never leaves a truncated config behind.
      writeFileSync(tmp, `${JSON.stringify(current, null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, path);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  }

  return {
    path,
    load,
    /** A copy of the current config (loaded on first use). */
    get() {
      return structuredClone(current ?? load());
    },
    /** Shallow-merge a patch (server and window merge one level deep), sanitise and persist. */
    update(patch) {
      const base = current ?? load();
      const p = patch && typeof patch === 'object' ? patch : {};
      current = sanitizeConfig({
        ...base,
        ...p,
        server: { ...base.server, ...(p.server && typeof p.server === 'object' ? p.server : {}) },
        window: { ...base.window, ...(p.window && typeof p.window === 'object' ? p.window : {}) },
      });
      save();
      return structuredClone(current);
    },
  };
}
