// Desktop client only: read the player's ARENA2 folder through the native bridge the desktop app
// exposes as window.dfwDesktop (desktop/src/preload.cjs), so the world loads on launch without a
// folder prompt. In a browser the bridge does not exist and every function here is a no-op.
//
// As with the localhost convenience (local-assets.js) only a listing is fetched up front; bytes
// are read lazily, per range, when a game reader asks. Nothing is uploaded or copied.
import { LocalFile } from './local-assets.js';

const NAME_RE = /^\$?[\w-]{1,16}\.\w{1,3}$/;
const DIR_RE = /^[\w .()'-]{1,64}$/;
const CHUNK = 32 * 1024 * 1024; // keep each bridge message bounded
const CACHE_BUDGET = 96 * 1024 * 1024; // whole-file reads kept for re-use (textures, palettes)
const CACHE_MAX_FILE = 16 * 1024 * 1024;

/** The desktop bridge, or null in a browser (or when the object is not the expected shape). */
export function desktopBridge(win = globalThis.window) {
  const b = win?.dfwDesktop;
  if (!b || b.isDesktop !== true) return null;
  const a = b.arena2;
  if (!a || typeof a.manifest !== 'function' || typeof a.read !== 'function') return null;
  return b;
}

function toArrayBuffer(data, expected) {
  let buf = null;
  if (data instanceof ArrayBuffer) buf = data;
  else if (ArrayBuffer.isView(data)) {
    buf = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
      ? data.buffer
      : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  }
  if (!buf || buf.byteLength !== expected) throw new Error('short read from the desktop bridge');
  return buf;
}

/** Byte source over bridge.arena2.read, shaped like the Source local-assets.js files expect. */
class BridgeSource {
  constructor(arena2) {
    this.arena2 = arena2;
    this.cache = new Map(); // name -> Promise<ArrayBuffer>
    this.cached = 0;
  }

  async read(name, start, end, total) {
    if (end <= start) return new ArrayBuffer(0);
    const whole = start === 0 && end === total;
    if (whole && this.cache.has(name)) return (await this.cache.get(name)).slice(0);
    const p = this.request(name, start, end);
    if (whole && total <= CACHE_MAX_FILE && this.cached + total <= CACHE_BUDGET) {
      this.cached += total;
      this.cache.set(name, p);
      p.catch(() => { this.cache.delete(name); this.cached -= total; });
      return (await p).slice(0);
    }
    return p;
  }

  async request(name, start, end) {
    if (end - start <= CHUNK) return toArrayBuffer(await this.arena2.read(name, start, end), end - start);
    const out = new Uint8Array(end - start);
    for (let at = start; at < end; at += CHUNK) {
      const stop = Math.min(at + CHUNK, end);
      out.set(new Uint8Array(toArrayBuffer(await this.arena2.read(name, at, stop), stop - at)), at - start);
    }
    return out.buffer;
  }
}

function filesFromManifest(bridge, body) {
  if (!body || body.ok !== true || !Array.isArray(body.files)) return null;
  const source = new BridgeSource(bridge.arena2);
  const dir = typeof body.dir === 'string' && DIR_RE.test(body.dir) ? body.dir : 'ARENA2';
  const files = body.files
    .filter((f) => f && typeof f.name === 'string' && NAME_RE.test(f.name) && Number.isSafeInteger(f.size) && f.size >= 0)
    .map((f) => new LocalFile(source, f, dir));
  return files.length ? { files, dir } : null;
}

/**
 * The ARENA2 folder remembered by the desktop app.
 * @returns {Promise<null | { files: LocalFile[], dir: string }>} null in a browser, or when no
 *   usable folder is set
 */
export async function discoverDesktopArena2({ bridge = desktopBridge() } = {}) {
  if (!bridge) return null;
  try {
    return filesFromManifest(bridge, await bridge.arena2.manifest());
  } catch {
    return null;
  }
}

/**
 * Open the desktop app's native folder picker; the choice is validated and remembered there.
 * @returns {Promise<{ files: LocalFile[], dir: string } | { canceled: true } | { problem: string }>}
 */
export async function chooseDesktopArena2({ bridge = desktopBridge() } = {}) {
  if (!bridge || typeof bridge.arena2.choose !== 'function') return { problem: 'The desktop folder picker is not available.' };
  let body;
  try {
    body = await bridge.arena2.choose();
  } catch {
    return { problem: 'Could not open the folder picker.' };
  }
  if (body?.reason === 'canceled') return { canceled: true };
  const found = filesFromManifest(bridge, body);
  if (found) return found;
  const problem = typeof body?.problem === 'string' && body.problem ? body.problem.slice(0, 300) : 'That folder does not contain the Daggerfall game files.';
  return { problem };
}
