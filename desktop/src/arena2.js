// The player's own Daggerfall ARENA2 folder: locating it, validating it, and reading from it.
//
// Nothing here uploads or copies game data. The desktop client only ever reads regular,
// top-level files of the one folder the player chose (or confirmed from auto-detection), by
// exact name from a listing made on this computer. Subdirectories, symlinks, absolute paths,
// "..", separators and names that are not Daggerfall 8.3 file names are refused before any
// file-system call. Pure Node (no Electron) so the rules are unit-tested directly.
import { constants as FS } from 'node:fs';
import { lstat, open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import nodePath from 'node:path';

export const KEY_FILES = Object.freeze(['ARCH3D.BSA', 'BLOCKS.BSA', 'MAPS.BSA']);
export const MAX_FILES = 5000;
export const MAX_FILE_BYTES = 512 * 1024 * 1024;
export const MAX_READ_BYTES = 256 * 1024 * 1024;
export const STEAM_APP_DIR = 'The Elder Scrolls Daggerfall';
const STEAM_APP_ID = '1812390';

// Daggerfall ARENA2 content. 8.3 names; numbered extensions (TEXTURE.000, ...) included.
// Mirrors the allow-list of the localhost route in server/local-assets.js.
const EXTENSIONS = new Set([
  'BSA', 'CIF', 'RCI', 'IMG', 'CFA', 'COL', 'PAL', 'PAK', 'DAT', 'CFG', 'TXT', 'FNT', 'RAW',
  'LGT', 'CEL', 'BSS', 'GFX', 'WLD', 'TDE', 'TBL', 'STD', 'SND', 'RSC', 'DEF', 'BIN', 'QBN',
  'QRC', 'VID', 'FLC', 'HMI', 'MID', 'AMF', 'DAG', 'SPL', 'TEX', 'MNU', 'FAC', 'SAV',
]);
const NAME_RE = /^\$?[A-Za-z0-9_][A-Za-z0-9_-]{0,15}\.([A-Za-z0-9]{1,3})$/;

// Where ARENA2 sits below an install folder, most specific first. Matched case-insensitively.
const ARENA2_SUFFIXES = Object.freeze([
  [],
  ['ARENA2'],
  ['DAGGER', 'ARENA2'],
  ['DF', 'DAGGER', 'ARENA2'],
  ['DaggerfallGameFiles', 'ARENA2'],
  ['Daggerfall', 'ARENA2'],
  ['Daggerfall', 'DAGGER', 'ARENA2'],
]);

/** True for a file name the bridge may ever list or read. */
export function isGameFileName(name) {
  if (typeof name !== 'string') return false;
  const m = NAME_RE.exec(name);
  if (!m) return false;
  const ext = m[1].toUpperCase();
  return EXTENSIONS.has(ext) || /^\d{3}$/.test(ext);
}

/** True when `target` is strictly inside `root` (both already resolved). */
export function isWithin(root, target, pathLib = nodePath) {
  const rel = pathLib.relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !pathLib.isAbsolute(rel);
}

async function childIgnoringCase(dir, name) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const want = name.toLowerCase();
  const exact = entries.find((e) => e.name === name);
  const hit = exact ?? entries.find((e) => e.name.toLowerCase() === want);
  return hit ? nodePath.join(dir, hit.name) : null;
}

/** Follow `segments` below `base`, matching each name case-insensitively. null when absent. */
export async function resolveIgnoringCase(base, segments) {
  let cur = base;
  for (const seg of segments) {
    cur = await childIgnoringCase(cur, seg);
    if (!cur) return null;
  }
  return cur;
}

/** Resolve an absolute path whose components may differ in case from what is on disk. */
async function resolvePathIgnoringCase(path) {
  try {
    await stat(path);
    return path; // exact match: the common case, and the only one on case-insensitive volumes
  } catch { /* fall through to a component walk */ }
  const { root } = nodePath.parse(path);
  if (!root) return null;
  return resolveIgnoringCase(root, path.slice(root.length).split(/[\\/]+/).filter(Boolean));
}

async function listGameFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const e of entries) {
    if (!isGameFileName(e.name)) continue;
    // lstat, not stat: a symlink inside ARENA2 could point anywhere on the disk.
    let st;
    try {
      st = await lstat(nodePath.join(dir, e.name));
    } catch {
      continue;
    }
    if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
    files.push({ name: e.name, size: st.size, mtime: Math.trunc(st.mtimeMs) });
    if (files.length >= MAX_FILES) break;
  }
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return files;
}

