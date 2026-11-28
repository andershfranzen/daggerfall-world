// In-World Co-op Pings: typed 3D beacons (rally, enemy, door, loot) rendered in the WebGL
// world via Renderer.addTranslucentPass, with projected billboard badges, compass marker
// dispatch (`dfw:compass-markers`), subtle HUD ping feed, Shift+V quick selector, and /ping.
import { createProgram } from '../render/renderer.js';

export const PING_KINDS = Object.freeze(['rally', 'enemy', 'door', 'loot']);

export const PING_META = Object.freeze({
  rally: Object.freeze({
    kind: 'rally',
    label: 'Rally',
    glyph: '⚑',
    key: '1',
    hex: '#f0c048',
    rgb: [0.96, 0.78, 0.28],
    hint: 'Gold banner — regroup here',
  }),
  enemy: Object.freeze({
    kind: 'enemy',
    label: 'Enemy',
    glyph: '⚔',
    key: '2',
    hex: '#e84848',
    rgb: [0.94, 0.28, 0.26],
    hint: 'Crimson target — hostile sighted',
  }),
  door: Object.freeze({
    kind: 'door',
    label: 'Door',
    glyph: '⛩',
    key: '3',
    hex: '#42d488',
    rgb: [0.26, 0.86, 0.54],
    hint: 'Emerald archway — passage or exit',
  }),
  loot: Object.freeze({
    kind: 'loot',
    label: 'Loot',
    glyph: '✦',
    key: '4',
    hex: '#f59b38',
    rgb: [0.98, 0.62, 0.22],
    hint: 'Amber star — treasure or supplies',
  }),
});

const DEFAULT_TTL_MS = 18_000;
const BEAM_HEIGHT = 13.5;
const BEAM_SEGMENTS = 8;
const RING_SEGMENTS = 24;
const MAX_VERTS = 16_384;
const FLOATS_PER_VERT = 7; // x, y, z, r, g, b, a

const BEACON_VS = `
attribute vec3 a_pos;
attribute vec4 a_col;
uniform mat4 u_vp;
varying vec4 v_col;
void main() {
  v_col = a_col;
  gl_Position = u_vp * vec4(a_pos, 1.0);
}`;

