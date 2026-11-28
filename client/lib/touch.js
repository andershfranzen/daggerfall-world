// Phone & tablet play: ergonomic virtual thumbstick, touch look + tap-to-interact,
// responsive action cluster, quick-drawer pills, touch settings, and local ARENA2 .zip archive loader.
// Pure ZIP parser, thumbstick math, look math, gesture classifier, layout detector, and preference
// helpers are 100% DOM-free so they run cleanly under `node --test`.

import { selectArena2 } from './files.js';
import { createPixelIcon, TOUCH_ICON_GRIDS, renderPixelIconMarkup } from './touch-icons.js';

export { TOUCH_ICON_GRIDS, renderPixelIconMarkup };

const ZIP_EOCD_SIG = 0x06054b50;
const ZIP_CD_SIG = 0x02014b50;
const ZIP_LOCAL_SIG = 0x04034b50;

export const DEFAULT_STICK_RADIUS = 56;
export const DEFAULT_STICK_DEADZONE = 0.14;
export const AUTO_SPRINT_THRESHOLD = 0.85;
export const TOUCH_PITCH_LIMIT = 1.35;
export const TOUCH_BASE_LOOK_SENS = 0.0055;
export const TAP_MAX_DURATION_MS = 180;
export const TAP_MAX_DISTANCE_PX = 10;
export const TOUCH_PREFS_KEY = 'dfw.touch.prefs.v1';

export const DEFAULT_TOUCH_PREFS = Object.freeze({
  mode: 'auto', // 'auto' | 'on' | 'off'
  sensitivity: 1,
  scale: 1,
  leftHanded: false,
});

// ------------------------------------------------------------------ pure ZIP loader (Stored + Deflate)

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'function') {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const res = new Response(ds.readable);
    return new Uint8Array(await res.arrayBuffer());
  }
  // Node.js runtime fallback for unit tests
  const zlib = await import('node:zlib');
  return new Uint8Array(zlib.inflateRawSync(bytes));
}

/**
 * Parse a ZIP archive ArrayBuffer / Uint8Array into entry descriptors without extracting bytes yet.
 * Supports method 0 (Stored) and method 8 (Deflate).
 */
export function parseZipEntries(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 22) throw new Error('ZIP archive is too small.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory record (up to 65KB comment).
  const minPos = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === ZIP_EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a valid ZIP archive (missing central directory).');

  const totalEntries = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder('utf-8');
  const entries = [];
  let p = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== ZIP_CD_SIG) {
      throw new Error('Corrupt ZIP central directory.');
    }
    const method = view.getUint16(p + 10, true);
    const compressedSize = view.getUint32(p + 20, true);
    const uncompressedSize = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const path = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen)).replace(/\\/g, '/');
    p += 46 + nameLen + extraLen + commentLen;
    if (path.endsWith('/')) continue; // skip directories
    entries.push({ path, name: path.split('/').pop(), method, compressedSize, uncompressedSize, localOffset });
  }
  return entries;
}

/** Extract a single entry's raw bytes from a ZIP buffer. */
export async function extractZipEntryBytes(input, entry) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const off = entry.localOffset;
  if (off + 30 > bytes.length || view.getUint32(off, true) !== ZIP_LOCAL_SIG) {
    throw new Error(`Corrupt local header for ${entry.path}`);
  }
  const nameLen = view.getUint16(off + 26, true);
  const extraLen = view.getUint16(off + 28, true);
  const dataStart = off + 30 + nameLen + extraLen;
  const slice = bytes.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) return new Uint8Array(slice);
  if (entry.method === 8) return inflateRaw(slice);
  throw new Error(`Unsupported ZIP compression method ${entry.method} for ${entry.path}`);
}

/**
 * Load ARENA2 files from a local .zip File or ArrayBuffer/Uint8Array.
 * Returns a selectArena2-compatible result `{ files, dir, total, missing, problem, fromZip: true }`.
 */
export async function extractArena2FromZip(zipInput) {
  const buf = zipInput && typeof zipInput.arrayBuffer === 'function'
    ? new Uint8Array(await zipInput.arrayBuffer())
    : (zipInput instanceof Uint8Array ? zipInput : new Uint8Array(zipInput));
  const entries = parseZipEntries(buf);
  const items = [];
  for (const entry of entries) {
    if (entry.method !== 0 && entry.method !== 8) continue;
    const raw = await extractZipEntryBytes(buf, entry);
    const file = typeof File === 'function'
      ? new File([raw], entry.name, { type: 'application/octet-stream' })
      : {
        name: entry.name,
        size: raw.byteLength,
        lastModified: 0,
        async arrayBuffer() { return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength); },
        slice(a, b) {
          const sub = raw.subarray(a, b);
          return { async arrayBuffer() { return sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength); } };
        },
      };
    items.push({ file, path: entry.path });
  }
  const sel = selectArena2(items);
  return { ...sel, fromZip: true };
}

// ------------------------------------------------------------------ pure virtual touch math & helpers

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function isTouchDevice(env) {
  if (env && typeof env === 'object') {
    const coarse = typeof env.matchMedia === 'function'
      ? Boolean(env.matchMedia('(pointer: coarse)')?.matches)
      : Boolean(env.coarsePointer);
    return Boolean(coarse || (env.maxTouchPoints || 0) > 0);
  }
  if (typeof window === 'undefined') return false;
  return Boolean(window.matchMedia?.('(pointer: coarse)')?.matches || (navigator.maxTouchPoints || 0) > 0);
}