const missingKeys = (files) => {
  const have = new Set(files.map((f) => f.name.toUpperCase()));
  return KEY_FILES.filter((k) => !have.has(k));
};

/**
 * Check a folder the player picked: ARENA2 itself, or an install folder that contains it.
 * @returns {Promise<
 *   { ok: true, dir: string, fileCount: number, bytes: number, missing: [] } |
 *   { ok: false, dir: string|null, problem: string, missing: string[] }>}
 *   `dir` is the resolved (realpath) ARENA2 directory.
 */
export async function validateArena2Dir(input) {
  const fail = (problem, dir = null, missing = [...KEY_FILES]) => ({ ok: false, dir, problem, missing });
  if (typeof input !== 'string' || !input || input.includes('\0') || !nodePath.isAbsolute(input)) {
    return fail('Choose a folder on this computer.');
  }
  let base;
  try {
    base = await realpath(input);
    if (!(await stat(base)).isDirectory()) return fail('That is not a folder.');
  } catch {
    return fail('That folder does not exist or cannot be read.');
  }
  let best = null;
  for (const suffix of ARENA2_SUFFIXES) {
    const candidate = suffix.length ? await resolveIgnoringCase(base, suffix) : base;
    if (!candidate) continue;
    let dir;
    let files;
    try {
      dir = await realpath(candidate);
      if (!(await stat(dir)).isDirectory()) continue;
      files = await listGameFiles(dir);
    } catch {
      continue;
    }
    const missing = missingKeys(files);
    if (!missing.length) {
      return { ok: true, dir, fileCount: files.length, bytes: files.reduce((n, f) => n + f.size, 0), missing: [] };
    }
    if (missing.length < KEY_FILES.length && (!best || missing.length < best.missing.length)) best = { dir, missing };
  }
  if (best) {
    return fail(`That folder is missing ${best.missing.join(', ')}. Choose the ARENA2 folder of a complete Daggerfall install.`, best.dir, best.missing);
  }
  return fail('No Daggerfall game files were found there. Choose the ARENA2 folder inside your Daggerfall install, or the install folder itself.');
}

/**
 * Read-only access to one validated ARENA2 directory.
 * @param {string} dir a directory previously accepted by validateArena2Dir
 */
export function createArena2Reader(dir) {
  if (typeof dir !== 'string' || !nodePath.isAbsolute(dir)) throw new TypeError('ARENA2 directory must be an absolute path');
  let root = null; // realpath of dir, resolved on first use
  let known = new Map(); // exact file name -> { size, mtime }

  async function manifest() {
    root = await realpath(dir);
    const files = await listGameFiles(root);
    known = new Map(files.map((f) => [f.name, f]));
    return { name: nodePath.basename(root), files, missing: missingKeys(files) };
  }

  /**
   * Bytes [start, end) of a listed file.
   * @returns {Promise<Uint8Array>} a buffer of exactly end - start bytes
   */
  async function read(name, start, end) {
    if (!isGameFileName(name)) throw new RangeError('Not a game file name.');
    if (!known.size) await manifest();
    const meta = known.get(name);
    if (!meta) throw new RangeError('That file is not in the ARENA2 folder.');
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
      throw new RangeError('Invalid byte range.');
    }
    const length = end - start;
    if (length > MAX_READ_BYTES) throw new RangeError('Requested range is too large.');
    if (length === 0) return new Uint8Array(0);

    const path = nodePath.join(root, name);
    // Defence in depth after the allow-list: the joined path must still be a direct child of the
    // root, and must not be (or have become) a symlink out of it.
    if (nodePath.dirname(path) !== root || !isWithin(root, path)) throw new RangeError('Path escapes the ARENA2 folder.');
    const handle = await open(path, FS.O_RDONLY | (FS.O_NOFOLLOW ?? 0));
    try {
      const st = await handle.stat();
      if (!st.isFile()) throw new RangeError('Not a regular file.');
      const real = await realpath(path);
      if (nodePath.dirname(real) !== root) throw new RangeError('Path escapes the ARENA2 folder.');
      if (end > st.size) throw new RangeError('Range is past the end of the file.');
      const out = new Uint8Array(length);
      let done = 0;
      while (done < length) {
        const { bytesRead } = await handle.read(out, done, length - done, start + done);
        if (!bytesRead) throw new Error(`${name}: short read`);
        done += bytesRead;
      }
      return out;
    } finally {
      await handle.close();
    }
  }

  return { dir, manifest, read };
}