const BEACON_FS = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec4 v_col;
void main() {
  gl_FragColor = v_col;
}`;

const KIND_ALIASES = Object.freeze({
  rally: 'rally',
  flag: 'rally',
  here: 'rally',
  move: 'rally',
  enemy: 'enemy',
  foe: 'enemy',
  hostile: 'enemy',
  danger: 'enemy',
  attack: 'enemy',
  door: 'door',
  gate: 'door',
  exit: 'door',
  arch: 'door',
  archway: 'door',
  loot: 'loot',
  chest: 'loot',
  treasure: 'loot',
  star: 'loot',
});

/**
 * Pure `/ping` command parser (DOM-free, unit-testable in Node).
 * Supports:
 *   `/ping` -> `{ action: 'ping', kind: null, label: '' }` (smart/rally)
 *   `/ping enemy Watch the stairs` -> `{ action: 'ping', kind: 'enemy', label: 'Watch the stairs' }`
 *   `/ping Regroup at the inn` -> `{ action: 'ping', kind: 'rally', label: 'Regroup at the inn' }`
 *   `/ping clear` -> `{ action: 'clear' }`
 */
export function parsePingCommand(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^\/ping(?:\s|$)/i.test(trimmed)) return null;
  const rest = trimmed.slice(5).trim();
  if (!rest) return { action: 'ping', kind: null, label: '' };

  const sp = rest.search(/\s/);
  const first = (sp < 0 ? rest : rest.slice(0, sp)).toLowerCase();
  const tail = (sp < 0 ? '' : rest.slice(sp + 1)).replace(/\s+/g, ' ').trim().slice(0, 48);

  if (first === 'clear' || first === 'cancel' || first === 'remove') {
    return { action: 'clear' };
  }
  const mapped = KIND_ALIASES[first];
  if (mapped) {
    return { action: 'ping', kind: mapped, label: tail };
  }
  return { action: 'ping', kind: 'rally', label: rest.replace(/\s+/g, ' ').trim().slice(0, 48) };
}

/** True when the player currently has a readied spell bound to V in magic.js. */
export function hasReadiedSpell(state) {
  const m = state?.character?.magic;
  if (!m || typeof m !== 'object') return false;
  if (m.readySpell && typeof m.readySpell === 'object' && m.readySpell.name) return true;
  if (typeof m.selected === 'string' && m.selected.length > 0) return true;
  return false;
}

/**
 * Pure crosshair raycast helper using `camera`, `api.canSee`, and `api.groundAt`.
 * Matches Daggerfall World's exact camera convention (`yaw = 0` looks toward `-z`, `+yaw` toward `+x`).
 */
export function raycastCrosshair(api, { maxDist = 48, defaultDist = 14, step = 0.5 } = {}) {
  const cam = api?.camera;
  const footY = Number.isFinite(api?.movement?.y) ? api.movement.y : null;

  if (cam && [cam.x, cam.y, cam.z, cam.yaw].every(Number.isFinite)) {
    const pitch = Number.isFinite(cam.pitch) ? cam.pitch : 0;
    const cp = Math.cos(pitch);
    const dx = Math.sin(cam.yaw) * cp;
    const dy = Math.sin(pitch);
    const dz = -Math.cos(cam.yaw) * cp;

    const canSee = typeof api.canSee === 'function' ? api.canSee : null;
    const groundAt = typeof api.groundAt === 'function' ? api.groundAt : null;

    let hit = null;
    let prevX = cam.x;
    let prevY = cam.y;
    let prevZ = cam.z;
    let prevD = 0;

    for (let d = step; d <= maxDist; d += step) {
      const nx = cam.x + dx * d;
      const ny = cam.y + dy * d;
      const nz = cam.z + dz * d;

      const blocked = canSee
        ? canSee(prevX, prevZ, nx, nz, { y1: prevY, y2: ny, eye: 0, eye2: 0 }) === false
        : false;
      const groundY = groundAt ? groundAt(nx, nz, footY) : null;
      const hitGround = Number.isFinite(groundY) && ny <= groundY + 0.05;

      if (blocked || hitGround) {
        let lo = prevD;
        let hi = d;
        for (let iter = 0; iter < 8; iter++) {
          const mid = (lo + hi) * 0.5;
          const mx = cam.x + dx * mid;
          const my = cam.y + dy * mid;
          const mz = cam.z + dz * mid;
          const mBlocked = canSee
            ? canSee(prevX, prevZ, mx, mz, { y1: prevY, y2: my, eye: 0, eye2: 0 }) === false
            : false;
          const mGround = groundAt ? groundAt(mx, mz, footY) : null;
          const mHitGround = Number.isFinite(mGround) && my <= mGround + 0.05;
          if (mBlocked || mHitGround) hi = mid;
          else lo = mid;
        }
        const hx = cam.x + dx * lo;
        const hy = cam.y + dy * lo;
        const hz = cam.z + dz * lo;
        const snapY = groundAt ? groundAt(hx, hz, footY) : null;
        hit = {
          x: hx,
          y: Number.isFinite(snapY) && hy >= snapY - 0.5 && hy - snapY <= 3.2 ? snapY : hy,
          z: hz,
        };
        break;
      }

      prevX = nx;
      prevY = ny;
      prevZ = nz;
      prevD = d;
    }

    if (hit) return hit;

    // Looking into open sky: place a grounded beacon ahead along horizontal look yaw.
    const tx = cam.x + Math.sin(cam.yaw) * defaultDist;
    const tz = cam.z - Math.cos(cam.yaw) * defaultDist;
    const gy = groundAt ? groundAt(tx, tz, footY) : null;
    const ty = Number.isFinite(gy) ? gy : (footY ?? (cam.y - 1.65));
    return { x: tx, y: ty, z: tz };
  }

  const ch = api?.state?.character;
  const px = Number.isFinite(ch?.x) ? ch.x : 0;
  const pz = Number.isFinite(ch?.z) ? ch.z : 0;
  const py = Number.isFinite(ch?.y) ? ch.y : (footY ?? 0);
  return { x: px, y: py, z: pz };
}

/** Smart ping kind & coordinate inference from current crosshair target or raycast. */
export function resolvePingPlacement(api, requestedKind = null, requestedLabel = '') {
  const target = api?.target && typeof api.entity === 'function' ? api.entity(api.target) : null;
  if (target && Number.isFinite(target.x) && Number.isFinite(target.z)) {
    const dead = target.dead === true || (Number.isFinite(target.hp) && target.hp <= 0);
    let inferredKind = 'rally';
    if (target.kind === 'monster' && !dead) inferredKind = 'enemy';
    else if (
      target.kind === 'loot' ||
      target.kind === 'treasure' ||
      target.kind === 'container' ||
      (dead && target.lootable && !target.looted)
    ) {
      inferredKind = 'loot';
    } else if (target.kind === 'door' || target.kind === 'portal') {
      inferredKind = 'door';
    }
    const footY = Number.isFinite(api?.movement?.y) ? api.movement.y : null;
    const gy = typeof api.groundAt === 'function' ? api.groundAt(target.x, target.z, footY) : null;
    const y = Number.isFinite(target.y) ? target.y : (Number.isFinite(gy) ? gy : (footY ?? 0));
    const kind = requestedKind && PING_KINDS.includes(requestedKind) ? requestedKind : inferredKind;
    const label = requestedLabel || (requestedKind ? '' : String(target.name ?? '').trim().slice(0, 48));
    return { kind, x: target.x, y, z: target.z, label };
  }

  const point = raycastCrosshair(api);
  const kind = requestedKind && PING_KINDS.includes(requestedKind) ? requestedKind : 'rally';
  return { kind, x: point.x, y: point.y, z: point.z, label: requestedLabel || '' };
}

/** Compute horizontal distance (metres) and relative direction arrow from camera to ping. */
export function describePingRelative(camera, ping) {
  if (!camera || !Number.isFinite(camera.x) || !Number.isFinite(camera.z)) {
    return { distance: null, arrow: '•' };
  }
  const dx = ping.x - camera.x;
  const dz = ping.z - camera.z;
  const distance = Math.max(0, Math.round(Math.hypot(dx, dz)));
  const bearing = Math.atan2(dx, -dz);
  const yaw = Number.isFinite(camera.yaw) ? camera.yaw : 0;
  let rel = bearing - yaw;
  rel = Math.atan2(Math.sin(rel), Math.cos(rel));
  const deg = (rel * 180) / Math.PI; // 0 = ahead, +90 = right, -90 = left, ±180 = behind
  const arrows = ['↑', '↗', '→', '↘', '↓', '↙', '←', '↖'];
  const idx = ((Math.round(deg / 45) % 8) + 8) % 8;
  return { distance, arrow: arrows[idx] };
}

/** Build the `dfw:compass-markers` detail payload for all currently active pings. */
export function buildCompassMarkers(pings, nowMs = Date.now()) {
  const markers = [];
  for (const ping of pings ?? []) {
    if (!ping || (Number.isFinite(ping.expiresAt) && ping.expiresAt <= nowMs)) continue;
    const meta = PING_META[ping.kind] ?? PING_META.rally;
    const title = ping.label ? `${meta.label}: ${ping.label}` : meta.label;
    markers.push({
      id: ping.id,
      kind: ping.kind,
      x: ping.x,
      y: ping.y,
      z: ping.z,
      label: title,
      fromName: ping.fromName || 'Ally',
      color: meta.hex,
      glyph: meta.glyph,
      expiresAt: ping.expiresAt,
    });
  }
  return { source: 'coop-pings', markers };
}

/** Format compact HUD ping indicator text (`[Ally] marked Rally · 18m`). */
export function formatPingHudText(ping, distance) {
  const meta = PING_META[ping.kind] ?? PING_META.rally;
  const who = ping.fromName || 'Ally';
  const what = ping.label && ping.label.toLowerCase() !== meta.label.toLowerCase()
    ? `${meta.label} (${ping.label})`
    : meta.label;
  const distPart = Number.isFinite(distance) ? ` · ${distance}m` : '';
  return `[${who}] marked ${what}${distPart}`;
}

// ------------------------------------------------------------ 3D WebGL Beacon Pass

class CoopPingPass {
  constructor() {
    this.gl = null;
    this.version = -1;
    this.prog = null;
    this.buf = null;
    this.verts = new Float32Array(MAX_VERTS * FLOATS_PER_VERT);
    this.count = 0;
  }

  #ensure(gl, renderer) {
    if (this.gl === gl && this.version === renderer.contextVersion && this.prog && this.buf) return true;
    this.gl = gl;
    this.version = renderer.contextVersion;
    this.prog = createProgram(gl, BEACON_VS, BEACON_FS, ['a_pos', 'a_col']);
    this.buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, this.verts.byteLength, gl.DYNAMIC_DRAW);
    return true;
  }

  #pushVert(x, y, z, r, g, b, a) {
    if (this.count >= MAX_VERTS) return;
    const o = this.count * FLOATS_PER_VERT;
    const v = this.verts;
    v[o] = x;
    v[o + 1] = y;
    v[o + 2] = z;
    v[o + 3] = r;
    v[o + 4] = g;
    v[o + 5] = b;
    v[o + 6] = a;
    this.count++;
  }

  #pushTri(a, b, c) {
    this.#pushVert(a[0], a[1], a[2], a[3], a[4], a[5], a[6]);
    this.#pushVert(b[0], b[1], b[2], b[3], b[4], b[5], b[6]);
    this.#pushVert(c[0], c[1], c[2], c[3], c[4], c[5], c[6]);
  }

  #pushQuad(a, b, c, d) {
    this.#pushTri(a, b, c);
    this.#pushTri(a, c, d);
  }

  #addCylinder(cx, y0, y1, cz, r0, r1, rgb, a0, a1, segs = BEAM_SEGMENTS) {
    const [cr, cg, cb] = rgb;
    for (let i = 0; i < segs; i++) {
      const th0 = (i / segs) * Math.PI * 2;
      const th1 = ((i + 1) / segs) * Math.PI * 2;
      const c0 = Math.cos(th0), s0 = Math.sin(th0);
      const c1 = Math.cos(th1), s1 = Math.sin(th1);
      this.#pushQuad(
        [cx + c0 * r0, y0, cz + s0 * r0, cr, cg, cb, a0],
        [cx + c1 * r0, y0, cz + s1 * r0, cr, cg, cb, a0],
        [cx + c1 * r1, y1, cz + s1 * r1, cr, cg, cb, a1],
        [cx + c0 * r1, y1, cz + s0 * r1, cr, cg, cb, a1],
      );
    }
  }

  #addRing(cx, y, cz, innerR, outerR, rgb, alpha, segs = RING_SEGMENTS) {
    const [cr, cg, cb] = rgb;
    for (let i = 0; i < segs; i++) {
      const th0 = (i / segs) * Math.PI * 2;
      const th1 = ((i + 1) / segs) * Math.PI * 2;
      const c0 = Math.cos(th0), s0 = Math.sin(th0);
      const c1 = Math.cos(th1), s1 = Math.sin(th1);
      this.#pushQuad(
        [cx + c0 * innerR, y, cz + s0 * innerR, cr, cg, cb, alpha],
        [cx + c1 * innerR, y, cz + s1 * innerR, cr, cg, cb, alpha],
        [cx + c1 * outerR, y, cz + s1 * outerR, cr, cg, cb, alpha * 0.2],
        [cx + c0 * outerR, y, cz + s0 * outerR, cr, cg, cb, alpha * 0.2],
      );
    }
  }

  #addDiamond(cx, cy, cz, radius, halfH, spin, rgb, alpha) {
    const [cr, cg, cb] = rgb;
    const hiR = Math.min(1, cr * 1.25 + 0.15);
    const hiG = Math.min(1, cg * 1.25 + 0.15);
    const hiB = Math.min(1, cb * 1.25 + 0.15);
    const top = [cx, cy + halfH, cz, hiR, hiG, hiB, alpha];
    const bot = [cx, cy - halfH, cz, cr * 0.8, cg * 0.8, cb * 0.8, alpha * 0.9];
    const pts = [];
    for (let i = 0; i < 4; i++) {
      const th = spin + (i * Math.PI) / 2;
      pts.push([cx + Math.cos(th) * radius, cy, cz + Math.sin(th) * radius, cr, cg, cb, alpha]);
    }
    for (let i = 0; i < 4; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % 4];
      this.#pushTri(top, a, b);
      this.#pushTri(bot, b, a);
    }
  }

  draw(gl, renderer, pings, nowSec, nowMs) {
    if (!pings.length) return;
    if (!this.#ensure(gl, renderer)) return;

    this.count = 0;
    for (const ping of pings) {
      const meta = PING_META[ping.kind] ?? PING_META.rally;
      const remaining = Math.max(0, (ping.expiresAt ?? nowMs + DEFAULT_TTL_MS) - nowMs);
      const fade = Math.min(1, remaining / 2200);
      if (fade <= 0.01) continue;

      const age = Math.max(0, (nowMs - (ping.createdAt ?? nowMs)) / 1000);
      const pulse = 0.82 + 0.18 * Math.sin(nowSec * 4.5 + ping.x);
      const x = ping.x;
      const y = ping.y;
      const z = ping.z;

      // 1. Inner bright core light beam
      this.#addCylinder(
        x, y + 0.04, y + BEAM_HEIGHT, z,
        0.16 * pulse, 0.08,
        [Math.min(1, meta.rgb[0] + 0.2), Math.min(1, meta.rgb[1] + 0.2), Math.min(1, meta.rgb[2] + 0.2)],
        0.78 * fade, 0.0,
      );
      // 2. Soft outer halo column
      this.#addCylinder(
        x, y + 0.02, y + BEAM_HEIGHT * 0.82, z,
        0.46, 0.62,
        meta.rgb,
        0.32 * fade * pulse, 0.0,
      );
      // 3. Steady base anchor ring
      this.#addRing(x, y + 0.08, z, 0.42, 0.78, meta.rgb, 0.72 * fade);
      // 4. Expanding pulsing shockwave ring
      const wave = (age % 1.4) / 1.4;
      const waveR = 0.45 + wave * 1.85;
      const waveAlpha = (1 - wave) * 0.78 * fade;
      this.#addRing(x, y + 0.1, z, Math.max(0.15, waveR - 0.18), waveR, meta.rgb, waveAlpha);
      // 5. Rotating hovering 3D crystal beacon
      const bob = Math.sin(nowSec * 3.1 + ping.z) * 0.14;
      this.#addDiamond(x, y + 1.45 + bob, z, 0.3, 0.48, nowSec * 1.9, meta.rgb, 0.94 * fade);
    }

    if (!this.count) return;

    const { p, u } = this.prog;
    gl.useProgram(p);
    gl.uniformMatrix4fv(u.u_vp, false, renderer.viewProj);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.verts.subarray(0, this.count * FLOATS_PER_VERT));
    const stride = FLOATS_PER_VERT * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 12);
    for (let i = 2; i < 4; i++) gl.disableVertexAttribArray(i);

    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.drawArrays(gl.TRIANGLES, 0, this.count);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  dispose() {
    if (this.gl) {
      try {
        if (this.buf) this.gl.deleteBuffer(this.buf);
        if (this.prog?.p) this.gl.deleteProgram(this.prog.p);
      } catch {}
    }
    this.buf = null;
    this.prog = null;
    this.gl = null;
    this.version = -1;
  }
}

// ------------------------------------------------------------ DOM helpers & install

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = String(v);
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return n;
}

function loadStyles() {
  if (typeof document === 'undefined' || document.querySelector('link[data-feature="coop-pings"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('./coop-pings.css', import.meta.url).href;
  link.dataset.feature = 'coop-pings';
  document.head.append(link);
}

export function install(api, { now = () => Date.now(), perfNow = () => (typeof performance !== 'undefined' ? performance.now() / 1000 : Date.now() / 1000) } = {}) {
  loadStyles();

  const pings = new Map(); // id -> { ...ping, node, expiresAtLocal }
  const pass = new CoopPingPass();
  let renderer = null;
  let detachPass = null;
  let screen = api.screen ?? null;
  let pickerOpen = false;
  let lastHudUpdate = 0;

  let billboardLayer = null;
  let hudFeed = null;
  let pickerEl = null;

  function ensureDom() {
    if (typeof document === 'undefined') return false;
    if (!billboardLayer || !billboardLayer.isConnected) {
      billboardLayer = el('div', { class: 'cp-world-layer', id: 'coop-ping-markers', 'aria-hidden': 'true' });
      const labels = document.getElementById('labels');
      if (labels?.parentNode) labels.parentNode.insertBefore(billboardLayer, labels.nextSibling);
      else document.body.append(billboardLayer);
    }
    const hud = document.getElementById('hud') || document.body;
    if (!hudFeed || !hudFeed.isConnected) {
      hudFeed = el('aside', {
        class: 'cp-hud-feed',
        id: 'coop-ping-hud',
        'aria-label': 'Active co-op pings',
        'aria-live': 'polite',
        hidden: true,
      });
      hud.append(hudFeed);
    }
    if (!pickerEl || !pickerEl.isConnected) {
      pickerEl = el('div', {
        class: 'cp-picker',
        id: 'coop-ping-picker',
        role: 'dialog',
        'aria-label': 'Choose co-op ping type',
        hidden: true,
      },
        el('div', { class: 'cp-picker-head' },
          el('span', { class: 'cp-picker-title', text: 'Co-op Ping' }),
          el('span', { class: 'cp-picker-hint', text: 'Press 1–4 or click · Esc cancels' })),
        el('div', { class: 'cp-picker-row' },
          ...PING_KINDS.map((kind) => {
            const m = PING_META[kind];
            return el('button', {
              type: 'button',
              class: `cp-pick-btn cp-kind-${kind}`,
              'data-ping-kind': kind,
              title: m.hint,
              onclick: () => {
                setPicker(false);
                dropPing(kind);
              },
            },
              el('kbd', { text: m.key }),
              el('span', { class: 'cp-pick-glyph', 'aria-hidden': 'true', text: m.glyph }),
              el('span', { class: 'cp-pick-label', text: m.label }));
          }),
          el('button', {
            type: 'button',
            class: 'cp-pick-btn cp-pick-clear',
            title: 'Clear your active pings',
            onclick: () => {
              setPicker(false);
              clearPings();
            },
          },
            el('span', { class: 'cp-pick-label', text: 'Clear' }))));
      hud.append(pickerEl);
    }
    return true;
  }

  function setPicker(open) {
    pickerOpen = Boolean(open);
    if (ensureDom() && pickerEl) {
      pickerEl.hidden = !pickerOpen;
    }
  }

  function dispatchCompass() {
    if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return;
    const detail = buildCompassMarkers([...pings.values()], now());
    window.dispatchEvent(new CustomEvent('dfw:compass-markers', { detail }));
  }

  function removePingEntry(id) {
    const entry = pings.get(id);
    if (!entry) return false;
    entry.node?.remove();
    pings.delete(id);
    return true;
  }

  function clearAllLocal() {
    if (!pings.size) {
      if (hudFeed) hudFeed.hidden = true;
      return;
    }
    for (const entry of pings.values()) entry.node?.remove();
    pings.clear();
    if (hudFeed) {
      hudFeed.replaceChildren();
      hudFeed.hidden = true;
    }
    dispatchCompass();
  }

  function upsertPing(raw) {
    if (!raw || typeof raw.id !== 'string') return;
    if (api.location && raw.location && raw.location !== api.location) return;
    if (![raw.x, raw.y, raw.z].every(Number.isFinite)) return;

    const meta = PING_META[raw.kind] ?? PING_META.rally;
    const ttl = Number.isFinite(raw.ttlMs) && raw.ttlMs > 0 ? raw.ttlMs : DEFAULT_TTL_MS;
    const localNow = now();
    const serverRemaining = Number.isFinite(raw.expiresAt) && Number.isFinite(raw.createdAt)
      ? Math.max(500, Math.min(ttl, raw.expiresAt - raw.createdAt))
      : ttl;
    const expiresAt = localNow + serverRemaining;

    removePingEntry(raw.id);

    let node = null;
    if (ensureDom() && billboardLayer) {
      const titleText = raw.label ? `${meta.label}: ${raw.label}` : meta.label;
      node = el('div', {
        class: `cp-billboard cp-kind-${meta.kind}`,
        'data-ping-id': raw.id,
        'data-ping-kind': meta.kind,
        hidden: true,
      },
        el('div', { class: 'cp-bb-badge' },
          el('span', { class: 'cp-bb-glyph', text: meta.glyph }),
          el('span', { class: 'cp-bb-title', text: titleText }),
          el('span', { class: 'cp-bb-dist', text: '' })),
        el('div', { class: 'cp-bb-meta' },
          el('span', { class: 'cp-bb-who', text: raw.fromName || 'Ally' }),
          el('span', { class: 'cp-bb-bar' }, el('span', { class: 'cp-bb-fill' }))),
        el('div', { class: 'cp-bb-stem' }));
      billboardLayer.append(node);
    }

    pings.set(raw.id, {
      ...raw,
      kind: meta.kind,
      createdAt: localNow,
      expiresAt,
      ttlMs: serverRemaining,
      node,
    });
    renderHudFeed();
    dispatchCompass();
  }

  function pruneExpired(t = now()) {
    let changed = false;
    for (const [id, entry] of [...pings]) {
      if (entry.expiresAt <= t) {
        removePingEntry(id);
        changed = true;
      }
    }
    if (changed) {
      renderHudFeed();
      dispatchCompass();
    }
    return changed;
  }

  function renderHudFeed() {
    if (!ensureDom() || !hudFeed) return;
    const inGame = (screen === 'game') || (typeof document !== 'undefined' && document.body?.dataset?.screen === 'game');
    const list = [...pings.values()];
    if (!inGame || !list.length) {
      hudFeed.replaceChildren();
      hudFeed.hidden = true;
      return;
    }
    const selfId = api.selfId ?? api.state?.selfId;
    const cam = api.camera;
    const t = now();

    const rows = list.slice(-4).reverse().map((ping) => {
      const meta = PING_META[ping.kind] ?? PING_META.rally;
      const { distance, arrow } = describePingRelative(cam, ping);
      const pct = Math.max(0, Math.min(100, ((ping.expiresAt - t) / Math.max(1, ping.ttlMs)) * 100));
      const isMine = selfId != null && String(ping.fromId) === String(selfId);

      return el('div', {
        class: `cp-hud-item cp-kind-${meta.kind}`,
        'data-ping-id': ping.id,
        'data-ping-kind': meta.kind,
      },
        el('span', { class: 'cp-hud-glyph', 'aria-hidden': 'true', text: meta.glyph }),
        el('span', { class: 'cp-hud-text', text: formatPingHudText(ping, distance) }),
        el('span', { class: 'cp-hud-arrow', 'aria-hidden': 'true', text: arrow }),
        isMine
          ? el('button', {
            type: 'button',
            class: 'cp-hud-clear',
            title: 'Clear ping',
            'aria-label': `Clear ${meta.label} ping`,
            onclick: () => clearPings(ping.id),
          }, '×')
          : null,
        el('span', { class: 'cp-hud-timer' },
          el('span', { class: 'cp-hud-timer-fill', style: `width:${pct.toFixed(1)}%` })));
    });

    hudFeed.replaceChildren(...rows);
    hudFeed.hidden = false;
  }

  function updateBillboards(r, camera, t) {
    if (!pings.size) return;
    const inGame = (screen === 'game') || (typeof document !== 'undefined' && document.body?.dataset?.screen === 'game');
    for (const ping of pings.values()) {
      const node = ping.node;
      if (!node) continue;
      if (!inGame || !r || typeof r.project !== 'function') {
        node.hidden = true;
        continue;
      }
      const p = r.project(ping.x, ping.y + 2.15, ping.z);
      if (!p || p.depth < 0.25) {
        node.hidden = true;
        continue;
      }
      const { distance } = describePingRelative(camera, ping);
      const distEl = node.querySelector('.cp-bb-dist');
      if (distEl) distEl.textContent = Number.isFinite(distance) ? `${distance}m` : '';
      const fillEl = node.querySelector('.cp-bb-fill');
      if (fillEl) {
        const pct = Math.max(0, Math.min(100, ((ping.expiresAt - t) / Math.max(1, ping.ttlMs)) * 100));
        fillEl.style.width = `${pct.toFixed(1)}%`;
      }
      const scale = Math.max(0.72, Math.min(1.12, 12 / Math.max(6, p.depth)));
      node.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -100%) scale(${scale.toFixed(3)})`;
      node.hidden = false;
    }
  }

  function attachRenderer(next) {
    if (!next || next === renderer || typeof next.addTranslucentPass !== 'function') return;
    detachPass?.();
    pass.dispose();
    renderer = next;
    detachPass = renderer.addTranslucentPass((gl, r) => {
      const t = now();
      pruneExpired(t);
      if (!pings.size) return;
      const inGame = (screen === 'game') || (typeof document !== 'undefined' && document.body?.dataset?.screen === 'game');
      if (!inGame) return;
      pass.draw(gl, r, [...pings.values()], perfNow(), t);
    });
  }

  // ------------------------------------------------------------ actions

  function dropPing(requestedKind = null, requestedLabel = '') {
    const placement = resolvePingPlacement(api, requestedKind, requestedLabel);
    return api.act('social.ping', {
      kind: placement.kind,
      x: placement.x,
      y: placement.y,
      z: placement.z,
      ...(placement.label ? { label: placement.label } : {}),
    });
  }

  function clearPings(id = null) {
    return api.act('social.ping.clear', id ? { id } : {});
  }

  // ------------------------------------------------------------ server & api events

  api.on('event', (ev) => {
    if (!ev || typeof ev !== 'object') return;
    if (ev.kind === 'social.ping' && ev.ping) {
      if (Array.isArray(ev.removedIds)) {
        for (const id of ev.removedIds) removePingEntry(id);
      }
      upsertPing(ev.ping);
    } else if (ev.kind === 'social.ping.clear') {
      let changed = false;
      for (const id of ev.ids ?? []) {
        if (removePingEntry(id)) changed = true;
      }
      if (changed) {
        renderHudFeed();
        dispatchCompass();
      }
    } else if (ev.kind === 'social' && Array.isArray(ev.social?.worldPings)) {
      for (const wp of ev.social.worldPings) {
        if (!pings.has(wp.id)) upsertPing(wp);
      }
    }
  });

  api.on('frame', ({ renderer: nextRenderer, camera } = {}) => {
    if (nextRenderer) attachRenderer(nextRenderer);
    const t = now();
    pruneExpired(t);
    updateBillboards(nextRenderer ?? renderer, camera ?? api.camera, t);
    if (pings.size && t - lastHudUpdate >= 200) {
      lastHudUpdate = t;
      renderHudFeed();
    }
  });

  api.on('location', () => {
    setPicker(false);
    clearAllLocal();
  });

  api.on('scene', () => {
    // Re-attach cleanly if renderer already active.
    if (api.renderer) attachRenderer(api.renderer);
  });

  api.on('screen', (next) => {
    screen = typeof next === 'string' ? next : next?.screen ?? null;
    if (screen !== 'game') {
      setPicker(false);
      clearAllLocal();
    } else {
      renderHudFeed();
    }
  });

  api.on('disconnect', () => {
    setPicker(false);
    clearAllLocal();
  });

  // ------------------------------------------------------------ keybinds (V & Shift+V)

  function isEditable(target) {
    return Boolean(target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)));
  }

  function onKeyDown(e) {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditable(e.target)) return;
    const inGame = screen === 'game' || (typeof document !== 'undefined' && document.body?.dataset?.screen === 'game');
    if (!inGame || api.modalOpen) return;

    if (pickerOpen) {
      if (e.code === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setPicker(false);
        return;
      }
      const digitMap = { Digit1: 'rally', Digit2: 'enemy', Digit3: 'door', Digit4: 'loot' };
      if (digitMap[e.code]) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setPicker(false);
        dropPing(digitMap[e.code]);
        return;
      }
      if (e.code === 'KeyV') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setPicker(false);
        if (!e.shiftKey) dropPing(null);
        return;
      }
    }

    if (e.code !== 'KeyV') return;

    if (e.shiftKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      setPicker(!pickerOpen);
      return;
    }

    // Plain V: drop a smart/rally ping unless the player has explicitly readied a spell on V.
    if (!hasReadiedSpell(api.state)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      dropPing(null);
    }
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onKeyDown, true);
  }

  if (api.renderer) attachRenderer(api.renderer);

  const handle = {
    dropPing,
    clearPings,
    togglePicker: () => setPicker(!pickerOpen),
    list: () => [...pings.values()],
    dispose() {
      if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeyDown, true);
      detachPass?.();
      pass.dispose();
      clearAllLocal();
      billboardLayer?.remove();
      hudFeed?.remove();
      pickerEl?.remove();
    },
  };

  api.coopPings = handle;
  return handle;
}
