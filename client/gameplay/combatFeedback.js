// Combat feedback on the HUD layer. Every amount comes from the server's combat events (server/rpg/combat.js):
//   hit {playerId, entityId, damage, hp, maxHp, source, backstab?}, miss {playerId, entityId, defense?},
//   ineffective (private) {entityId}, monsterAttack {entityId, targetId, hit, damage, ranged?, absorbed?},
//   hurt (private) {damage, cause}, heal (private) {amount}, absorbed (private) {entityId?}.
// Only the viewer's own fight shows: other players' hits and misses are never drawn.
// Draws: numbers over the struck monster, a crosshair hit/kill marker, a plate for the monster you fight,
// the side a blow came from, and a drain on the health bar. The sprite flash stays in actors.js and the
// sounds in atmosphere/playlists.js. No camera shake: everything here is DOM over the canvas.

import { vitalsOf } from './api.js';

const LIFE_S = 1.2; // matches the cf-rise animation in combatFeedback.css
const MAX_ACTIVE = 16;
const ANCHOR_HEIGHT = 1.1; // metres above the monster's feet
const EYE_HEIGHT = 1.62; // client/main.js, for monsters without a published floor height
const PLATE_IDLE_S = 8; // hide the plate after this long without a blow either way
const PLATE_SLAIN_S = 2.5;
const CAUSES = { spell: 'Spell', trap: 'Trap', fall: 'Fall', drowning: 'Drowning', condition: 'Affliction' };

/** Pure: how big a number reads, 1 for a scratch up to 1.9 for a blow that takes most of a monster's health. */
export function weightOf(damage, maxHp) {
  const k = Number(maxHp) > 0 ? Math.min(1, Math.max(0, Number(damage) / Number(maxHp))) : 0.25;
  return +(1 + 0.9 * Math.sqrt(k)).toFixed(2);
}

/**
 * Pure: what to show for a game event, or null.
 * `at` is the entity ID to float over, or null for the viewer; `label` is a small caption; `from` is the
 * entity the blow came from (for the side marker); `mark` is the crosshair confirmation.
 */
export function popupFor(ev, selfId) {
  if (!ev || selfId == null) return null;
  const self = String(selfId);
  const mine = ev.playerId != null && String(ev.playerId) === self;
  const amount = Number.isFinite(ev.damage) ? Math.trunc(ev.damage) : 0;
  const defending = ev.pvp && ev.targetPlayerId != null && String(ev.targetPlayerId) === self;
  const defense = ev.defense === 'block' || ev.defense === 'parry' ? ev.defense : null;
  const guard = (at) => ({ at, text: defense === 'block' ? 'Blocked' : 'Parried', cls: defense });
  switch (ev.kind) {
    case 'hit': {
      // PvP also sends private hurt to the victim. Only the attacker uses the
      // public amount, while full absorption has no corresponding hurt.
      if (ev.absorbed && !amount && (mine || defending)) return { at: mine ? ev.entityId : null, text: 'Absorbed', cls: 'absorbed' };
      if (!mine || !(amount > 0) || ev.entityId == null) return null;
      const kill = Number.isFinite(ev.hp) && ev.hp <= 0;
      const cls = kill ? 'kill' : ev.backstab ? 'backstab' : ev.source === 'magic' ? 'magic' : 'hit';
      const label = kill ? 'Slain' : ev.backstab ? 'Backstab' : null;
      return { at: ev.entityId, text: String(amount), cls, label, scale: weightOf(amount, ev.maxHp), mark: kill ? 'kill' : 'hit' };
    }
    case 'miss':
      if (defense && (mine || defending)) return guard(mine ? ev.entityId : null);
      return mine ? { at: ev.entityId, text: 'Miss', cls: 'miss' } : null;
    case 'absorbed':
      return { at: ev.entityId ?? null, text: 'Absorbed', cls: 'absorbed' };
    case 'ineffective':
      return { at: ev.entityId, text: 'No effect', cls: 'noeffect' };
    case 'monsterAttack':
      if (String(ev.targetId) !== self || ev.negated) return null;
      if (!amount && defense) return guard(null);
      if (ev.absorbed) return { at: null, text: 'Absorbed', cls: 'absorbed', from: ev.entityId };
      return ev.hit && amount > 0
        ? { at: null, text: `-${amount}`, cls: 'hurt', from: ev.entityId }
        : { at: null, text: 'Missed you', cls: 'evade', from: ev.entityId };
    case 'hurt':
      return amount > 0 ? { at: null, text: `-${amount}`, cls: 'hurt', label: CAUSES[ev.cause] ?? null } : null;
    case 'heal': {
      const n = Number.isFinite(ev.amount) ? Math.trunc(ev.amount) : 0;
      return n > 0 ? { at: null, text: `+${n}`, cls: 'heal' } : null;
    }
    default:
      return null;
  }
}