// ------------------------------------------------------------------------ install auto-detection

/** Library folders listed in Steam's libraryfolders.vdf. */
export function parseSteamLibraries(vdfText) {
  if (typeof vdfText !== 'string') return [];
  const out = [];
  for (const m of vdfText.matchAll(/"path"\s+"((?:[^"\\]|\\.)*)"/gi)) {
    const p = m[1].replace(/\\(.)/g, '$1');
    if (p && !p.includes('\0') && !out.includes(p)) out.push(p);
  }
  return out;
}

/** Steam installation roots for a platform (existence is not checked here). */
export function steamRoots({ platform = process.platform, env = process.env, home = '' } = {}) {
  const p = platform === 'win32' ? nodePath.win32 : nodePath.posix;
  const out = [];
  const add = (...parts) => {
    if (parts.every((x) => typeof x === 'string' && x)) out.push(p.join(...parts));
  };
  if (platform === 'win32') {
    add(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Steam');
    add(env.ProgramFiles || 'C:\\Program Files', 'Steam');
    for (const d of ['C', 'D', 'E', 'F']) add(`${d}:\\`, 'Steam');
  } else if (platform === 'darwin') {
    add(home, 'Library', 'Application Support', 'Steam');
  } else {
    add(env.XDG_DATA_HOME || p.join(home || '/', '.local', 'share'), 'Steam');
    add(home, '.steam', 'steam');
    add(home, '.steam', 'root');
    add(home, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam');
    add(home, '.var', 'app', 'com.valvesoftware.Steam', 'data', 'Steam');
    add(home, 'snap', 'steam', 'common', '.local', 'share', 'Steam');
  }
  return [...new Set(out)];
}

/**
 * Folders where a Daggerfall install (Steam, GOG, Bethesda.net, Daggerfall Unity's
 * DaggerfallGameFiles, DOSBox, Wine/Proton) commonly lives. Each is an install folder or an
 * ARENA2 folder; validateArena2Dir finds ARENA2 beneath it. Pure: touches no disk.
 * @returns {{ path: string, source: string }[]} ordered by likelihood, without duplicates
 */
export function candidateInstallDirs({ platform = process.platform, env = process.env, home = '', steamLibraries = [] } = {}) {
  const p = platform === 'win32' ? nodePath.win32 : nodePath.posix;
  const out = [];
  const seen = new Set();
  const add = (source, ...parts) => {
    if (!parts.every((x) => typeof x === 'string' && x)) return;
    const path = p.join(...parts);
    if (!p.isAbsolute(path)) return;
    const key = platform === 'linux' ? path : path.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ path, source });
  };

  for (const lib of [...steamRoots({ platform, env, home }), ...steamLibraries]) {
    add('Steam', lib, 'steamapps', 'common', STEAM_APP_DIR);
    if (platform === 'linux') add('Steam (Proton)', lib, 'steamapps', 'compatdata', STEAM_APP_ID, 'pfx', 'drive_c', 'DAGGER');
  }

  const loose = ['DaggerfallGameFiles', 'Daggerfall', 'DAGGER'];
  if (platform === 'win32') {
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const drives = [...new Set([String(env.SystemDrive || 'C:').slice(0, 1).toUpperCase(), 'C', 'D', 'E', 'F'])].map((d) => `${d}:\\`);
    for (const d of drives) add('Steam', d, 'SteamLibrary', 'steamapps', 'common', STEAM_APP_DIR);
    for (const d of drives) {
      add('GOG', d, 'GOG Games', 'Daggerfall');
      add('GOG', d, 'GOG Games', 'The Elder Scrolls II - Daggerfall');
      add('GOG', d, 'GOG Games', 'Daggerfall Unity - GOG Cut');
    }
    for (const base of [pf86, pf]) {
      add('GOG', base, 'GOG Galaxy', 'Games', 'Daggerfall');
      add('GOG', base, 'GOG Galaxy', 'Games', 'Daggerfall Unity - GOG Cut');
      add('Bethesda.net', base, 'Bethesda.net Launcher', 'games', STEAM_APP_DIR);
      add('Bethesda.net', base, 'Bethesda.net Launcher', 'games', 'Daggerfall');
      add('Bethesda.net', base, 'Bethesda Softworks', 'Daggerfall');
    }
    for (const d of drives) add('Bethesda.net', d, 'Bethesda.net Launcher', 'games', STEAM_APP_DIR);
    for (const sub of ['Documents', 'Downloads', 'Desktop', 'Games', '']) {
      for (const name of loose) add('Home folder', ...[home, sub, name].filter(Boolean));
    }
    for (const d of drives) {
      add('DOS install', d, 'DAGGER');
      for (const name of loose) add('Games folder', d, 'Games', name);
      add('Daggerfall Unity', d, 'DaggerfallGameFiles');
      add('DOSBox', d, 'DOSGames', 'DAGGER');
    }
  } else if (platform === 'darwin') {
    for (const sub of ['Documents', 'Downloads', 'Desktop', 'Games', 'Applications', '']) {
      for (const name of loose) add('Home folder', ...[home, sub, name].filter(Boolean));
    }
    for (const name of loose) add('Applications', '/Applications', name);
    add('Applications', '/Applications', 'Daggerfall Unity', 'DaggerfallGameFiles');
    add('GOG', home, 'GOG Games', 'Daggerfall');
    add('GOG', '/Applications', 'Daggerfall.app', 'Contents', 'Resources', 'game');
    add('GOG', '/Applications', 'The Elder Scrolls II Daggerfall.app', 'Contents', 'Resources', 'game');
    add('Daggerfall Unity', home, 'Library', 'Application Support', 'Daggerfall Unity', 'DaggerfallGameFiles');
    add('DOSBox', home, 'DOSGames', 'DAGGER');
    add('Wine', home, '.wine', 'drive_c', 'DAGGER');
  } else {
    add('GOG', home, 'GOG Games', 'Daggerfall');
    add('GOG', home, 'GOG Games', 'The Elder Scrolls II Daggerfall');
    for (const name of ['Daggerfall', 'The Elder Scrolls II Daggerfall', 'Daggerfall Unity - GOG Cut']) {
      add('Heroic', home, 'Games', 'Heroic', name);
    }
    add('Lutris', home, 'Games', 'gog', 'daggerfall');
    add('Lutris', home, 'Games', 'daggerfall', 'drive_c', 'GOG Games', 'Daggerfall');
    for (const sub of ['', 'Games', 'Documents', 'Downloads', 'Desktop']) {
      for (const name of loose) add('Home folder', ...[home, sub, name].filter(Boolean));
    }
    add('Wine', home, '.wine', 'drive_c', 'DAGGER');
    add('Wine', home, '.wine', 'drive_c', 'GOG Games', 'Daggerfall');
    add('DOSBox', home, '.dosbox', 'DAGGER');
    add('DOSBox', home, 'dos', 'DAGGER');
    add('Shared data', env.XDG_DATA_HOME || p.join(home || '/', '.local', 'share'), 'daggerfall');
    add('System', '/usr', 'share', 'games', 'daggerfall');
    add('System', '/usr', 'local', 'share', 'games', 'daggerfall');
    add('System', '/opt', 'daggerfall');
  }
  return out;
}