/**
 * Compute normalized virtual joystick vector `{ forward, strafe, running, magnitude, clampedX, clampedY }`
 * from pointer offset `(dx, dy)` inside a circular pad of `radius` px.
 * Deadzone zeroes tiny jitter; radial clamping bounds the knob to the ring; outer ring `> 0.85` engages auto-sprint.
 */
export function computeStickVector(
  dx,
  dy,
  radius = DEFAULT_STICK_RADIUS,
  deadzone = DEFAULT_STICK_DEADZONE,
  sprintThreshold = AUTO_SPRINT_THRESHOLD,
) {
  const r = Math.max(10, Number.isFinite(radius) ? radius : DEFAULT_STICK_RADIUS);
  const dz = clamp(Number.isFinite(deadzone) ? deadzone : DEFAULT_STICK_DEADZONE, 0, 0.8);
  const sprint = clamp(Number.isFinite(sprintThreshold) ? sprintThreshold : AUTO_SPRINT_THRESHOLD, dz + 0.05, 0.99);
  const sx = Number.isFinite(dx) ? dx : 0;
  const sy = Number.isFinite(dy) ? dy : 0;
  const dist = Math.hypot(sx, sy);
  const norm = Math.min(1, dist / r);
  if (norm <= dz || dist === 0) {
    return { forward: 0, strafe: 0, running: false, magnitude: 0, clampedX: 0, clampedY: 0 };
  }
  const scaled = clamp((norm - dz) / Math.max(0.05, 1 - dz), 0, 1);
  const ux = sx / dist;
  const uy = sy / dist;
  const clampedDist = Math.min(dist, r);
  return {
    forward: clamp(-uy * scaled, -1, 1),
    strafe: clamp(ux * scaled, -1, 1),
    running: norm > sprint,
    magnitude: scaled,
    clampedX: ux * clampedDist,
    clampedY: uy * clampedDist,
  };
}

/**
 * Map an analog stick vector into both analog movement axes and 8-way digital WASD + Sprint flags.
 */
export function mapStickToMoveKeys(vec, threshold = 0.22) {
  const forward = clamp(Number.isFinite(vec?.forward) ? vec.forward : 0, -1, 1);
  const strafe = clamp(Number.isFinite(vec?.strafe) ? vec.strafe : 0, -1, 1);
  const mag = Number.isFinite(vec?.magnitude) ? vec.magnitude : Math.min(1, Math.hypot(forward, strafe));
  const running = Boolean(vec?.running && mag > 0);
  const keys = { w: false, a: false, s: false, d: false, shift: running };
  if (mag < threshold) {
    return { forward, strafe, running: false, direction: 'idle', keys: { w: false, a: false, s: false, d: false, shift: false } };
  }
  // Angle in degrees: 0 = forward (N), +90 = right (E), -90 = left (W), +-180 = back (S)
  const deg = (Math.atan2(strafe, forward) * 180) / Math.PI;
  let direction = 'N';
  if (deg >= -22.5 && deg < 22.5) { direction = 'N'; keys.w = true; }
  else if (deg >= 22.5 && deg < 67.5) { direction = 'NE'; keys.w = true; keys.d = true; }
  else if (deg >= 67.5 && deg < 112.5) { direction = 'E'; keys.d = true; }
  else if (deg >= 112.5 && deg < 157.5) { direction = 'SE'; keys.s = true; keys.d = true; }
  else if (deg >= 157.5 || deg < -157.5) { direction = 'S'; keys.s = true; }
  else if (deg >= -157.5 && deg < -112.5) { direction = 'SW'; keys.s = true; keys.a = true; }
  else if (deg >= -112.5 && deg < -67.5) { direction = 'W'; keys.a = true; }
  else { direction = 'NW'; keys.w = true; keys.a = true; }

  return { forward, strafe, running, direction, keys };
}

/** Clamp camera pitch in radians to symmetric vertical limits. */
export function clampPitch(pitch, limit = TOUCH_PITCH_LIMIT) {
  const lim = Math.max(0.1, Number.isFinite(limit) ? Math.abs(limit) : TOUCH_PITCH_LIMIT);
  return clamp(Number.isFinite(pitch) ? pitch : 0, -lim, lim);
}

/**
 * Compute touch-look yaw/pitch delta with sensitivity scaling and vertical pitch clamping.
 */
export function computeLookDelta(dx, dy, options = {}) {
  const {
    sensitivity = 1,
    baseSens = TOUCH_BASE_LOOK_SENS,
    invertY = false,
    currentPitch = 0,
    pitchLimit = TOUCH_PITCH_LIMIT,
  } = options || {};
  const sens = clamp(Number.isFinite(sensitivity) ? sensitivity : 1, 0.2, 4) *
    (Number.isFinite(baseSens) && baseSens > 0 ? baseSens : TOUCH_BASE_LOOK_SENS);
  const rawDx = Number.isFinite(dx) ? dx : 0;
  const rawDy = Number.isFinite(dy) ? dy : 0;
  const yaw = rawDx * sens;
  const rawPitch = -rawDy * sens * (invertY ? -1 : 1);
  const basePitch = clampPitch(currentPitch, pitchLimit);
  const clampedPitch = clampPitch(basePitch + rawPitch, pitchLimit);
  return {
    yaw,
    pitch: clampedPitch - basePitch,
    clampedPitch,
  };
}