/** Pure: the monster plate's next state after an event, or the same object when it does not change. */
export function plateFor(plate, ev, selfId) {
  if (!ev || selfId == null || ev.pvp) return plate;
  const self = String(selfId);
  const mine = ev.playerId != null && String(ev.playerId) === self;
  const fighting = (ev.kind === 'hit' || ev.kind === 'miss') && mine && ev.entityId != null
    || ev.kind === 'ineffective' && ev.entityId != null
    || ev.kind === 'monsterAttack' && ev.entityId != null && !ev.negated && String(ev.targetId) === self;
  // Your own blow picks the plate; a monster biting you takes it only while no other fight holds it.
  const claims = fighting && (ev.kind !== 'monsterAttack' || !plate || plate.slain);
  if (claims && ev.entityId !== plate?.id) plate = { id: ev.entityId, hp: null, maxHp: null };
  if (!plate || ev.entityId !== plate.id) return plate;
  if (ev.kind === 'hit' && Number.isFinite(ev.hp)) {
    // A monster's own blows on another monster also carry its health; any hit on this monster keeps the bar true.
    const maxHp = Number.isFinite(ev.maxHp) ? ev.maxHp : plate.maxHp;
    const before = Number(ev.damage) > 0 ? Math.min(maxHp ?? Infinity, ev.hp + Number(ev.damage)) : null; // for the drain
    return { ...plate, hp: Math.max(0, ev.hp), maxHp, before, slain: ev.hp <= 0 };
  }
  if (ev.kind === 'death') return { ...plate, hp: 0, slain: true, name: ev.name ?? plate.name };
  return fighting ? { ...plate } : plate;
}

/** Pure: angle of a point relative to where the camera looks, radians, 0 ahead, positive to the right. */
export function bearingFrom(camera, x, z) {
  if (!camera || !Number.isFinite(x) || !Number.isFinite(z)) return null;
  const off = Math.atan2(x - camera.x, -(z - camera.z)) - camera.yaw; // yaw 0 looks toward -z (api.js pickTarget)
  return Math.atan2(Math.sin(off), Math.cos(off));
}

const asList = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : []);

