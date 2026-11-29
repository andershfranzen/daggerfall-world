// Quest journal, offers, and live HUD Journey overlay (panel `journal`, HUD `#hud-journey`).
// The server runs the quests (server/rpg/quests.js); this module shows offers, questions,
// active "what's next" objectives, the log and quest items, and sends quest.* intents.
// Quest text arrives from the server, read from the operator's own classic files; nothing is bundled here.
//
// The page always says which state it is in, so "no quests" is never shown for a journal
// that has not arrived: not in the world / loading / quest service missing / disconnected
// (last known journal, read-only) / genuinely empty (with where to find work from here).

import { dateFromMinutes, formatDate } from './atmosphere/calendar.js';
import { locationName } from './api.js';
import {
  isHiddenBackgroundQuest, questDeadline, personalClockMinutes,
  describeQuestStep, selectTrackedQuest, extractQuestWaypoint,
} from './quests/journey.js';

export { isHiddenBackgroundQuest, questDeadline, describeQuestStep, selectTrackedQuest, extractQuestWaypoint };

const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
};

const RESULT = { success: 'Completed', failed: 'Failed', ended: 'Ended' };
const MAX_FEED = 6;
const ROLE_LABEL = { crier: 'Town Crier', noble: 'Noble', fighters: 'Fighters Guild', mages: 'Mages Guild' };
const TRACKED_KEY_PREFIX = 'dfw.journey.tracked.';
const COLLAPSED_KEY = 'dfw.journey.collapsed';

/**
 * Which journal state to show for a merged RPG state. Pure; exported for tests.
 * @returns {{kind:'offline'|'loading'|'unavailable'|'ready', quests?:object, stale?:boolean}}
 */
export function journalState(state, { screen = 'game', connection = 'online' } = {}) {
  const lost = connection === 'lost' || connection === 'closed' || connection === 'connecting';
  const c = state?.character;
  if (!c || typeof c !== 'object') return { kind: screen === 'game' && !lost ? 'loading' : 'offline' };
  const q = c.quests;
  if (!q || typeof q !== 'object' || q.v !== 1) return { kind: 'unavailable', stale: lost };
  return {
    kind: 'ready',
    stale: lost,
    quests: {
      active: Array.isArray(q.active) ? q.active : [],
      done: Array.isArray(q.done) ? q.done : [],
      offer: q.offer && typeof q.offer === 'object' ? q.offer : null,
      minutes: Number.isFinite(q.minutes) ? q.minutes : 0,
    },
  };
}

/** Quest givers in the current place, nearest first (only what the server already shows). */
export function questGiversHere(state, at = null) {
  const list = (state?.entities ?? []).filter((e) => e && e.kind === 'npc' && (e.questGiver || e.journal) && !e.dead);
  const d = (e) => (at && Number.isFinite(e.x) ? Math.hypot(e.x - at.x, e.z - at.z) : 0);
  return list.map((e) => ({ id: String(e.id), name: e.name || 'Someone', role: ROLE_LABEL[e.role] ?? e.title ?? '', distance: at ? Math.round(d(e)) : null }))
    .sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0));
}