/**
 * Discriminate a short tap (< 180ms & < 10px travel) from a camera drag or stationary hold.
 * Passing `maxDistance` (peak excursion during pointermove) prevents drag-and-return false taps.
 */
export function classifyLookGesture(gesture, options = {}) {
  const {
    startX = 0,
    startY = 0,
    endX = startX,
    endY = startY,
    startTime = 0,
    endTime = startTime,
    maxDistance = 0,
  } = gesture || {};
  const maxTapMs = Number.isFinite(options?.maxTapMs) ? options.maxTapMs : TAP_MAX_DURATION_MS;
  const maxTapPx = Number.isFinite(options?.maxTapPx) ? options.maxTapPx : TAP_MAX_DISTANCE_PX;

  const endDist = Math.hypot(endX - startX, endY - startY);
  const distance = Math.max(endDist, Number.isFinite(maxDistance) ? maxDistance : 0);
  const durationMs = Math.max(0, endTime - startTime);

  if (durationMs < maxTapMs && distance < maxTapPx) {
    return { type: 'tap', distance, durationMs, triggersInteract: true };
  }
  if (distance >= maxTapPx) {
    return { type: 'drag', distance, durationMs, triggersInteract: false };
  }
  return { type: 'hold', distance, durationMs, triggersInteract: false };
}

/**
 * Determine responsive layout profile from viewport CSS pixel dimensions.
 * Returns `'phone-portrait' | 'phone-landscape' | 'tablet'`.
 */
export function detectLayoutProfile(width, height) {
  const w = Number.isFinite(width) && width > 0 ? width : 390;
  const h = Number.isFinite(height) && height > 0 ? height : 844;
  if (Math.min(w, h) >= 600) return 'tablet';
  return w >= h ? 'phone-landscape' : 'phone-portrait';
}

/** Normalize persisted touch preferences with safe defaults and numeric bounds. */
export function normalizeTouchPrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const mode = src.mode === 'on' || src.mode === 'off' || src.mode === 'auto'
    ? src.mode
    : DEFAULT_TOUCH_PREFS.mode;
  const sensitivity = Number.isFinite(Number(src.sensitivity))
    ? Math.round(clamp(Number(src.sensitivity), 0.3, 2.5) * 100) / 100
    : DEFAULT_TOUCH_PREFS.sensitivity;
  const scale = Number.isFinite(Number(src.scale))
    ? Math.round(clamp(Number(src.scale), 0.75, 1.4) * 100) / 100
    : DEFAULT_TOUCH_PREFS.scale;
  const leftHanded = src.leftHanded === true;
  return { mode, sensitivity, scale, leftHanded };
}

export function loadTouchPrefs(storage) {
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!store || typeof store.getItem !== 'function') return { ...DEFAULT_TOUCH_PREFS };
  try {
    const raw = store.getItem(TOUCH_PREFS_KEY);
    if (!raw) return { ...DEFAULT_TOUCH_PREFS };
    return normalizeTouchPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_TOUCH_PREFS };
  }
}

export function saveTouchPrefs(prefs, storage) {
  const normalized = normalizeTouchPrefs(prefs);
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (store && typeof store.setItem === 'function') {
    try { store.setItem(TOUCH_PREFS_KEY, JSON.stringify(normalized)); } catch { /* private mode / quota */ }
  }
  return normalized;
}

