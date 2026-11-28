// Unit tests for Live Compass & Journal Waypoints (client/hud/waypoints.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  bearingTo,
  angularDelta,
  formatDistance,
  projectCompassWaypoint,
  resolveQuestWaypoint,
  normalizeCompassMarkers,
  installCompassWaypoints,
} from '../client/hud/waypoints.js';

// ---------------------------------------------------------------- pure math

test('bearingTo matches Daggerfall World yaw convention (0 = North/-z, positive clockwise)', () => {
  assert.equal(bearingTo(0, 0, 0, -10), 0);     // North
  assert.equal(bearingTo(0, 0, 10, -10), 45);   // NE
  assert.equal(bearingTo(0, 0, 10, 0), 90);     // East
  assert.equal(bearingTo(0, 0, 10, 10), 135);   // SE
  assert.equal(bearingTo(0, 0, 0, 10), 180);    // South
  assert.equal(bearingTo(0, 0, -10, 10), 225);  // SW
  assert.equal(bearingTo(0, 0, -10, 0), 270);   // West
  assert.equal(bearingTo(0, 0, -10, -10), 315); // NW

  // Non-zero origin & zero-distance fallback
  assert.equal(bearingTo(100, -50, 100, -90), 0);
  assert.equal(bearingTo(100, -50, 140, -50), 90);
  assert.equal(bearingTo(12, 34, 12, 34), 0);
  assert.equal(bearingTo(NaN, 0, 10, 10), null);
});

test('angularDelta wraps cleanly across 0/360 and stays in [-180, 180]', () => {
  assert.equal(angularDelta(0, 0), 0);
  assert.equal(angularDelta(0, 45), 45);
  assert.equal(angularDelta(0, 315), -45);
  assert.equal(angularDelta(350, 10), 20);
  assert.equal(angularDelta(10, 350), -20);
  assert.equal(angularDelta(730, 350), -20);
  assert.equal(angularDelta(-10, 10), 20);
  assert.equal(Math.abs(angularDelta(0, 180)), 180);
  assert.equal(angularDelta(90, 260), 170);
  assert.equal(angularDelta(90, 280), -170);
});

test('formatDistance formats metres and kilometres cleanly', () => {
  assert.equal(formatDistance(0), '0m');
  assert.equal(formatDistance(42.4), '42m');
  assert.equal(formatDistance(999.4), '999m');
  assert.equal(formatDistance(1250), '1.3km');
  assert.equal(formatDistance(-5), '');
  assert.equal(formatDistance(NaN), '');
});

// ---------------------------------------------------------------- projection & clamping

test('projectCompassWaypoint projects in-view targets, clamps off-screen targets, and handles hints', () => {
  // Dead ahead
  const ahead = projectCompassWaypoint(90, { bearingDeg: 90, distance: 42 }, 120);
  assert.equal(ahead.visible, true);
  assert.equal(ahead.clamped, false);
  assert.equal(ahead.side, 'center');
  assert.equal(ahead.offsetPct, 50);
  assert.equal(ahead.distanceLabel, '42m');

  // 30° to the right inside 120° FOV -> 75%
  const rightInView = projectCompassWaypoint(0, { bearingDeg: 30, distance: 18 }, 120);
  assert.equal(rightInView.clamped, false);
  assert.equal(rightInView.side, 'right');
  assert.equal(rightInView.offsetPct, 75);
  assert.equal(rightInView.distanceLabel, '18m');

  // Wrap-around: facing 350°, target at 20° (+30° right) -> 75%
  const wrapRight = projectCompassWaypoint(350, { bearingDeg: 20, distance: 80 }, 120);
  assert.equal(wrapRight.clamped, false);
  assert.equal(wrapRight.side, 'right');
  assert.equal(wrapRight.offsetPct, 75);

  // Off-screen right (120° clockwise with 120° FOV -> halfFov = 60°)
  const offRight = projectCompassWaypoint(0, { bearingDeg: 120, distance: 65 }, 120);
  assert.equal(offRight.visible, true);
  assert.equal(offRight.clamped, true);
  assert.equal(offRight.side, 'right');
  assert.equal(offRight.offsetPct, 100);
  assert.equal(offRight.distanceLabel, '65m');

  // Off-screen left (110° counter-clockwise)
  const offLeft = projectCompassWaypoint(10, { bearingDeg: 260, distance: 112 }, 120);
  assert.equal(offLeft.visible, true);
  assert.equal(offLeft.clamped, true);
  assert.equal(offLeft.side, 'left');
  assert.equal(offLeft.offsetPct, 0);
  assert.equal(offLeft.distanceLabel, '112m');

  // Direct world coordinate projection with playerPos
  const worldProj = projectCompassWaypoint(0, { x: 0, z: -50, playerPos: { x: 0, z: 0 } }, 120);
  assert.equal(worldProj.bearingDeg, 0);
  assert.equal(worldProj.offsetPct, 50);
  assert.equal(worldProj.distanceLabel, '50m');

  // Cross-town hint-only waypoint (no bearing)
  const hintOnly = projectCompassWaypoint(45, { destinationHint: 'Wayrest' }, 120);
  assert.equal(hintOnly.visible, true);
  assert.equal(hintOnly.directional, false);
  assert.equal(hintOnly.clamped, false);
  assert.equal(hintOnly.side, 'center');
  assert.equal(hintOnly.distanceLabel, 'Wayrest');

  // Null / hidden
  assert.equal(projectCompassWaypoint(0, null, 120).visible, false);
  assert.equal(projectCompassWaypoint(0, { bearingDeg: 0, visible: false }, 120).visible, false);
});