export function install(api) {
  const storage = (() => { try { return globalThis.localStorage ?? null; } catch { return null; } })();
  const readCollapsed = () => {
    try { return storage?.getItem(COLLAPSED_KEY) === '1'; } catch { return false; }
  };
  const ui = {
    feed: [], promptText: new Map(), pending: [], unread: 0,
    report: null, busy: false, showReport: false, open: new Set(),
    owner: null, greetedPrompt: false,
    selectedUid: null, trackedUid: null, filter: 'active',
    collapsed: readCollapsed(),
    overlay: null, lastOverlayRender: 0,
    doors: [], doorsLocation: null,
    lastWaypoint: null, lastWaypointKey: null, lastAutomapKey: null,
    lastWaypointCheck: 0,
  };
  let container = null;

  const connection = () => api.connection ?? globalThis.document?.body?.dataset?.conn ?? 'online';
  const current = () => journalState(api.state, { screen: api.screen ?? 'game', connection: connection() });
  const isBlocked = () => (api.screen && api.screen !== 'game')
    || globalThis.document?.getElementById?.('cinematic')?.dataset?.on === 'true';
  const nowPersonal = () => personalClockMinutes(api.state?.character ?? api.character, api.worldMinutes?.() ?? null);
  const currentLocation = () => api.location ?? api.state?.character?.location ?? '';
  const stepFor = (inst) => describeQuestStep(inst, {
    location: currentLocation(),
    nowMinutes: nowPersonal(),
    entities: api.state?.entities ?? [],
  });

  const loadTracked = (owner) => {
    if (!owner) return null;
    try { return storage?.getItem(`${TRACKED_KEY_PREFIX}${owner}`) || null; } catch { return null; }
  };
  const setTracked = (uid) => {
    ui.trackedUid = uid || null;
    if (ui.owner) {
      try {
        if (ui.trackedUid) storage?.setItem(`${TRACKED_KEY_PREFIX}${ui.owner}`, ui.trackedUid);
        else storage?.removeItem(`${TRACKED_KEY_PREFIX}${ui.owner}`);
      } catch { /* ignore */ }
    }
    rerender();
  };
  const setCollapsed = (next) => {
    ui.collapsed = !!next;
    try { storage?.setItem(COLLAPSED_KEY, ui.collapsed ? '1' : '0'); } catch { /* ignore */ }
    renderOverlay();
  };

  const playerPos = () => {
    const c = api.camera;
    return c && Number.isFinite(c.x) && Number.isFinite(c.z) ? { x: c.x, y: c.y ?? 0, z: c.z } : null;
  };
  const doorsHere = () => (ui.doorsLocation === currentLocation() ? ui.doors : []);
  const mapMarkersHere = () => (Array.isArray(api.town?.doors) ? api.town.doors : []);

  function syncWaypoint(trackedArg = undefined) {
    const js = current();
    const loc = currentLocation();
    const pos = playerPos();
    let tracked = trackedArg;
    if (tracked === undefined) {
      if (api.screen !== 'game' || isBlocked() || js.kind !== 'ready') {
        tracked = null;
      } else {
        const visibleActive = js.quests.active.filter((inst) => !isHiddenBackgroundQuest(inst));
        tracked = selectTrackedQuest(visibleActive, ui.trackedUid, nowPersonal());
      }
    }
    const wp = tracked ? extractQuestWaypoint(tracked, {
      playerPos: pos,
      location: loc,
      entities: api.state?.entities ?? [],
      doors: doorsHere(),
      mapMarkers: mapMarkersHere(),
    }) : null;

    const wpKey = wp
      ? JSON.stringify([
        wp.questUid, wp.kind, wp.label, wp.location, wp.sameScene,
        wp.x !== null ? Math.round(wp.x * 4) : null,
        wp.z !== null ? Math.round(wp.z * 4) : null,
        wp.destinationHint,
      ])
      : 'null';

    ui.lastWaypoint = wp;
    if (wpKey !== ui.lastWaypointKey) {
      ui.lastWaypointKey = wpKey;
      const win = globalThis.window;
      if (win?.dispatchEvent && typeof CustomEvent === 'function') {
        win.dispatchEvent(new CustomEvent('dfw:waypoint', {
          detail: { waypoint: wp, playerPos: pos, location: loc },
        }));
      }
    }

    const amapMarkers = (wp && wp.sameScene && Number.isFinite(wp.x) && Number.isFinite(wp.z))
      ? [{ kind: 'waypoint', id: wp.id, x: wp.x, y: wp.y ?? 0, z: wp.z, label: wp.label }]
      : [];
    const amapKey = JSON.stringify([loc, amapMarkers]);
    if (amapKey !== ui.lastAutomapKey) {
      ui.lastAutomapKey = amapKey;
      api.emit('automap:markers', { source: 'quest-waypoint', location: loc, markers: amapMarkers });
    }
    return wp;
  }

  const rerender = () => {
    if (container?.isConnected) render(container);
    syncBadge();
    renderOverlay();
    syncWaypoint();
  };
  const push = (title, text, tone = 'say', uid = null) => {
    if (!text) return;
    ui.feed.unshift({ title, text, tone, uid, at: Date.now() });
    ui.feed.length = Math.min(ui.feed.length, MAX_FEED);
  };
  // The feed and support report are this session's notes; they never carry over to another
  // character or account on the same page.
  const resetSession = () => {
    ui.feed = [];
    ui.promptText.clear();
    ui.pending = [];
    ui.unread = 0;
    ui.report = null;
    ui.showReport = false;
    ui.open.clear();
    ui.busy = false;
    ui.greetedPrompt = false;
    ui.selectedUid = null;
    ui.filter = 'active';
    ui.trackedUid = null;
    ui.lastWaypoint = null;
    ui.lastWaypointKey = null;
    ui.lastAutomapKey = null;
    syncBadge();
    renderOverlay();
    syncWaypoint(null);
  };
  const show = (selectUid = null) => {
    if (selectUid) { ui.selectedUid = selectUid; ui.filter = 'active'; }
    if (api.panel !== 'journal') api.openPanel('journal');
    else rerender();
  };
  const syncBadge = () => {
    const doc = globalThis.document;
    if (!doc?.querySelector) return;
    const js = current();
    const prompts = js.kind === 'ready' ? js.quests.active.filter((i) => i.prompt).length : 0;
    const count = prompts + (api.panel === 'journal' && !isBlocked() ? 0 : ui.unread);
    const badge = count > 0 ? String(Math.min(9, count)) : null;
    for (const sel of ['#hud-bar [data-panel="journal"]', '#menu-cat-journal']) {
      const btn = doc.querySelector(sel);
      if (!btn) continue;
      if (badge) btn.setAttribute('data-badge', badge);
      else btn.removeAttribute?.('data-badge');
    }
  };
  const deliverOrQueue = (fn, { priority = false } = {}) => {
    if (isBlocked()) {
      if (priority) ui.pending.unshift(fn);
      else ui.pending.push(fn);
    } else fn();
  };
  const flushPending = () => {
    if (isBlocked() || !ui.pending.length) return;
    const list = ui.pending.splice(0, ui.pending.length);
    for (const fn of list) fn();
    syncBadge();
    renderOverlay();
  };
  const act = (verb, args, { refocus = false, onSuccess } = {}) => {
    ui.busy = true;
    rerender();
    const r = api.act(verb, args);
    const done = () => {
      ui.busy = false;
      rerender();
      if (refocus && container?.isConnected) {
        const nextBtn = container.querySelector?.('.qj-prompt button, .qj-offer button');
        if (nextBtn?.focus) nextBtn.focus();
        else container.querySelector?.('.qj-root')?.focus?.();
      }
    };
    if (r && typeof r.then === 'function') r.then((result) => {
      done();
      if (result?.ok) onSuccess?.();
    }, done);
    else done();
  };

  function runQuickAction(inst, action) {
    if (!action) return show(inst?.uid);
    switch (action.kind) {
      case 'prompt': return show(inst?.uid);
      case 'map': return api.openPanel('map');
      case 'use': return act('quest.use', { uid: inst.uid, item: action.item });
      case 'drop': return act('quest.drop', { uid: inst.uid, item: action.item });
      case 'take': return act('quest.click', { targetId: action.targetId });
      default: return show(inst?.uid);
    }
  }

  // ---------------------------------------------------------------- HUD Journey overlay

  function ensureOverlay() {
    const doc = globalThis.document;
    if (!doc?.getElementById) return null;
    if (ui.overlay && (ui.overlay.isConnected || ui.overlay.parentNode)) return ui.overlay;
    const host = doc.getElementById('hud');
    if (!host) return null;
    ui.overlay = el('aside', {
      id: 'hud-journey',
      class: 'hud-journey',
      'data-hud-movable': 'journey',
      'aria-label': 'Active journey tracker',
      hidden: true,
    });
    // Mouse clicks on HUD overlay buttons must not steal keyboard focus so Space keeps attacking.
    ui.overlay.addEventListener('mousedown', (e) => { if (e.target?.closest?.('button')) e.preventDefault(); });
    host.append(ui.overlay);
    return ui.overlay;
  }

  function syncOverlayPosition(box) {
    if (!box?.style || box.dataset?.hudMoved === 'true') return;
    const mm = globalThis.document?.getElementById?.('hud-minimap');
    if (mm && !mm.hidden && mm.dataset?.corner === 'top-right' && typeof mm.getBoundingClientRect === 'function') {
      const rect = mm.getBoundingClientRect();
      if (rect.height > 0) {
        box.style.top = `${Math.round(rect.bottom + 8)}px`;
        return;
      }
    }
    box.style.top = '';
  }

  function renderOverlay() {
    const box = ensureOverlay();
    if (!box) return;
    const js = current();
    if (api.screen !== 'game' || isBlocked() || js.kind !== 'ready') {
      box.hidden = true;
      return;
    }
    const visibleActive = js.quests.active.filter((inst) => !isHiddenBackgroundQuest(inst));
    const tracked = selectTrackedQuest(visibleActive, ui.trackedUid, nowPersonal());
    if (tracked?.prompt && /tutorial/i.test(tracked.title) && globalThis.document?.querySelector?.('#hud-tutorial:not([hidden])')) {
      box.hidden = true;
      return;
    }
    const stale = !!js.stale;

    if (!tracked) {
      const givers = questGiversHere(api.state, api.camera ? { x: api.camera.x, z: api.camera.z } : null);
      if (!givers.length) {
        box.hidden = true;
        return;
      }
      box.hidden = false;
      box.dataset.collapsed = String(ui.collapsed);
      box.dataset.urgency = 'idle';
      syncOverlayPosition(box);
      const nearest = givers[0];
      if (ui.collapsed) {
        box.replaceChildren(
          el('button', { type: 'button', class: 'hj-pill', onclick: () => setCollapsed(false), title: 'Expand Journey overlay' },
            el('span', { class: 'hj-kicker', text: 'Journey' }),
            el('span', { class: 'hj-pill-text', text: `Work from ${nearest.name}` }),
            el('span', { class: 'hj-toggle-icon', text: '+' })));
        return;
      }
      box.replaceChildren(
        el('div', { class: 'hj-head' },
          el('span', { class: 'hj-kicker', text: 'Journey' }),
          el('div', { class: 'hj-controls' },
            el('button', { type: 'button', class: 'hj-icon-btn', title: 'Collapse Journey overlay', 'aria-label': 'Collapse Journey overlay', onclick: () => setCollapsed(true) }, '−'))),
        el('p', { class: 'hj-step', text: `No active quest. Talk to ${nearest.name}${nearest.distance !== null ? ` (${nearest.distance} m)` : ''} to ask for work.` }),
        el('div', { class: 'hj-foot' },
          el('button', { type: 'button', class: 'hj-btn', onclick: () => show() }, 'Journal (J)')));
      return;
    }

    const step = stepFor(tracked);
    const waypoint = syncWaypoint(tracked);
    const idx = visibleActive.findIndex((q) => q.uid === tracked.uid);
    const cycle = (delta) => {
      if (visibleActive.length < 2) return;
      const next = visibleActive[(idx + delta + visibleActive.length) % visibleActive.length];
      if (next) setTracked(next.uid);
    };

    box.hidden = false;
    box.dataset.collapsed = String(ui.collapsed);
    box.dataset.urgency = step.urgency;
    syncOverlayPosition(box);

    if (ui.collapsed) {
      box.replaceChildren(
        el('button', { type: 'button', class: 'hj-pill', onclick: () => setCollapsed(false), title: 'Expand Journey overlay' },
          el('span', { class: 'hj-kicker', text: tracked.title }),
          el('span', { class: 'hj-pill-text', text: step.summary }),
          step.dueText ? el('span', { class: 'hj-due', text: step.dueText }) : null,
          el('span', { class: 'hj-toggle-icon', text: '+' })));
      return;
    }

    const actionLabel = step.action ? step.action.label : 'Journal (J)';
    box.replaceChildren(...[
      el('div', { class: 'hj-head' },
        el('span', { class: 'hj-kicker', text: visibleActive.length > 1 ? `Journey · ${idx + 1}/${visibleActive.length}` : 'Journey' }),
        el('div', { class: 'hj-controls' },
          visibleActive.length > 1 ? el('button', { type: 'button', class: 'hj-icon-btn', title: 'Previous quest', 'aria-label': 'Previous quest', onclick: () => cycle(-1) }, '◂') : null,
          visibleActive.length > 1 ? el('button', { type: 'button', class: 'hj-icon-btn', title: 'Next quest', 'aria-label': 'Next quest', onclick: () => cycle(1) }, '▸') : null,
          el('button', { type: 'button', class: 'hj-icon-btn', title: 'Collapse Journey overlay', 'aria-label': 'Collapse Journey overlay', onclick: () => setCollapsed(true) }, '−'))),
      el('div', { class: 'hj-title-row' },
        el('button', { type: 'button', class: 'hj-title-btn', onclick: () => show(tracked.uid), title: 'Open in Journal (J)' }, tracked.title),
        step.dueText ? el('span', { class: `hj-due${step.urgency === 'urgent' ? ' is-urgent' : ''}`, text: step.dueText }) : null),
      el('p', { class: 'hj-step', text: step.summary }),
      step.destination ? el('p', { class: `hj-dest${step.destination.here ? ' is-here' : ''}` },
        el('span', { class: 'hj-dest-tag', text: step.destination.here ? 'Here' : 'Where' }),
        el('span', { text: step.destination.label }),
        waypoint?.distanceLabel ? el('span', { class: 'hj-waypoint-badge', text: waypoint.distanceLabel }) : null) : null,
      el('div', { class: 'hj-foot' },
        el('button', {
          type: 'button',
          class: `hj-btn${step.urgency === 'prompt' || step.urgency === 'ready' ? ' is-primary' : ''}`,
          disabled: ui.busy || stale,
          onclick: () => runQuickAction(tracked, step.action),
        }, actionLabel),
        step.action && step.action.kind !== 'prompt'
          ? el('button', { type: 'button', class: 'hj-btn', onclick: () => show(tracked.uid) }, 'Journal (J)')
          : null),
    ].filter(Boolean));
  }

  // ---------------------------------------------------------------- subscriptions

  api.on('state', (s) => {
    const owner = s?.selfId != null ? `${api.account?.id ?? ''}:${s.selfId}` : null;
    if (!s || (owner && ui.owner && owner !== ui.owner)) resetSession();
    if (owner && owner !== ui.owner) {
      ui.owner = owner;
      ui.trackedUid = loadTracked(owner);
    } else if (!s) {
      ui.owner = null;
    }
    const active = Array.isArray(s?.character?.quests?.active) ? s.character.quests.active : [];
    for (const uid of [...ui.promptText.keys()]) {
      const inst = active.find((i) => i.uid === uid);
      if (!inst?.prompt) ui.promptText.delete(uid);
    }
    if (!ui.greetedPrompt && active.length) {
      ui.greetedPrompt = true;
      const waiting = active.find((i) => i.prompt);
      if (waiting && api.panel !== 'journal') {
        deliverOrQueue(() => {
          if (api.panel !== 'journal' && current().quests?.active?.some((i) => i.uid === waiting.uid && i.prompt)) {
            api.message(`${waiting.title}: question waiting — press J to open Journal.`, { kind: 'quest', ttl: 9000, onclick: () => show(waiting.uid) });
          }
        });
      }
    }
    rerender();
  });
  api.on('account', () => { resetSession(); ui.owner = null; rerender(); });
  api.on('connection', rerender);
  api.on('location', () => { renderOverlay(); syncWaypoint(); });
  api.on('scene', () => { syncWaypoint(); });
  api.on('interiors:doors', ({ location, doors } = {}) => {
    ui.doorsLocation = location ?? currentLocation();
    ui.doors = Array.isArray(doors) ? doors : [];
    syncWaypoint();
    if (api.screen === 'game' && !api.modalOpen) renderOverlay();
  });
  api.on('panel', () => { syncBadge(); renderOverlay(); });
  api.on('screen', () => { flushPending(); syncBadge(); renderOverlay(); syncWaypoint(); });
  api.on('cinematicEnd', () => { flushPending(); syncBadge(); renderOverlay(); syncWaypoint(); });
  api.on('frame', () => {
    const now = Date.now();
    if (now - ui.lastWaypointCheck > 300) {
      ui.lastWaypointCheck = now;
      if (api.screen === 'game') syncWaypoint();
    }
    if (now - ui.lastOverlayRender > 1000) {
      ui.lastOverlayRender = now;
      if (api.screen === 'game' && !api.modalOpen) renderOverlay();
    }
  });
  api.on('event', (ev) => {
    if (!ev || typeof ev.kind !== 'string' || !ev.kind.startsWith('quest')) return;
    // The journal announces quest events itself (a short toast; full text in the page), so
    // main.js must not toast the same text again.
    ev.silent = true;
    switch (ev.kind) {
      case 'questOffer':
        if (ev.talkHandled || (api.panel === 'dialogue' && api.getPanel('dialogue')?.handlesQuestOffers)) rerender();
        else deliverOrQueue(() => show(), { priority: true });
        break;
      case 'questAccepted':
        push(ev.title, ev.text, 'accept', ev.uid ?? null);
        if (!ev.talkHandled && !ev.background) {
          deliverOrQueue(() => {
            if (api.panel !== 'journal') api.message(`Journal: ${ev.title} added.`, { kind: 'quest', onclick: () => show(ev.uid) });
          });
        }
        rerender();
        break;
      case 'questRefused':
        push(ev.title, ev.text, 'refuse', ev.uid ?? null);
        rerender();
        break;
      case 'questMessage': {
        push(ev.title ?? 'Journal', ev.text, 'say', ev.uid ?? null);
        if (api.panel !== 'journal' || isBlocked()) ui.unread += 1;
        if (!ev.talkHandled) {
          const line = formatToastLine(ev.text);
          const long = String(ev.text ?? '').trim().length > 120;
          deliverOrQueue(() => {
            if (ev.uid && api.panel === 'journal') return;
            api.message(line, { kind: 'quest', ttl: long ? 9500 : 5500, onclick: () => show(ev.uid) });
          });
        }
        rerender();
        break;
      }
      case 'questPrompt':
        if (ev.uid && ev.text) ui.promptText.set(ev.uid, ev.text);
        if (ev.talkHandled) rerender();
        else deliverOrQueue(() => show(ev.uid), { priority: true });
        break;
      case 'questLog':
        if (api.panel !== 'journal' || isBlocked()) ui.unread += 1;
        deliverOrQueue(() => {
          if (api.panel !== 'journal') api.message(`Journal updated: ${ev.title}`, { kind: 'quest', onclick: () => show(ev.uid) });
        });
        rerender();
        break;
      case 'questReward':
        deliverOrQueue(() => api.message(ev.gold ? `You receive ${ev.gold} gold.` : `You receive ${ev.item}.`, { kind: 'quest' }));
        break;
      case 'questEnd':
        if (ev.uid) ui.promptText.delete(ev.uid);
        deliverOrQueue(() => api.message(`${ev.title}: ${RESULT[ev.result] ?? ev.result}.`, { kind: 'quest' }));
        rerender();
        break;
      case 'questSound':
        break;
      case 'questCatalog':
        ui.report = ev.report;
        ui.showReport = true;
        rerender();
        break;
      default:
        break;
    }
  });

  // ---------------------------------------------------------------- Journal panel UI

  const nearbyItems = () => (api.state?.entities ?? []).filter((e) => e.kind === 'questItem');
  const dateText = (m) => (Number.isFinite(m) ? formatDate(dateFromMinutes(m)) : '');

  function offerBox(o, stale) {
    return el('section', { class: 'qj-card qj-offer', 'aria-label': 'Quest offer' },
      el('p', { class: 'qj-kicker', text: `${o.giver?.name ?? 'Someone'} offers work` }),
      el('h4', { class: 'qj-title', text: o.title }),
      el('p', { class: 'qj-text', text: reflow(o.text) || '…' }),
      el('div', { class: 'qj-buttons' },
        el('button', { type: 'button', class: 'btn btn-primary', 'data-focus-key': 'qj-accept', disabled: ui.busy || stale, onclick: () => act('quest.accept', { offerId: o.id }, { refocus: true }) }, 'Accept'),
        el('button', { type: 'button', class: 'btn', 'data-focus-key': 'qj-refuse', disabled: ui.busy || stale, onclick: () => act('quest.refuse', { offerId: o.id }, { refocus: true }) }, 'Refuse')));
  }

  function promptBox(inst, text, stale) {
    const opening = /tutorial/i.test(inst.title) && /privateer/i.test(currentLocation());
    const answer = (yes) => act('quest.answer', { uid: inst.uid, yes }, {
      refocus: true,
      onSuccess: opening && yes ? () => { api.closePanel(); api.quickslots?.openTutorial(); } : undefined,
    });
    return el('section', { class: 'qj-card qj-prompt', role: 'group', 'aria-label': 'Question' },
      el('p', { class: 'qj-kicker', text: inst.title }),
      el('p', { class: 'qj-text', text: reflow(text) || 'Will you?' }),
      el('div', { class: 'qj-buttons' },
        el('button', { type: 'button', class: 'btn btn-primary', 'data-focus-key': `qj-yes-${inst.uid}`, disabled: ui.busy || stale, onclick: () => answer(true) }, opening ? 'Start tutorial' : 'Yes'),
        el('button', { type: 'button', class: 'btn', 'data-focus-key': `qj-no-${inst.uid}`, disabled: ui.busy || stale, onclick: () => answer(false) }, opening ? 'Skip tutorial' : 'No')));
  }

  function questRow(inst, { selected, tracked }) {
    const step = stepFor(inst);
    const chipText = inst.prompt ? 'Question' : inst.success ? 'Rewarded' : (step.dueText || 'Active');
    const chipClass = inst.prompt ? 'qj-chip qj-chip-prompt' : inst.success ? 'qj-chip qj-chip-good' : (step.urgency === 'urgent' ? 'qj-chip qj-chip-warn' : 'qj-chip');
    return el('li', { class: `qj-row${selected ? ' is-selected' : ''}${tracked ? ' is-tracked' : ''}`, 'data-quest': inst.uid },
      el('button', {
        type: 'button',
        class: 'qj-row-select',
        'aria-current': selected ? 'true' : null,
        'data-focus-key': `qj-sel-${inst.uid}`,
        onclick: () => { ui.selectedUid = inst.uid; rerender(); },
      },
        el('div', { class: 'qj-row-head' },
          el('strong', { class: 'qj-row-title', text: inst.title }),
          el('span', { class: chipClass, text: chipText })),
        el('p', { class: 'qj-row-next', text: step.summary })),
      el('button', {
        type: 'button',
        class: `qj-track-btn${tracked ? ' is-tracked' : ''}`,
        title: tracked ? 'Tracked on HUD Journey overlay' : 'Track on HUD Journey overlay',
        'aria-label': tracked ? `Tracking ${inst.title}` : `Track ${inst.title} on HUD`,
        'aria-pressed': String(tracked),
        'data-focus-key': `qj-track-${inst.uid}`,
        onclick: () => setTracked(inst.uid),
      }, tracked ? '★' : '☆'));
  }

  function questDetail(inst, { tracked, stale }) {
    const step = stepFor(inst);
    const held = Object.entries(inst.items ?? {}).filter(([, it]) => it.held);
    const status = inst.unavailable ? 'Script unavailable on this server' : inst.success ? 'Rewarded' : 'In progress';
    const expanded = ui.open.has(inst.uid);
    const due = questDeadline(inst);
    const source = inst.giver;
    const place = source?.location && locationName(source.location, null, null, { to: source.location, label: source.buildingName, townName: source.townName });
    const giver = source?.name ? `From ${source.name}${place ? `, ${place}` : ''}` : null;
    const msgs = Array.isArray(inst.messages) ? inst.messages.filter((m) => m && m.text) : [];
    let body;
    if (inst.log?.length) {
      body = el('ol', { class: 'qj-log' }, inst.log.map((e) => el('li', { class: 'qj-text', text: reflow(e.text) })));
    } else if (msgs.length) {
      const latest = msgs[msgs.length - 1];
      const earlier = msgs.slice(0, -1).reverse();
      body = el('div', { class: 'qj-messages' },
        el('p', { class: 'qj-text', text: reflow(latest.text) }),
        earlier.length ? el('details', { class: 'qj-messages' },
          el('summary', { text: `Earlier messages (${earlier.length})` }),
          el('ul', { class: 'qj-messages-list' }, earlier.map((m) => el('li', { class: 'qj-text', text: reflow(m.text) })))) : null);
    } else {
      body = el('p', { class: 'qj-meta', text: 'No journal entry yet.' });
    }
    return el('article', { class: 'qj-detail-card', 'data-quest-detail': inst.uid },
      el('div', { class: 'qj-quest-head' },
        el('h4', { class: 'qj-detail-title', text: inst.title }),
        el('div', { class: 'qj-head-actions' },
          el('button', {
            type: 'button',
            class: `btn btn-small${tracked ? ' btn-primary' : ''}`,
            'aria-pressed': String(tracked),
            'data-focus-key': `qj-detail-track-${inst.uid}`,
            onclick: () => setTracked(inst.uid),
          }, tracked ? '★ Tracked on HUD' : '☆ Track on HUD'),
          el('span', { class: `qj-chip${inst.success ? ' qj-chip-good' : ''}`, text: status }))),
      giver ? el('p', { class: 'qj-meta', text: giver }) : null,
      Number.isFinite(inst.acceptedAt) || due !== null ? el('p', { class: 'qj-meta' },
        Number.isFinite(inst.acceptedAt) ? `Accepted ${dateText(inst.acceptedAt)}` : null,
        Number.isFinite(inst.acceptedAt) && due !== null ? ' · ' : null,
        due !== null ? el('span', { class: 'qj-due', text: `Due by ${dateText(due)}${step.dueText ? ` (${step.dueText})` : ''}` }) : null) : null,
      // Highlighted "What's Next" objective banner
      el('section', { class: `qj-next-box is-${step.urgency}`, 'aria-label': 'Next step' },
        el('div', { class: 'qj-next-top' },
          el('span', { class: 'qj-kicker', text: 'Next step' }),
          step.destination ? el('span', { class: `qj-dest-pill${step.destination.here ? ' is-here' : ''}`, text: step.destination.here ? `Here · ${step.destination.label}` : step.destination.label }) : null),
        el('p', { class: 'qj-next-text', text: step.summary }),
        step.action && step.action.kind !== 'prompt' ? el('div', { class: 'qj-buttons' },
          el('button', {
            type: 'button', class: 'btn btn-small', disabled: ui.busy || stale,
            onclick: () => runQuickAction(inst, step.action),
          }, step.action.label)) : null),
      // Classic escort faces (`add _P_ face`): people travelling with the player for this quest.
      inst.faces?.length ? el('p', { class: 'qj-meta qj-faces', text: `Travelling with you: ${inst.faces.map((f) => f.name).join(', ')}` }) : null,
      body,
      inst.log?.length && msgs.length ? el('details', { class: 'qj-messages' },
        el('summary', { text: `Recent messages (${msgs.length})` }),
        el('ul', { class: 'qj-messages-list' }, [...msgs].reverse().map((m) => el('li', { class: 'qj-text', text: reflow(m.text) })))) : null,
      held.length ? el('div', { class: 'qj-items' },
        el('span', { class: 'qj-meta', text: 'Carrying:' }),
        held.flatMap(([k, it]) => {
          const actions = [];
          const dropPlaces = it.dropPlaces ?? [];
          if (!dropPlaces.length || it.usedMessage || it.useTask) actions.push(el('button', {
            type: 'button', class: 'btn btn-small', 'data-focus-key': `qj-use-${inst.uid}-${k}`, disabled: ui.busy || stale,
            title: it.usedMessage ? 'Read' : 'Use', onclick: () => act('quest.use', { uid: inst.uid, item: k }),
          }, `${it.usedMessage ? 'Read' : 'Use'} ${it.name}`));
          const canReturn = dropPlaces.some((key) => {
            const p = inst.places?.[key];
            return !!p && (p.interior ?? (p.noBuilding ? p.location : null)) === api.location;
          });
          if (canReturn) actions.push(el('button', {
            type: 'button', class: 'btn btn-small', 'data-focus-key': `qj-drop-${inst.uid}-${k}`, disabled: ui.busy || stale,
            onclick: () => act('quest.drop', { uid: inst.uid, item: k }),
          }, `Put back ${it.name}`));
          return actions.length ? actions : el('span', { text: it.name });
        })) : null,
      inst.report || inst.notes?.length ? el('details', { class: 'qj-report', open: expanded, ontoggle: (e) => { if (e.target.open) ui.open.add(inst.uid); else ui.open.delete(inst.uid); } },
        el('summary', { text: 'How this quest runs here' }),
        el('p', { class: 'qj-meta', text: `${inst.report?.source === 'classic' ? 'Logic and text read from your ARENA2 QBN/QRC files.' : 'Logic from the operator’s quest script; text from ARENA2 when present.'} (Script: ${inst.name})` }),
        inst.report?.approximations?.length ? el('ul', { class: 'qj-notes' }, inst.report.approximations.map((a) => el('li', { text: `Simplified: ${a}` }))) : null,
        inst.notes?.length ? el('ul', { class: 'qj-notes' }, inst.notes.map((a) => el('li', { text: `Not supported: ${a}` }))) : null) : null);
  }

  function reportBox(r) {
    return el('section', { class: 'qj-card qj-catalog', 'aria-label': 'Quest support report' },
      el('div', { class: 'qj-quest-head' },
        el('h4', { class: 'qj-title', text: 'Quest support on this server' }),
        el('button', { type: 'button', class: 'btn btn-small', 'data-focus-key': 'qj-catalog-close', onclick: () => { ui.showReport = false; rerender(); } }, 'Close')),
      el('p', { class: 'qj-meta', text: `${r.offerable?.length ?? 0} of ${r.total ?? 0} quests can be offered.` }),
      r.offerable?.length ? el('p', { class: 'qj-text qj-mono', text: r.offerable.map((x) => x.name).join(' ') }) : null,
      r.topBlockers?.length ? el('h5', { class: 'qj-h5', text: 'Most common reasons a quest is held back' }) : null,
      r.topBlockers?.length ? el('ul', { class: 'qj-notes' }, r.topBlockers.slice(0, 10).map((b) => el('li', { text: `${b.quests} × ${b.reason}` }))) : null);
  }

  /** Where to find work from here: named givers in this place, or why there are none. */
  function emptyBox() {
    const loc = api.location ?? '';
    const givers = questGiversHere(api.state, api.camera ? { x: api.camera.x, z: api.camera.z } : null);
    const kids = [el('p', { class: 'menu-empty', text: 'You have no current work.' })];
    if (givers.length) {
      kids.push(el('p', { class: 'qj-meta', text: 'People here who may have work — walk up to one, press the Use key and ask “Any work?”:' }));
      kids.push(el('ul', { class: 'qj-givers' }, givers.slice(0, 8).map((g) => el('li', {},
        el('strong', { text: g.name }),
        g.role ? el('span', { class: 'qj-meta', text: ` · ${g.role}` }) : null,
        g.distance !== null ? el('span', { class: 'qj-meta', text: ` · ${g.distance} m` }) : null))));
    } else {
      const where = loc.startsWith('wilderness:') ? 'in the wilderness' : loc.startsWith('dungeon:') ? 'in this dungeon' : loc.startsWith('interior:') ? 'in this building' : 'here';
      kids.push(el('p', { class: 'qj-meta', text: `No one ${where} offers work. In towns, the town crier, nobles and the Fighters and Mages Guild officials do — open the travel map to go to one.` }));
    }
    return el('section', { class: 'qj-card qj-empty', 'aria-label': 'No current work' }, kids);
  }

  function statusBox(kind) {
    const text = {
      offline: ['Not in the world', 'Your journal is kept on the server and appears here once you enter the world.'],
      loading: ['Loading your journal…', 'Waiting for your character from the server.'],
      unavailable: ['Journal unavailable', 'This server is not running the quest service, so it has not sent a journal. Nothing has been lost.'],
    }[kind];
    return el('section', { class: 'qj-card qj-status', role: 'status', 'data-state': kind },
      el('h4', { class: 'qj-title', text: text[0] }),
      el('p', { class: 'qj-meta', text: text[1] }));
  }

  function render(root) {
    container = root;
    if (api.panel === 'journal' && !isBlocked()) ui.unread = 0;
    const js = current();
    root.dataset.journal = js.kind;
    const kids = [];
    if (js.stale) {
      kids.push(el('p', { class: 'qj-card qj-stale', role: 'status', text: 'Disconnected — this is your journal as last received. Actions resume when you reconnect.' }));
    }
    if (js.kind !== 'ready') {
      kids.push(statusBox(js.kind));
      root.replaceChildren(el('div', { class: 'qj-root', tabindex: '-1' }, kids));
      syncBadge();
      return;
    }
    const q = js.quests;
    if (q.done.length || ui.filter !== 'active') {
      const completed = q.done.filter((quest) => quest.result === 'success').length;
      kids.push(el('nav', { class: 'qj-buttons', 'aria-label': 'Quest history filter' },
        [['active', 'Current'], ['completed', `Completed (${completed})`], ['failed', `Failed or ended (${q.done.length - completed})`]]
          .map(([id, label]) => el('button', {
            type: 'button', class: 'btn btn-small', 'aria-pressed': String(ui.filter === id), 'data-focus-key': `quest-filter-${id}`,
            onclick: () => { ui.filter = id; rerender(); },
          }, label))));
    }
    if (ui.filter !== 'active') {
      const finished = q.done.filter((quest) => (quest.result === 'success') === (ui.filter === 'completed'));
      kids.push(finished.length
        ? el('ul', { class: 'qj-list qj-done' }, finished.map((d) => el('li', { class: 'qj-quest', 'data-quest': d.uid },
          el('div', { class: 'qj-quest-head' },
            el('strong', { class: 'qj-quest-title', text: d.title }),
            el('span', { class: `qj-chip qj-chip-${d.result}`, text: RESULT[d.result] ?? d.result })),
          d.giver || Number.isFinite(d.endedAt) ? el('p', { class: 'qj-meta', text: [typeof d.giver === 'string' ? `From ${d.giver}` : null, Number.isFinite(d.endedAt) ? `${RESULT[d.result] ?? 'Ended'} ${dateText(d.endedAt)}` : null].filter(Boolean).join(' · ') }) : null,
          d.log?.length ? el('p', { class: 'qj-text qj-dim', text: reflow(typeof d.log.at(-1) === 'string' ? d.log.at(-1) : d.log.at(-1)?.text ?? '') }) : null)))
        : el('p', { class: 'qj-meta', text: 'No quests in this view yet.' }));
      root.replaceChildren(el('div', { class: 'qj-root', tabindex: '-1' }, kids));
      syncBadge();
      return;
    }
    const stale = !!js.stale;
    const visibleActive = q.active.filter((inst) => !isHiddenBackgroundQuest(inst));
    const tracked = selectTrackedQuest(visibleActive, ui.trackedUid, nowPersonal());
    let selected = visibleActive.find((i) => i.uid === ui.selectedUid) ?? tracked ?? visibleActive[0] ?? null;
    if (selected) ui.selectedUid = selected.uid;

    if (q.offer) kids.push(offerBox(q.offer, stale));
    const prompt = selected?.prompt ? selected : visibleActive.find((inst) => inst.prompt);
    if (prompt) kids.push(promptBox(prompt, prompt.prompt.text ?? ui.promptText.get(prompt.uid), stale));
    // Only show ephemeral feed messages that are not already persisted inside an active quest card.
    const persistedTexts = new Set();
    for (const inst of visibleActive) {
      if (Array.isArray(inst.messages) && inst.messages.length) {
        for (const m of inst.messages) persistedTexts.add(`${inst.uid}:${m.text}`);
      }
    }
    const extraFeed = ui.feed.filter((f) => !(f.uid && persistedTexts.has(`${f.uid}:${f.text}`)));
    if (extraFeed.length) {
      kids.push(el('section', { class: 'qj-card qj-feed', 'aria-label': 'Recent quest messages', 'aria-live': 'polite' },
        extraFeed.slice(0, 3).map((f) => el('div', { class: `qj-say qj-say-${f.tone}` },
          el('p', { class: 'qj-kicker', text: f.title }),
          el('p', { class: 'qj-text', text: reflow(f.text) })))));
    }
    const items = nearbyItems();
    if (items.length) {
      kids.push(el('section', { class: 'qj-card', 'aria-label': 'Nearby quest objects' },
        el('h5', { class: 'qj-h5', text: 'Nearby' }),
        el('div', { class: 'qj-items' }, items.map((e) => el('button', {
          type: 'button', class: 'btn btn-small', 'data-focus-key': `qj-take-${e.id}`, disabled: ui.busy || stale, onclick: () => act('quest.click', { targetId: e.id }),
        }, `Take ${e.name}`)))));
    }

    if (visibleActive.length) {
      const sidebar = el('div', { class: 'qj-sidebar' },
        el('h4', { class: 'qj-h4', text: `Current work (${visibleActive.length})` }),
        el('ul', { class: 'qj-list qj-nav-list' }, visibleActive.map((inst) => questRow(inst, {
          selected: selected?.uid === inst.uid,
          tracked: tracked?.uid === inst.uid,
        }))));
      const detail = el('div', { class: 'qj-detail' },
        selected ? questDetail(selected, { tracked: tracked?.uid === selected.uid, stale }) : null);
      kids.push(el('div', { class: 'qj-split' }, sidebar, detail));
    } else {
      kids.push(el('h4', { class: 'qj-h4', text: 'Current work' }));
      kids.push(q.offer ? el('p', { class: 'menu-empty', text: 'None yet — accept the offer above to add it.' }) : emptyBox());
    }

    if (ui.showReport && ui.report) kids.push(reportBox(ui.report));
    kids.push(el('details', { class: 'qj-foot' },
      el('summary', { text: 'Quest support' }),
      el('button', { type: 'button', class: 'btn btn-small', 'data-focus-key': 'qj-catalog', disabled: stale, onclick: () => api.act('quest.catalog', {}) }, 'Quest support report')));
    root.replaceChildren(el('div', { class: 'qj-root', tabindex: '-1' }, kids));
    syncBadge();
  }

  api.registerPanel('journal', 'Journal', (root) => render(root));
  api.journey = {
    getTrackedUid: () => ui.trackedUid,
    setTracked,
    setCollapsed,
    isCollapsed: () => ui.collapsed,
    getWaypoint: () => ui.lastWaypoint,
  };
}

function formatToastLine(text) {
  const s = String(text ?? '').split('\n').join(' ').replace(/\s+/g, ' ').trim();
  return s.length > 120 ? `${s.slice(0, 117)}… — press J to read` : s;
}

export default install;

/**
 * Classic QRC text is hard-wrapped for a 320-pixel screen. Join single line breaks so it reflows
 * to the page width; keep blank lines (paragraphs). Exported for tests.
 */
export function reflow(text) {
  return String(text ?? '').replace(/\r/g, '').split(/\n{2,}/).map((p) => p.split('\n').map((l) => l.trim()).filter(Boolean).join(' ')).filter(Boolean).join('\n\n');
}