/** Parse `?touch=1|0|on|off|true|false` query override. Returns `'on' | 'off' | null`. */
export function parseTouchQueryOverride(search) {
  if (!search || typeof search !== 'string') return null;
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const val = params.get('touch');
    if (val === null) return null;
    const norm = val.trim().toLowerCase();
    if (norm === '1' || norm === 'on' || norm === 'true' || norm === '') return 'on';
    if (norm === '0' || norm === 'off' || norm === 'false') return 'off';
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolve whether touch controls should be shown, honoring URL override, persisted mode,
 * shell setting, and hardware coarse-pointer / touch-point auto-detection.
 */
export function resolveTouchEnabled({
  prefs = DEFAULT_TOUCH_PREFS,
  querySearch = '',
  shellTouchControls = false,
  coarsePointer = false,
  maxTouchPoints = 0,
} = {}) {
  const q = parseTouchQueryOverride(querySearch);
  if (q === 'on') return true;
  if (q === 'off') return false;

  const p = normalizeTouchPrefs(prefs);
  if (p.mode === 'on') return true;
  if (p.mode === 'off') return false;
  if (shellTouchControls === true) return true;
  return Boolean(coarsePointer || (maxTouchPoints || 0) > 0);
}

export function createTouchState() {
  let lookYaw = 0;
  let lookPitch = 0;
  const state = {
    move: { forward: 0, strafe: 0, running: false },
    addLook(dx, dy, sens = TOUCH_BASE_LOOK_SENS, invertY = false) {
      lookYaw += dx * sens;
      lookPitch -= dy * sens * (invertY ? -1 : 1);
    },
    addLookDelta(delta) {
      if (!delta) return;
      if (Number.isFinite(delta.yaw)) lookYaw += delta.yaw;
      if (Number.isFinite(delta.pitch)) lookPitch += delta.pitch;
    },
    consumeLook() {
      const out = { yaw: lookYaw, pitch: lookPitch };
      lookYaw = 0;
      lookPitch = 0;
      return out;
    },
    reset() {
      state.move = { forward: 0, strafe: 0, running: false };
      lookYaw = 0;
      lookPitch = 0;
    },
  };
  return state;
}

// ------------------------------------------------------------------ DOM helpers & stylesheet loader

function loadTouchStyles() {
  if (typeof document === 'undefined' || document.querySelector('link[data-touch-css]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('./touch.css', import.meta.url).href;
  link.dataset.touchCss = '';
  document.head.append(link);
}

const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'dataset') Object.assign(n.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat(Infinity)) {
    if (c !== null && c !== undefined && c !== false) {
      n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
  }
  return n;
};

// ------------------------------------------------------------------ feature install (ZIP button + Touch HUD)

export function install(api) {
  loadTouchStyles();
  const touchState = createTouchState();
  api._touchState = touchState;

  let prefs = loadTouchPrefs();
  let overlay = null;
  let stickZone = null;
  let stickBase = null;
  let knob = null;
  let useBtnLabel = null;
  let crouchBtn = null;
  let settingsPopover = null;
  let settingsToggleBtn = null;
  let restorePill = null;
  let sprintingKeyHeld = false;
  let userDisabledInSession = false;

  const getBindings = () => api._shellContext?.settings?.bindings ?? {};
  const runCode = () => getBindings().run || 'ShiftLeft';

  function setSprintKey(active) {
    if (typeof window === 'undefined') return;
    const want = Boolean(active);
    if (want === sprintingKeyHeld) return;
    sprintingKeyHeld = want;
    const code = runCode();
    window.dispatchEvent(new KeyboardEvent(want ? 'keydown' : 'keyup', { code, bubbles: true, cancelable: true }));
  }

  function dispatchKey(code, holdMs = 70) {
    if (typeof window === 'undefined' || !code) return;
    window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }));
    if (holdMs > 0) {
      setTimeout(() => {
        window.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true }));
      }, holdMs);
    }
  }

  function triggerInteract() {
    const useBtn = document.getElementById('hud-use-btn');
    if (useBtn) useBtn.click();
    else dispatchKey(getBindings().interact || 'KeyG');
  }

  function triggerAttack() {
    const atkBtn = document.querySelector('#hud-bar [data-action="attack"]');
    if (atkBtn) atkBtn.click();
    else dispatchKey(getBindings().attack || 'Space');
  }

  function triggerCast() {
    dispatchKey('KeyV');
  }

  function spawnTapRipple(x, y) {
    if (!overlay || typeof document === 'undefined') return;
    const ring = el('span', { class: 'touch-tap-ripple', 'aria-hidden': 'true' });
    ring.style.left = `${x}px`;
    ring.style.top = `${y}px`;
    overlay.append(ring);
    setTimeout(() => ring.remove(), 380);
  }

  // ---- 1. Local ARENA2 .zip loader wired onto the landing drop panel
  function attachZipLoader() {
    if (typeof document === 'undefined') return;
    const actions = document.querySelector('#data-drop .drop-actions');
    const dataInput = document.getElementById('data-input');
    const dataStatus = document.getElementById('data-status');
    const drop = document.getElementById('data-drop');
    if (!actions || document.getElementById('data-pick-zip')) return;

    const zipInput = el('input', { id: 'data-zip-input', type: 'file', accept: '.zip,application/zip', hidden: true });
    const zipBtn = el('button', {
      id: 'data-pick-zip',
      type: 'button',
      class: 'btn btn-small',
      onclick: () => zipInput.click(),
      text: 'Load ARENA2 .zip…',
    });

    async function handleZipFile(file) {
      if (!file) return;
      if (dataStatus) dataStatus.textContent = `Extracting “${file.name}” locally in this browser…`;
      try {
        const res = await extractArena2FromZip(file);
        if (res.problem) {
          if (dataStatus) dataStatus.textContent = res.problem;
          if (drop) drop.dataset.state = 'error';
          return;
        }
        if (dataInput && typeof DataTransfer === 'function') {
          const dt = new DataTransfer();
          for (const f of res.files) dt.items.add(f);
          dataInput.files = dt.files;
          dataInput.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          api.files = res.files;
          api.emit('assets', res.files);
        }
      } catch (err) {
        if (dataStatus) dataStatus.textContent = `Could not read ZIP archive: ${err.message}`;
        if (drop) drop.dataset.state = 'error';
      }
    }

    zipInput.addEventListener('change', () => {
      const f = zipInput.files?.[0];
      zipInput.value = '';
      if (f) handleZipFile(f);
    });
    drop?.addEventListener('drop', (e) => {
      const file = [...(e.dataTransfer?.files ?? [])].find((f) => /\.zip$/i.test(f.name));
      if (!file) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      handleZipFile(file);
    }, true);

    actions.append(zipBtn, zipInput);
  }

  // ---- 2. Preferences & Layout Profile Sync
  function currentLayoutProfile() {
    if (typeof window === 'undefined') return 'phone-landscape';
    return detectLayoutProfile(window.innerWidth, window.innerHeight);
  }

  function applyPrefsToOverlay() {
    if (typeof document === 'undefined') return;
    const profile = currentLayoutProfile();
    if (overlay) {
      overlay.style.setProperty('--touch-scale', String(prefs.scale));
      overlay.dataset.touchLayout = profile;
      overlay.dataset.touchHanded = prefs.leftHanded ? 'left' : 'right';
    }
    if (document.body) {
      document.body.dataset.touchLayout = profile;
      document.body.dataset.touchHanded = prefs.leftHanded ? 'left' : 'right';
    }
  }

  function setPrefs(patch) {
    prefs = saveTouchPrefs({ ...prefs, ...patch });
    if (patch?.mode === 'off') userDisabledInSession = true;
    else if (patch?.mode === 'on' || patch?.mode === 'auto') userDisabledInSession = false;
    applyPrefsToOverlay();
    renderSettingsBody();
    syncOverlay();
    return prefs;
  }

  // ---- 3. Touch Settings Popover
  function renderSettingsBody() {
    if (!settingsPopover) return;
    const profile = currentLayoutProfile();
    settingsPopover.replaceChildren(
      el('div', { class: 'touch-settings-head' },
        el('h3', { class: 'touch-settings-title', text: 'Touch Controls' }),
        el('button', {
          type: 'button',
          class: 'touch-settings-close',
          'aria-label': 'Close touch settings',
          onclick: () => toggleSettings(false),
          text: 'Done',
        }),
      ),
      el('div', { class: 'touch-set-row' },
        el('span', { class: 'touch-set-label' }, 'Mode', el('span', { class: 'touch-set-val', text: prefs.mode })),
        el('div', { class: 'touch-mode-group', role: 'group', 'aria-label': 'Touch mode' },
          ...['auto', 'on', 'off'].map((m) => el('button', {
            type: 'button',
            class: 'touch-mode-btn',
            'aria-pressed': String(prefs.mode === m),
            onclick: () => {
              if (m === 'off') toggleSettings(false);
              setPrefs({ mode: m });
            },
            text: m,
          })),
        ),
      ),
      el('div', { class: 'touch-set-row' },
        el('label', { class: 'touch-set-label', for: 'touch-opt-sens' },
          'Look Sensitivity',
          el('span', { class: 'touch-set-val', id: 'touch-opt-sens-val', text: `${prefs.sensitivity.toFixed(2)}×` }),
        ),
        el('input', {
          id: 'touch-opt-sens',
          class: 'touch-range',
          type: 'range',
          min: '0.3',
          max: '2.5',
          step: '0.05',
          value: String(prefs.sensitivity),
          oninput: (ev) => {
            const v = Number(ev.target.value);
            prefs = saveTouchPrefs({ ...prefs, sensitivity: v });
            const out = document.getElementById('touch-opt-sens-val');
            if (out) out.textContent = `${prefs.sensitivity.toFixed(2)}×`;
          },
        }),
      ),
      el('div', { class: 'touch-set-row' },
        el('label', { class: 'touch-set-label', for: 'touch-opt-scale' },
          'Control Scale',
          el('span', { class: 'touch-set-val', id: 'touch-opt-scale-val', text: `${Math.round(prefs.scale * 100)}%` }),
        ),
        el('input', {
          id: 'touch-opt-scale',
          class: 'touch-range',
          type: 'range',
          min: '0.75',
          max: '1.4',
          step: '0.05',
          value: String(prefs.scale),
          oninput: (ev) => {
            const v = Number(ev.target.value);
            prefs = saveTouchPrefs({ ...prefs, scale: v });
            applyPrefsToOverlay();
            const out = document.getElementById('touch-opt-scale-val');
            if (out) out.textContent = `${Math.round(prefs.scale * 100)}%`;
          },
        }),
      ),
      el('label', { class: 'touch-check' },
        el('input', {
          id: 'touch-opt-left',
          type: 'checkbox',
          checked: prefs.leftHanded,
          onchange: (ev) => setPrefs({ leftHanded: Boolean(ev.target.checked) }),
        }),
        'Left-handed layout (swap stick & actions)',
      ),
      el('div', { class: 'touch-settings-foot' },
        el('span', { class: 'touch-profile-badge', text: profile }),
        el('button', {
          type: 'button',
          class: 'touch-settings-close',
          onclick: () => setPrefs({ ...DEFAULT_TOUCH_PREFS, mode: prefs.mode }),
          text: 'Reset',
        }),
      ),
    );
  }

  function toggleSettings(force) {
    if (!settingsPopover) return;
    const next = typeof force === 'boolean' ? force : settingsPopover.hidden;
    if (next) renderSettingsBody();
    settingsPopover.hidden = !next;
    settingsToggleBtn?.setAttribute('aria-expanded', String(next));
  }

  // ---- 4. Complete Phone & Tablet Touch Controls HUD Overlay
  function ensureOverlay() {
    if (typeof document === 'undefined') return null;
    if (overlay) return overlay;
    const hud = document.getElementById('hud');
    if (!hud) return null;

    // -- Floating Left Virtual Thumbstick (1996 chiseled granite D-pad recess)
    knob = el('div', { class: 'touch-stick-knob', 'aria-hidden': 'true' },
      el('span', { class: 'touch-stick-gem', 'aria-hidden': 'true' }),
    );
    const sprintRing = el('div', { class: 'touch-stick-sprint-ring', 'aria-hidden': 'true' });
    const sprintTag = el('span', { class: 'touch-stick-sprint-tag', 'aria-hidden': 'true' },
      createPixelIcon('sprint', { size: 12, className: 'touch-px-icon touch-sprint-icon' }),
      el('span', { text: 'RUN' }),
    );
    const dirs = el('div', { class: 'touch-stick-dirs', 'aria-hidden': 'true' },
      el('span', { class: 'touch-dir touch-dir-n' }),
      el('span', { class: 'touch-dir touch-dir-e' }),
      el('span', { class: 'touch-dir touch-dir-s' }),
      el('span', { class: 'touch-dir touch-dir-w' }),
    );
    stickBase = el('div', { class: 'touch-stick-base', 'aria-hidden': 'true' }, sprintRing, dirs, sprintTag, knob);
    stickZone = el('div', {
      id: 'touch-stick',
      class: 'touch-stick-zone',
      role: 'application',
      'aria-label': 'Virtual movement thumbstick',
    }, stickBase);

    let stickDrag = null;

    function resetStickVisual() {
      stickBase.classList.remove('is-active', 'is-sprinting');
      stickBase.style.left = '';
      stickBase.style.top = '';
      stickBase.style.right = '';
      stickBase.style.bottom = '';
      knob.style.transform = '';
      touchState.move = { forward: 0, strafe: 0, running: false };
      setSprintKey(false);
    }

    function updateStick(clientX, clientY) {
      if (!stickDrag) return;
      const v = computeStickVector(clientX - stickDrag.cx, clientY - stickDrag.cy, stickDrag.radius);
      touchState.move = { forward: v.forward, strafe: v.strafe, running: v.running };
      knob.style.transform = `translate3d(${v.clampedX.toFixed(1)}px, ${v.clampedY.toFixed(1)}px, 0)`;
      stickBase.classList.toggle('is-sprinting', v.running);
      setSprintKey(v.running);
    }

    stickZone.addEventListener('pointerdown', (e) => {
      if (e.button && e.button !== 0) return;
      e.preventDefault();
      if (settingsPopover && !settingsPopover.hidden) toggleSettings(false);
      const zoneRect = stickZone.getBoundingClientRect();
      const baseRect = stickBase.getBoundingClientRect();
      const radius = Math.max(36, baseRect.width / 2 || DEFAULT_STICK_RADIUS);
      // Dynamically anchor floating thumbstick at finger origin, clamped inside the left zone.
      const relX = clamp(e.clientX - zoneRect.left, radius + 6, Math.max(radius + 6, zoneRect.width - radius - 6));
      const relY = clamp(e.clientY - zoneRect.top, radius + 6, Math.max(radius + 6, zoneRect.height - radius - 6));
      stickBase.style.left = `${relX - radius}px`;
      stickBase.style.top = `${relY - radius}px`;
      stickBase.style.right = 'auto';
      stickBase.style.bottom = 'auto';
      stickBase.classList.add('is-active');

      stickDrag = {
        id: e.pointerId,
        cx: zoneRect.left + relX,
        cy: zoneRect.top + relY,
        radius,
      };
      try { stickZone.setPointerCapture?.(e.pointerId); } catch { /* synthetic pointer */ }
      updateStick(e.clientX, e.clientY);
    });
    stickZone.addEventListener('pointermove', (e) => {
      if (!stickDrag || e.pointerId !== stickDrag.id) return;
      e.preventDefault();
      updateStick(e.clientX, e.clientY);
    });
    const endStick = (e) => {
      if (!stickDrag || e.pointerId !== stickDrag.id) return;
      stickDrag = null;
      resetStickVisual();
    };
    stickZone.addEventListener('pointerup', endStick);
    stickZone.addEventListener('pointercancel', endStick);
    stickZone.addEventListener('lostpointercapture', endStick);

    // -- Full-Height Right Touch-Look Zone (drag to look + short-tap interact)
    const lookZone = el('div', {
      id: 'touch-look',
      class: 'touch-look-zone',
      'aria-label': 'Look around touch area — short tap to interact',
    });

    let lookDrag = null;
    lookZone.addEventListener('pointerdown', (e) => {
      if (e.button && e.button !== 0) return;
      e.preventDefault();
      if (settingsPopover && !settingsPopover.hidden) toggleSettings(false);
      lookDrag = {
        id: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        x: e.clientX,
        y: e.clientY,
        startTime: performance.now(),
        maxDistance: 0,
      };
      try { lookZone.setPointerCapture?.(e.pointerId); } catch { /* synthetic pointer */ }
    });
    lookZone.addEventListener('pointermove', (e) => {
      if (!lookDrag || e.pointerId !== lookDrag.id) return;
      e.preventDefault();
      const dx = e.clientX - lookDrag.x;
      const dy = e.clientY - lookDrag.y;
      lookDrag.x = e.clientX;
      lookDrag.y = e.clientY;
      const excursion = Math.hypot(e.clientX - lookDrag.startX, e.clientY - lookDrag.startY);
      if (excursion > lookDrag.maxDistance) lookDrag.maxDistance = excursion;

      const s = api._shellContext?.settings;
      const combinedSens = (s?.sensitivity ?? 1) * prefs.sensitivity;
      const currentPitch = Number.isFinite(api.camera?.pitch) ? api.camera.pitch : 0;
      const delta = computeLookDelta(dx, dy, {
        sensitivity: combinedSens,
        invertY: Boolean(s?.invertY),
        currentPitch,
      });
      touchState.addLookDelta(delta);
    });
    const endLook = (e) => {
      if (!lookDrag || e.pointerId !== lookDrag.id) return;
      const drag = lookDrag;
      lookDrag = null;
      if (e.type === 'pointerup') {
        const gesture = classifyLookGesture({
          startX: drag.startX,
          startY: drag.startY,
          endX: e.clientX,
          endY: e.clientY,
          startTime: drag.startTime,
          endTime: performance.now(),
          maxDistance: drag.maxDistance,
        });
        if (gesture.triggersInteract) {
          spawnTapRipple(e.clientX, e.clientY);
          triggerInteract();
        }
      }
    };
    lookZone.addEventListener('pointerup', endLook);
    lookZone.addEventListener('pointercancel', endLook);
    lookZone.addEventListener('lostpointercapture', endLook);

    // -- Right-Side Ergonomic Action Cluster (Attack, Use/Interact G, Jump, Cast Spell, Crouch/Sneak)
    function makeActionBtn({ id, label, iconName, iconSize = 20, keyHint, onTap, onHoldStart, onHoldEnd, ariaLabel }) {
      const labelEl = el('span', { class: 'touch-btn-label', text: label });
      const iconEl = iconName ? createPixelIcon(iconName, { size: iconSize, className: 'touch-px-icon touch-btn-icon' }) : null;
      const btn = el('button', {
        type: 'button',
        id: `touch-${id}`,
        class: 'touch-btn',
        'aria-label': ariaLabel || label,
      },
        iconEl ? el('span', { class: 'touch-btn-glyph', 'aria-hidden': 'true' }, iconEl) : null,
        labelEl,
        keyHint ? el('span', { class: 'touch-btn-key', 'aria-hidden': 'true', text: keyHint }) : null,
      );
      if (onHoldStart) {
        let heldId = null;
        btn.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          heldId = e.pointerId;
          btn.classList.add('is-pressed');
          try { btn.setPointerCapture?.(e.pointerId); } catch { /* synthetic pointer */ }
          onHoldStart();
        });
        const release = (e) => {
          if (heldId === null || (e.pointerId !== undefined && e.pointerId !== heldId)) return;
          heldId = null;
          btn.classList.remove('is-pressed');
          onHoldEnd?.();
        };
        btn.addEventListener('pointerup', release);
        btn.addEventListener('pointercancel', release);
        btn.addEventListener('lostpointercapture', release);
      } else {
        btn.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          btn.classList.add('is-pressed');
          onTap?.();
        });
        const release = () => btn.classList.remove('is-pressed');
        btn.addEventListener('pointerup', release);
        btn.addEventListener('pointercancel', release);
      }
      return { btn, labelEl };
    }

    const attack = makeActionBtn({
      id: 'attack',
      label: 'Attack',
      iconName: 'attack',
      iconSize: 26,
      ariaLabel: 'Attack',
      onTap: triggerAttack,
    });
    const use = makeActionBtn({
      id: 'use',
      label: 'Use',
      iconName: 'use',
      iconSize: 20,
      keyHint: 'G',
      ariaLabel: 'Use or interact (G)',
      onTap: triggerInteract,
    });
    useBtnLabel = use.labelEl;

    const jump = makeActionBtn({
      id: 'jump',
      label: 'Jump',
      iconName: 'jump',
      iconSize: 18,
      ariaLabel: 'Jump or swim up',
      onHoldStart: () => {
        const code = getBindings().jump || 'KeyZ';
        window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }));
      },
      onHoldEnd: () => {
        const code = getBindings().jump || 'KeyZ';
        window.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true }));
      },
    });
    const cast = makeActionBtn({
      id: 'cast',
      label: 'Cast',
      iconName: 'cast',
      iconSize: 18,
      ariaLabel: 'Cast readied spell',
      onTap: triggerCast,
    });
    const crouch = makeActionBtn({
      id: 'crouch',
      label: 'Sneak',
      iconName: 'crouch',
      iconSize: 18,
      ariaLabel: 'Crouch or sneak',
      onHoldStart: () => {
        const code = getBindings().crouch || 'KeyX';
        window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }));
        setTimeout(syncDynamicLabels, 40);
      },
      onHoldEnd: () => {
        const code = getBindings().crouch || 'KeyX';
        window.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true }));
        setTimeout(syncDynamicLabels, 40);
      },
    });
    crouchBtn = crouch.btn;
    crouchBtn.setAttribute('aria-pressed', 'false');

    const actions = el('div', {
      class: 'touch-actions',
      role: 'group',
      'aria-label': 'Touch combat and movement actions',
    }, attack.btn, use.btn, jump.btn, cast.btn, crouch.btn);

    // -- Compact Top/Corner Quick-Drawer Pills (Journal, Map, Inventory, Rest, Touch Settings)
    const makePill = (id, label, iconName, onClick) => el('button', {
      type: 'button',
      id: `touch-pill-${id}`,
      class: `touch-pill${id === 'settings' ? ' touch-pill-settings' : ''}`,
      'aria-label': label,
      onclick: (e) => {
        e.stopPropagation();
        onClick();
      },
    },
      iconName ? el('span', { class: 'touch-pill-icon', 'aria-hidden': 'true' }, createPixelIcon(iconName, { size: 14, className: 'touch-px-icon' })) : null,
      el('span', { text: label }),
    );

    settingsToggleBtn = makePill('settings', 'Touch', 'settings', () => toggleSettings());
    settingsToggleBtn.setAttribute('aria-expanded', 'false');
    settingsToggleBtn.setAttribute('aria-controls', 'touch-settings-popover');

    const drawer = el('nav', {
      id: 'touch-drawer',
      class: 'touch-drawer',
      'aria-label': 'Quick menus',
    },
      makePill('journal', 'Journal', 'journal', () => api.togglePanel?.('journal')),
      makePill('map', 'Map', 'map', () => api.togglePanel?.('map')),
      makePill('inventory', 'Pack', 'inventory', () => api.togglePanel?.('inventory')),
      makePill('rest', 'Rest', 'rest', () => api.togglePanel?.('rest')),
      settingsToggleBtn,
    );

    settingsPopover = el('aside', {
      id: 'touch-settings-popover',
      class: 'touch-settings',
      role: 'dialog',
      'aria-label': 'Touch control settings',
      hidden: true,
    });

    overlay = el('div', {
      id: 'hud-touch',
      class: 'touch-overlay',
      hidden: true,
    }, stickZone, lookZone, actions, drawer, settingsPopover);

    hud.append(overlay);
    applyPrefsToOverlay();
    syncDynamicLabels();
    return overlay;
  }

  function ensureRestorePill() {
    if (typeof document === 'undefined') return null;
    if (restorePill) return restorePill;
    const hud = document.getElementById('hud');
    if (!hud) return null;
    restorePill = el('button', {
      id: 'touch-restore-btn',
      type: 'button',
      class: 'touch-restore-pill',
      hidden: true,
      'aria-label': 'Enable touch controls',
      onclick: () => setPrefs({ mode: 'on' }),
      text: '⚙ Touch',
    });
    hud.append(restorePill);
    return restorePill;
  }

  function syncDynamicLabels() {
    if (typeof document === 'undefined') return;
    if (useBtnLabel) {
      const hudUseName = document.querySelector('#hud-use-btn .bar-name')?.textContent?.trim();
      useBtnLabel.textContent = hudUseName || 'Use';
    }
    if (crouchBtn) {
      const crouching = api.movement?.stance === 'crouch' || api.character?.stance === 'crouch';
      crouchBtn.classList.toggle('is-active', Boolean(crouching));
      crouchBtn.setAttribute('aria-pressed', String(Boolean(crouching)));
    }
  }

  function isEnabledNow() {
    const querySearch = typeof window !== 'undefined' ? window.location?.search || '' : '';
    const coarsePointer = typeof window !== 'undefined' ? Boolean(window.matchMedia?.('(pointer: coarse)')?.matches) : false;
    const maxTouchPoints = typeof navigator !== 'undefined' ? (navigator.maxTouchPoints || 0) : 0;
    const shellTouchControls = api._shellContext?.settings?.touchControls === true;
    return resolveTouchEnabled({ prefs, querySearch, shellTouchControls, coarsePointer, maxTouchPoints });
  }

  function syncOverlay() {
    if (typeof document === 'undefined') return;
    const enabled = isEnabledNow();
    const inGame = api.screen === 'game';
    const show = enabled && inGame && !api.modalOpen;

    if (document.body) {
      document.body.dataset.touchActive = show ? 'true' : 'false';
    }

    if (!show) {
      touchState.reset();
      setSprintKey(false);
      if (overlay) {
        overlay.hidden = true;
        if (stickBase) {
          stickBase.classList.remove('is-active', 'is-sprinting');
          stickBase.style.left = '';
          stickBase.style.top = '';
          stickBase.style.right = '';
          stickBase.style.bottom = '';
        }
        if (knob) knob.style.transform = '';
      }
      if (settingsPopover) settingsPopover.hidden = true;
      if (settingsToggleBtn) settingsToggleBtn.setAttribute('aria-expanded', 'false');
      // Show a discreet restore pill if the user explicitly switched touch off in-game
      if (inGame && !api.modalOpen && userDisabledInSession && prefs.mode === 'off') {
        const pill = ensureRestorePill();
        if (pill) pill.hidden = false;
      } else if (restorePill) {
        restorePill.hidden = true;
      }
      return;
    }

    if (restorePill) restorePill.hidden = true;
    const ov = ensureOverlay();
    if (ov) {
      applyPrefsToOverlay();
      syncDynamicLabels();
      ov.hidden = false;
    }
  }

  attachZipLoader();
  api.on('screen', syncOverlay);
  api.on('panel', syncOverlay);
  api.on('settingsChanged', syncOverlay);
  api.on('state', syncDynamicLabels);
  api.on('target', syncDynamicLabels);
  api.on('movement', syncDynamicLabels);

  if (typeof window !== 'undefined') {
    window.addEventListener('resize', applyPrefsToOverlay);
    window.addEventListener('orientationchange', applyPrefsToOverlay);
    window.addEventListener('blur', () => {
      touchState.reset();
      setSprintKey(false);
    });
    queueMicrotask(syncOverlay);
  }

  api.touch = {
    state: touchState,
    extractArena2FromZip,
    syncOverlay,
    getPrefs: () => ({ ...prefs }),
    setPrefs,
    getLayoutProfile: currentLayoutProfile,
    isEnabled: isEnabledNow,
  };
  return api.touch;
}

export default { name: 'touch', install };