export function install(api) {
  const doc = globalThis.document;
  if (!doc?.createElement) return;
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('./combatFeedback.css', import.meta.url).href;
  doc.head.append(link);
  const el = (cls, parent, tag = 'div') => { const n = doc.createElement(tag); n.className = cls; parent?.append(n); return n; };
  const layer = el('', null);
  layer.id = 'combat-numbers';
  layer.setAttribute('aria-hidden', 'true');
  const vignette = el('cf-vignette', layer);
  const mark = el('cf-mark', layer);
  const sides = [0, 1, 2, 3].map(() => el('cf-side', layer)); // reused round-robin
  let nextSide = 0;
  const plateEl = el('cf-plate', layer);
  plateEl.hidden = true;
  const plateName = el('cf-plate-name', plateEl);
  const plateBar = el('cf-plate-bar', plateEl);
  const plateGhost = el('cf-plate-ghost', plateBar);
  const plateFill = el('cf-plate-fill', plateBar);
  const plateNum = el('cf-plate-num', plateEl);
  (doc.getElementById('hud') ?? doc.body).append(layer);

  const clock = () => performance.now() / 1000;
  const restart = (node, cls) => { node.className = node.className.replace(/\s*cf-go-\S+/g, ''); void node.offsetWidth; node.classList.add(cls); };
  const entityOf = (id) => String(id).startsWith('player:')
    ? api.peer?.(String(id).slice(7))
    : asList(api.state?.entities).find((it) => it?.id === id) ?? null;

  // ------------------------------------------------------------ floating numbers
  const active = [];
  const drop = (i) => active.splice(i, 1)[0].el.remove();

  function expire(now) {
    // Network events can arrive between widely spaced render frames.
    while (active.length && now - active[0].born >= LIFE_S) drop(0);
    if (plate && now - plateSeen >= (plate.slain ? PLATE_SLAIN_S : PLATE_IDLE_S)) {
      plate = null;
      plateEl.hidden = true;
    }
  }

  function float(p) {
    const self = p.at == null;
    if (active.length >= MAX_ACTIVE) drop(0);
    const anchor = el('cf-anchor', layer);
    const n = el(`cf-pop cf-${p.cls}${self ? ' cf-self' : ''}`, anchor);
    n.textContent = p.text;
    if (p.label) n.dataset.label = p.label;
    if (p.scale) n.style.setProperty('--cf-scale', p.scale);
    active.push({ el: anchor, at: p.at ?? p.from, self, hurt: p.cls === 'hurt', born: clock() });
    layout(api.renderer);
  }

  // Fit each popup in the nearest open gap. Reserve room for the peak of
  // cf-rise (115%) and shadows, including the width of any caption.
  function nearestGap(row, desired, half, w) {
    let edge = 0, best = null;
    for (let i = 0; i <= row.length; i++) {
      const right = row[i]?.left ?? w;
      if (right - edge >= 2 * half) {
        const x = Math.max(edge + half, Math.min(right - half, desired));
        if (best == null || Math.abs(x - desired) < Math.abs(best - desired)) best = x;
      }
      edge = row[i]?.right;
    }
    return best;
  }

  function layout(renderer) {
    const w = layer.clientWidth, h = layer.clientHeight;
    if (!w || !h) return;
    const incoming = [], outgoing = [];
    // Read sizes together before writing transforms, including after a resize.
    for (const a of active) a.half = Math.min(Math.floor(w / 2), Math.ceil((a.el.offsetWidth || 80) * 0.575) + 6);
    // Newest first so a crowded or narrow screen always shows the latest
    // outcome. Earlier numbers slide aside, never on top of a caption.
    for (let i = active.length - 1; i >= 0; i--) {
      const a = active[i];
      if (a.at != null && !a.pos && a.bearing == null) {
        // Retry until the first snapshot arrives, then pin the impact in
        // world space even if the actor moves or leaves the scene.
        const e = entityOf(a.at);
        if (e && Number.isFinite(e.x) && Number.isFinite(e.z)) {
          a.bearing = bearingFrom(api.camera, e.x, e.z);
          if (!a.self) {
            const foot = Number.isFinite(e.y) ? e.y : (api.camera?.y ?? EYE_HEIGHT) - EYE_HEIGHT;
            a.pos = [e.x, foot + ANCHOR_HEIGHT, e.z];
          } else if (a.hurt && a.bearing != null) side(a.bearing);
        }
      }
      const s = a.pos && renderer?.project?.(...a.pos);
      const desired = Math.round(s?.x ?? w * (0.5 + Math.sin(a.bearing ?? 0) * 0.14));
      const row = a.self ? incoming : outgoing;
      const half = a.half;
      const x = nearestGap(row, desired, half, w);
      a.el.style.visibility = x == null ? 'hidden' : '';
      if (x == null) continue;
      row.push({ left: x - half, right: x + half });
      row.sort((a, b) => a.left - b.left);
      const y = a.self ? h * 0.69 : Math.max(Math.min(h * 0.4, 145), Math.min(s?.y ?? h * 0.43, h * 0.47));
      a.el.style.transform = `translate(${x}px, ${Math.round(y)}px) translate(-50%, -50%)`;
    }
  }

  // ------------------------------------------------------------ being hurt: vignette, side marker, health bar
  function flash(kind) {
    vignette.dataset.kind = kind;
    vignette.getAnimations?.().forEach((a) => a.cancel());
    const [from, ms] = { heal: [0.5, 600], kill: [0.9, 420] }[kind] ?? [0.75, 480];
    vignette.animate?.([{ opacity: from }, { opacity: 0 }], { duration: ms, easing: 'ease-out' });
  }
  function side(b) {
    const s = sides[nextSide++ % sides.length];
    s.style.rotate = `${b.toFixed(3)}rad`;
    restart(s, 'cf-go-side');
  }
  let lastHealth = null;
  function healthRow() { return doc.querySelector('#hud-vitals [data-vital="health"]'); }
  function watchHealth() {
    const h = vitalsOf(api.state).health;
    if (!h) return;
    const [cur, max] = h;
    const pct = Math.max(0, Math.min(100, (cur / max) * 100));
    if (lastHealth !== null && pct !== lastHealth) {
      const row = healthRow();
      const bar = row?.querySelector('.vital-bar');
      if (bar) {
        let ghost = bar.querySelector('.cf-vital-ghost');
        if (!ghost) { ghost = el('cf-vital-ghost', null, 'span'); bar.prepend(ghost); }
        if (pct < lastHealth) {
          // The lost slice stays lit, then drains to the new level.
          ghost.style.transition = 'none';
          ghost.style.width = `calc(${lastHealth}% - 2px)`;
          void ghost.offsetWidth;
          ghost.style.transition = '';
          ghost.style.width = `calc(${pct}% - 2px)`;
          restart(row, 'cf-go-hurt');
        } else {
          ghost.style.transition = 'none';
          ghost.style.width = `calc(${pct}% - 2px)`;
          restart(row, 'cf-go-heal');
        }
      }
    }
    lastHealth = pct;
  }

  // ------------------------------------------------------------ target plate
  let plate = null, plateSeen = 0, plateShownPct = null;
  function drawPlate() {
    if (!plate) { plateEl.hidden = true; return; }
    const e = entityOf(plate.id);
    // A hit can precede the monster's first snapshot. Keep the event's
    // health and timeout while waiting for the name and position.
    if (!e && !plate.slain) { plateEl.hidden = true; return; }
    if (e?.kind && e.kind !== 'monster') { plate = null; plateEl.hidden = true; return; } // monsters only, never players
    const hp = plate.hp ?? (Number.isFinite(e?.hp) ? e.hp : null);
    const max = plate.maxHp ?? (Number.isFinite(e?.maxHp) ? e.maxHp : null);
    plateName.textContent = e?.name ?? plate.name ?? 'Foe';
    plate.name = plateName.textContent;
    plateEl.dataset.slain = String(!!plate.slain);
    const pct = hp != null && max > 0 ? Math.max(0, Math.min(100, (hp / max) * 100)) : null;
    plateBar.hidden = pct == null;
    plateNum.textContent = plate.slain ? 'Slain' : pct == null ? '' : `${Math.max(0, Math.round(hp))} / ${Math.round(max)}`;
    if (pct != null) {
      const before = plate.before != null && max > 0 ? Math.min(100, (plate.before / max) * 100) : null;
      if (plateShownPct == null && before != null) plateShownPct = before; // first blow: drain from the health it had
      if (plateShownPct == null || pct > plateShownPct) { plateGhost.style.transition = 'none'; plateGhost.style.width = `${pct}%`; void plateGhost.offsetWidth; plateGhost.style.transition = ''; }
      else if (pct < plateShownPct) { plateGhost.style.transition = 'none'; plateGhost.style.width = `${plateShownPct}%`; void plateGhost.offsetWidth; plateGhost.style.transition = ''; plateGhost.style.width = `${pct}%`; }
      plateFill.style.width = `${pct}%`;
      if (plateShownPct != null && pct < plateShownPct) restart(plateEl, 'cf-go-struck');
      plateShownPct = pct;
    }
    plateEl.hidden = false;
  }

  function reset() {
    while (active.length) drop(0);
    plate = plateShownPct = lastHealth = null;
    plateEl.hidden = true;
    vignette.getAnimations?.().forEach((a) => a.cancel());
    for (const n of [mark, ...sides, plateEl]) n.className = n.className.replace(/\s*cf-go-\S+/g, '');
    healthRow()?.querySelector('.cf-vital-ghost')?.remove();
  }
  for (const event of ['location', 'disconnect', 'characterChange']) api.on(event, reset);
  api.on('screen', (screen) => { if (screen !== 'game') reset(); });
  api.on('connection', (state) => { if (state !== 'online') reset(); });

  api.on('state', () => {
    expire(clock());
    if (plate && plateEl.hidden) drawPlate();
  });

  api.on('event', (ev) => {
    expire(clock());
    const prev = plate;
    plate = plateFor(plate, ev, api.selfId);
    if (plate !== prev) {
      if (plate?.id !== prev?.id) plateShownPct = null;
      plateSeen = clock();
      drawPlate();
    }
    const p = popupFor(ev, api.selfId);
    if (!p) return;
    float(p);
    if (p.mark) restart(mark, `cf-go-${p.mark}`);
    if (p.at == null && (p.cls === 'hurt' || p.cls === 'absorbed')) flash(p.cls);
    if (p.cls === 'heal' || p.cls === 'kill') flash(p.cls);
    if (p.cls === 'hurt' || p.cls === 'heal') watchHealth();
  });

  api.on('frame', (f) => {
    expire(clock());
    if (active.length) layout(f?.renderer ?? api.renderer);
    watchHealth();
  });
}