/**
 * Probe this computer for Daggerfall installs.
 * @returns {Promise<{ dir: string, source: string, fileCount: number }[]>} validated ARENA2 folders
 */
export async function detectArena2({ platform = process.platform, env = process.env, home = '', limit = 8 } = {}) {
  const libraries = [];
  for (const root of steamRoots({ platform, env, home })) {
    for (const rel of [['steamapps', 'libraryfolders.vdf'], ['config', 'libraryfolders.vdf']]) {
      try {
        const text = await readFile(nodePath.join(root, ...rel), 'utf8');
        for (const lib of parseSteamLibraries(text)) if (nodePath.isAbsolute(lib)) libraries.push(lib);
      } catch { /* no Steam here */ }
    }
  }
  const found = [];
  const seen = new Set();
  for (const c of candidateInstallDirs({ platform, env, home, steamLibraries: libraries })) {
    if (found.length >= limit) break;
    // Exact path first; on case-sensitive disks also accept "dagger/arena2", "~/games/daggerfall".
    const path = await resolvePathIgnoringCase(c.path);
    if (!path) continue;
    const res = await validateArena2Dir(path);
    if (!res.ok || seen.has(res.dir)) continue;
    seen.add(res.dir);
    found.push({ dir: res.dir, source: c.source, fileCount: res.fileCount });
  }
  return found;
}