// ---------------------------------------------------------------- quest waypoint resolution

test('resolveQuestWaypoint resolves same-scene entities, town doors, dungeon exits, and cross-town hints', () => {
  const player = { x: 0, y: 0, z: 0 };

  // 1. Direct coordinates on active quest target/stage
  const direct = resolveQuestWaypoint(
    { uid: 'q-direct', title: 'Direct', stages: [{ active: true, label: 'Shrine', x: 30, z: -40, location: 'town:Daggerfall/Gothway Garden' }] },
    player,
    'town:Daggerfall/Gothway Garden',
  );
  assert.equal(direct.sameScene, true);
  assert.equal(direct.x, 30);
  assert.equal(direct.z, -40);
  assert.equal(direct.distanceLabel, '50m');

  // 2. Same-scene questItem entity
  const itemWp = resolveQuestWaypoint(
    { uid: 'q-item', title: 'Lost Ring', places: {} },
    player,
    'interior:Daggerfall/Gothway Garden/0,0/1',
    { entities: [{ id: 'qi-1', kind: 'questItem', name: 'Silver Ring', _quest: { uid: 'q-item' }, x: 0, z: -12 }] },
  );
  assert.equal(itemWp.sameScene, true);
  assert.equal(itemWp.kind, 'quest-item');
  assert.equal(itemWp.label, 'Silver Ring');
  assert.equal(itemWp.distanceLabel, '12m');

  // 3. Same-town building door match via portalId (Lady Brisienna meeting at The Mole and Mug)
  const brisien = {
    uid: 'bris-1',
    name: '_BRISIEN',
    title: 'Lady Brisienna',
    places: {
      'l.00': { interior: "dungeon:Daggerfall/Privateer's Hold", site: "Privateer's Hold" },
      'l.01': { location: 'town:Daggerfall/Gothway Garden', interior: 'interior:Daggerfall/Gothway Garden/3,2/7', buildingName: 'The Mole and Mug' },
    },
    items: { 'i.00': { name: 'letter', held: true, handedOver: false } },
  };
  const doorWp = resolveQuestWaypoint(brisien, player, 'town:Daggerfall/Gothway Garden', {
    doors: [{ portalId: '3,2/7', label: 'The Mole and Mug', x: 40, z: -30, kind: 'building' }],
  });
  assert.equal(doorWp.sameScene, true);
  assert.equal(doorWp.kind, 'quest-door');
  assert.equal(doorWp.label, 'The Mole and Mug');
  assert.equal(doorWp.x, 40);
  assert.equal(doorWp.z, -30);
  assert.equal(doorWp.distanceLabel, '50m');

  // 4. Inside the tavern -> resolves straight to Lady Brisienna NPC entity
  const npcWp = resolveQuestWaypoint(brisien, player, 'interior:Daggerfall/Gothway Garden/3,2/7', {
    entities: [{ id: 'npc:bris', kind: 'npc', name: 'Lady Brisienna', x: 3, z: -4 }],
  });
  assert.equal(npcWp.sameScene, true);
  assert.equal(npcWp.kind, 'quest-npc');
  assert.equal(npcWp.label, 'Lady Brisienna');
  assert.equal(npcWp.distanceLabel, '5m');

  // 5. Cross-town destination hint when in another city
  const crossTown = resolveQuestWaypoint(
    {
      uid: 'q-wayrest',
      title: 'Wayrest Courier',
      places: { 'l.00': { location: 'town:Wayrest/Wayrest', buildingName: 'The Golden Stag' } },
      people: { 'p.00': { name: 'Lord Baren', location: 'town:Wayrest/Wayrest', place: 'l.00' } },
    },
    player,
    'town:Daggerfall/Gothway Garden',
  );
  assert.equal(crossTown.sameScene, false);
  assert.equal(crossTown.destinationHint, 'Wayrest');
  assert.equal(crossTown.distanceLabel, 'Wayrest');

  // 6. Dungeon exit resolution inside Privateer's Hold
  const holdExit = resolveQuestWaypoint(
    {
      uid: 'tut-1',
      name: '_TUTOR__',
      title: 'Tutorial',
      places: { 'l.00': { interior: "dungeon:Daggerfall/Privateer's Hold" } },
    },
    player,
    "dungeon:Daggerfall/Privateer's Hold",
    { mapMarkers: [{ type: 3, x: 0, y: 0, z: -24, label: 'Exit' }] },
  );
  assert.equal(holdExit.sameScene, true);
  assert.equal(holdExit.kind, 'quest-exit');
  assert.equal(holdExit.distanceLabel, '24m');
});

// ---------------------------------------------------------------- dfw:compass-markers & DOM controller

test('installCompassWaypoints projects dfw:waypoint and dfw:compass-markers and reacts to heading', () => {
  // Minimal DOM + EventTarget harness
  const listeners = new Map();
  const win = {
    addEventListener(type, fn) { (listeners.get(type) ?? listeners.set(type, []).get(type)).push(fn); },
    removeEventListener(type, fn) { const arr = listeners.get(type); if (arr) listeners.set(type, arr.filter((f) => f !== fn)); },
    dispatch(type, detail) { for (const fn of listeners.get(type) ?? []) fn({ detail }); },
  };

  class MiniEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.className = '';
      this.children = [];
      this.dataset = {};
      this.attrs = {};
      this.props = {};
      this.hidden = false;
      this.textContent = '';
      this.parentNode = null;
      this.classes = new Set();
      this.classList = {
        toggle: (c, on) => (on ? this.classes.add(c) : this.classes.delete(c)),
        contains: (c) => this.classes.has(c),
      };
      this.style = {
        setProperty: (k, v) => { this.props[k] = String(v); },
        removeProperty: (k) => { delete this.props[k]; },
      };
    }
    append(...kids) { for (const k of kids) { k.parentNode = this; this.children.push(k); } }
    remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this); }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    querySelector(sel) {
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        for (const c of this.children) if (c.className.split(/\s+/).includes(cls)) return c;
      }
      return null;
    }
  }
  const doc = { createElement: (t) => new MiniEl(t) };
  const compass = new MiniEl('div');

  const ctl = installCompassWaypoints(compass, { win, doc, game: null });
  ctl.setPlayerPos({ x: 0, z: 0 });
  win.dispatch('game:heading', { yaw: 0 }); // facing North

  // Quest waypoint 30m directly East (90° -> right edge clamped under 120° FOV since +90° > 60°)
  win.dispatch('dfw:waypoint', {
    waypoint: { id: 'quest:1', kind: 'quest-door', label: 'The Mole and Mug', x: 30, z: 0, sameScene: true },
  });
  // External Co-op Ping marker 20m due North (0° -> dead center) + expired marker ignored
  win.dispatch('dfw:compass-markers', {
    source: 'coop-pings',
    markers: [
      { id: 'ping-1', kind: 'rally', label: 'Ally Rally', x: 0, z: -20 },
      { id: 'ping-old', kind: 'enemy', label: 'Expired', x: 0, z: -10, expiresAt: Date.now() - 1000 },
    ],
  });

  const layer = compass.querySelector('.compass-waypoints');
  assert.ok(layer, 'mounts .compass-waypoints layer');
  assert.equal(layer.children.length, 2, 'renders quest waypoint + 1 live coop ping (expired filtered)');
  assert.equal(compass.classList.contains('has-waypoints'), true);

  const questNode = layer.children.find((n) => n.dataset.key === 'quest:primary');
  assert.equal(questNode.dataset.clamped, 'true');
  assert.equal(questNode.dataset.side, 'right');
  assert.equal(questNode.props['--cw-offset'], '100.00%');

  const pingNode = layer.children.find((n) => n.dataset.key === 'coop-pings:ping-1');
  assert.equal(pingNode.dataset.kind, 'rally');
  assert.equal(pingNode.dataset.clamped, 'false');
  assert.equal(pingNode.dataset.side, 'center');
  assert.equal(pingNode.props['--cw-offset'], '50.00%');

  // Turn player to face East (yaw = π/2) -> quest waypoint moves to center, rally ping moves to left edge!
  win.dispatch('game:heading', { yaw: Math.PI / 2 });
  assert.equal(questNode.dataset.clamped, 'false');
  assert.equal(questNode.dataset.side, 'center');
  assert.equal(questNode.props['--cw-offset'], '50.00%');
  assert.equal(pingNode.dataset.clamped, 'true');
  assert.equal(pingNode.dataset.side, 'left');
  assert.equal(pingNode.props['--cw-offset'], '0.00%');

  // Clear coop pings and quest waypoint
  win.dispatch('dfw:compass-markers', { source: 'coop-pings', markers: [] });
  assert.equal(layer.children.length, 1);
  win.dispatch('dfw:waypoint', { waypoint: null });
  assert.equal(layer.children.length, 0);
  assert.equal(compass.classList.contains('has-waypoints'), false);

  // Verify normalizeCompassMarkers ignores invalid records
  const norm = normalizeCompassMarkers({ source: 'coop-pings', markers: [null, { id: 'bad' }, { id: 'ok', kind: 'loot', x: 5, z: -5 }] });
  assert.equal(norm.markers.length, 1);
  assert.equal(norm.markers[0].id, 'ok');

  ctl.destroy();
});
