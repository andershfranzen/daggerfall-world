// Live Compass & Journal Waypoints — pure math, quest waypoint resolution, and compass DOM layer.
// Pure helpers are DOM-free and safe to import in Node tests.
//
// Coordinate & yaw convention (client/hud-contract.md, client/gameplay/automap/model.js):
//   +y = up, North = -z, East = +x, South = +z, West = -x (metres).
//   yaw = 0° faces North (-z), positive clockwise (90° = East, 180° = South, 270° = West).

const RAD_TO_DEG = 180 / Math.PI;
const DEFAULT_FOV_DEG = 120;
const CENTER_TOLERANCE_DEG = 5;

const cleanZero = (n) => (Object.is(n, -0) ? 0 : n);

/** Normalize an angle in degrees into [0, 360). */
export function normalizeDeg(deg) {
  if (!Number.isFinite(deg)) return 0;
  return cleanZero(((deg % 360) + 360) % 360);
}

/**
 * Bearing in degrees [0, 360) from (fromX, fromZ) to (toX, toZ).
 * Matches Daggerfall World's yaw convention: 0 = North (-z), positive clockwise (90 = East/+x).
 * Returns null if any coordinate is non-finite.
 */
export function bearingTo(fromX, fromZ, toX, toZ) {
  if (!Number.isFinite(fromX) || !Number.isFinite(fromZ) || !Number.isFinite(toX) || !Number.isFinite(toZ)) {
    return null;
  }
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  if (dx === 0 && dz === 0) return 0;
  return normalizeDeg(Math.atan2(dx, -dz) * RAD_TO_DEG);
}

/**
 * Shortest signed angular difference from yawDeg to targetDeg in [-180, 180].
 * Positive = target is clockwise (right); negative = counter-clockwise (left).
 */
export function angularDelta(yawDeg, targetDeg) {
  if (!Number.isFinite(yawDeg) || !Number.isFinite(targetDeg)) return 0;
  const delta = ((((targetDeg - yawDeg) % 360) + 540) % 360) - 180;
  return cleanZero(delta);
}

/** Format a horizontal distance in metres into a compact HUD label (`42m`, `1.2km`). */
export function formatDistance(meters) {
  if (!Number.isFinite(meters) || meters < 0) return '';
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)}km`;
  return `${Math.round(meters)}m`;
}

/**
 * Project a waypoint onto a linear compass ribbon.
 *
 * Accepts a waypoint with either:
 *   - explicit `bearingDeg` / `bearing`, OR
 *   - world coords `{ x, z }` + player position (`waypoint.playerPos` or `{ fromX, fromZ }`), OR
 *   - off-scene / cross-town `destinationHint` / `hint` (no bearing — renders centered hint badge).
 *
 * @param {number} yawDeg Current player heading in degrees (0 = North, positive clockwise)
 * @param {object|null} waypoint Waypoint descriptor
 * @param {number} [fovDeg=120] Total visible compass angle span in degrees
 * @returns {{ offsetPct: number, clamped: boolean, side: 'left'|'right'|'center', distanceLabel: string, visible: boolean, deltaDeg: number, directional: boolean, bearingDeg: number|null }}
 */
export function projectCompassWaypoint(yawDeg, waypoint, fovDeg = DEFAULT_FOV_DEG) {
  if (!waypoint || typeof waypoint !== 'object' || waypoint.visible === false) {
    return {
      offsetPct: 50,
      clamped: false,
      side: 'center',
      distanceLabel: '',
      visible: false,
      deltaDeg: 0,
      directional: false,
      bearingDeg: null,
    };
  }

  const fromX = Number.isFinite(waypoint.fromX) ? waypoint.fromX : waypoint.playerPos?.x;
  const fromZ = Number.isFinite(waypoint.fromZ) ? waypoint.fromZ : waypoint.playerPos?.z;
  const hasWorld = Number.isFinite(waypoint.x) && Number.isFinite(waypoint.z);
  const hasOrigin = Number.isFinite(fromX) && Number.isFinite(fromZ);

  let bearing = null;
  if (Number.isFinite(waypoint.bearingDeg)) bearing = normalizeDeg(waypoint.bearingDeg);
  else if (Number.isFinite(waypoint.bearing)) bearing = normalizeDeg(waypoint.bearing);
  else if (hasWorld && hasOrigin) bearing = bearingTo(fromX, fromZ, waypoint.x, waypoint.z);

  let distance = null;
  if (Number.isFinite(waypoint.distance)) distance = waypoint.distance;
  else if (Number.isFinite(waypoint.distanceMeters)) distance = waypoint.distanceMeters;
  else if (hasWorld && hasOrigin) distance = Math.hypot(waypoint.x - fromX, waypoint.z - fromZ);

  const hint = String(waypoint.destinationHint ?? waypoint.hint ?? waypoint.regionHint ?? '').trim();
  const distanceLabel = typeof waypoint.distanceLabel === 'string' && waypoint.distanceLabel.trim()
    ? waypoint.distanceLabel.trim()
    : (distance !== null ? formatDistance(distance) : hint);

  if (bearing === null) {
    if (!distanceLabel && !waypoint.label) {
      return {
        offsetPct: 50,
        clamped: false,
        side: 'center',
        distanceLabel: '',
        visible: false,
        deltaDeg: 0,
        directional: false,
        bearingDeg: null,
      };
    }
    return {
      offsetPct: 50,
      clamped: false,
      side: 'center',
      distanceLabel: distanceLabel || String(waypoint.label ?? '').trim(),
      visible: true,
      deltaDeg: 0,
      directional: false,
      bearingDeg: null,
    };
  }

  const halfFov = Math.max(10, Number.isFinite(fovDeg) && fovDeg > 0 ? fovDeg / 2 : DEFAULT_FOV_DEG / 2);
  const deltaDeg = angularDelta(Number.isFinite(yawDeg) ? yawDeg : 0, bearing);
  const rawPct = 50 + (deltaDeg / halfFov) * 50;
  const clamped = Math.abs(deltaDeg) > halfFov;
  const offsetPct = Math.max(0, Math.min(100, rawPct));

  let side = 'center';
  if (clamped) side = deltaDeg < 0 ? 'left' : 'right';
  else if (Math.abs(deltaDeg) > CENTER_TOLERANCE_DEG) side = deltaDeg < 0 ? 'left' : 'right';

  return {
    offsetPct: Math.round(offsetPct * 100) / 100,
    clamped,
    side,
    distanceLabel,
    visible: true,
    deltaDeg: Math.round(deltaDeg * 100) / 100,
    directional: true,
    bearingDeg: bearing,
  };
}

// ---------------------------------------------------------------- quest waypoint resolution

function exteriorOf(loc) {
  if (typeof loc !== 'string' || !loc) return null;
  if (loc.startsWith('interior:')) {
    const parts = loc.slice('interior:'.length).split('/');
    if (parts.length >= 2) return `town:${parts[0]}/${parts[1]}`;
  }
  return loc;
}

function shortPlaceHint(loc, fallback = '') {
  if (typeof loc === 'string' && loc) {
    const body = loc.replace(/^[a-z]+:/i, '');
    const parts = body.split('/').filter(Boolean);
    if (parts.length >= 2) return parts[1];
    if (parts.length === 1) return parts[0];
  }
  return String(fallback || '').trim();
}

function sameLocation(targetLoc, currentLoc) {
  if (!targetLoc || !currentLoc) return false;
  return targetLoc === currentLoc;
}

function distanceBetween(a, b) {
  if (!a || !b || !Number.isFinite(a.x) || !Number.isFinite(a.z) || !Number.isFinite(b.x) || !Number.isFinite(b.z)) {
    return null;
  }
  return Math.hypot(b.x - a.x, b.z - a.z);
}

function pickNearest(list, playerPos) {
  if (!Array.isArray(list) || !list.length) return null;
  if (!playerPos || !Number.isFinite(playerPos.x) || !Number.isFinite(playerPos.z)) return list[0];
  let best = list[0];
  let bestDist = Infinity;
  for (const item of list) {
    const d = distanceBetween(playerPos, item);
    if (d !== null && d < bestDist) {
      bestDist = d;
      best = item;
    }
  }
  return best;
}

function matchDoorForPlace(doors, place, playerPos) {
  if (!Array.isArray(doors) || !doors.length || !place) return null;
  const interior = place.interior || (typeof place.location === 'string' && place.location.startsWith('interior:') ? place.location : null);
  const bldgName = String(place.buildingName || place.label || '').trim().toLowerCase();

  const matches = doors.filter((d) => {
    if (!d || !Number.isFinite(d.x) || !Number.isFinite(d.z)) return false;
    if (interior && d.portalId) {
      if (d.portalId === interior || interior.endsWith(`/${d.portalId}`)) return true;
    }
    if (place.dungeon && d.kind === 'dungeon') return true;
    if (bldgName && d.label && String(d.label).trim().toLowerCase() === bldgName) return true;
    return false;
  });
  return pickNearest(matches, playerPos);
}

function matchExitDoor(doors, mapMarkers, playerPos) {
  const candidates = [];
  for (const d of Array.isArray(doors) ? doors : []) {
    if (d && Number.isFinite(d.x) && Number.isFinite(d.z) && (d.kind === 'exit' || d.type === 3)) {
      candidates.push(d);
    }
  }
  for (const m of Array.isArray(mapMarkers) ? mapMarkers : []) {
    if (m && Number.isFinite(m.x) && Number.isFinite(m.z) && m.type === 3) {
      candidates.push(m);
    } else if (m && Array.isArray(m.centre) && m.type === 3) {
      candidates.push({ x: m.centre[0], y: m.centre[1], z: -m.centre[2], type: 3, label: 'Exit' });
    }
  }
  return pickNearest(candidates, playerPos);
}

function makeWaypoint(quest, fields, playerPos) {
  const sameScene = !!(fields.sameScene && Number.isFinite(fields.x) && Number.isFinite(fields.z));
  const dist = sameScene ? distanceBetween(playerPos, fields) : null;
  const destinationHint = String(fields.destinationHint ?? '').trim();
  const distanceLabel = sameScene
    ? (dist !== null ? formatDistance(dist) : '')
    : (destinationHint || String(fields.label || '').trim());

  return {
    id: `quest:${quest.uid || quest.name || 'active'}`,
    source: 'quest',
    kind: fields.kind || 'quest',
    questUid: quest.uid ?? null,
    questTitle: quest.title ?? '',
    label: String(fields.label || quest.title || 'Objective').trim(),
    location: fields.location ?? null,
    sameScene,
    x: sameScene ? fields.x : null,
    y: sameScene && Number.isFinite(fields.y) ? fields.y : null,
    z: sameScene ? fields.z : null,
    distance: dist,
    distanceLabel,
    destinationHint,
  };
}

function resolvePlaceTarget(quest, pl, playerPos, location, { doors = [], mapMarkers = [], labelOverride = null } = {}) {
  if (!pl || typeof pl !== 'object') return null;
  const targetLoc = pl.interior || pl.location || null;
  const townHint = shortPlaceHint(pl.location || pl.interior, pl.townName || pl.site || '');
  const placeLabel = labelOverride || pl.buildingName || townHint || pl.site || quest.title || 'Objective';

  // Direct finite coordinates on the place record for this scene.
  if (Number.isFinite(pl.x) && Number.isFinite(pl.z) && (!targetLoc || sameLocation(targetLoc, location) || sameLocation(pl.location, location))) {
    return makeWaypoint(quest, {
      kind: 'quest',
      label: placeLabel,
      location: targetLoc || location,
      sameScene: true,
      x: pl.x,
      y: pl.y ?? null,
      z: pl.z,
      destinationHint: townHint,
    }, playerPos);
  }

  // Player is in the exterior town where the quest's target building/dungeon entrance sits.
  const targetExt = exteriorOf(targetLoc);
  if (location && targetExt && location === targetExt && (pl.interior || pl.buildingName || pl.dungeon)) {
    const door = matchDoorForPlace(doors, pl, playerPos);
    if (door) {
      return makeWaypoint(quest, {
        kind: 'quest-door',
        label: pl.buildingName || door.label || placeLabel,
        location,
        sameScene: true,
        x: door.x,
        y: door.floor ?? door.y ?? null,
        z: door.z,
        destinationHint: pl.buildingName || door.label || townHint,
      }, playerPos);
    }
    return makeWaypoint(quest, {
      kind: 'quest-landmark',
      label: pl.buildingName || placeLabel,
      location: targetLoc,
      sameScene: false,
      destinationHint: pl.buildingName || townHint,
    }, playerPos);
  }

  // Player is indoors/dungeon while target is outside in town or another settlement -> point to Exit if available.
  if (location && /^(interior|dungeon):/.test(location) && targetLoc && !sameLocation(targetLoc, location)) {
    const exit = matchExitDoor(doors, mapMarkers, playerPos);
    if (exit) {
      return makeWaypoint(quest, {
        kind: 'quest-exit',
        label: townHint ? `Exit → ${townHint}` : 'Exit',
        location,
        sameScene: true,
        x: exit.x,
        y: exit.y ?? null,
        z: exit.z,
        destinationHint: townHint,
      }, playerPos);
    }
  }

  // Cross-town / remote location hint.
  if (targetLoc || townHint) {
    return makeWaypoint(quest, {
      kind: 'quest-travel',
      label: placeLabel,
      location: targetLoc,
      sameScene: false,
      destinationHint: townHint || placeLabel,
    }, playerPos);
  }
  return null;
}

/**
 * Extract a compass/automap waypoint from an active quest, current player position, and location.
 * Handles direct coordinates, live scene entities (quest items, foes, NPCs, givers), town doors,
 * dungeon/interior exits, and cross-town destination hints.
 *
 * @param {object|null} quest Active tracked quest instance
 * @param {{ x: number, y?: number, z: number }|null} [playerPos] Player world coordinates
 * @param {string} [location=''] Current location id (`town:...`, `interior:...`, `dungeon:...`)
 * @param {{ entities?: object[], doors?: object[], mapMarkers?: object[] }} [context]
 */
export function resolveQuestWaypoint(quest, playerPos = null, location = '', context = {}) {
  if (!quest || typeof quest !== 'object') return null;
  const entities = Array.isArray(context.entities) ? context.entities : (Array.isArray(quest.entities) ? quest.entities : []);
  const doors = Array.isArray(context.doors) ? context.doors : [];
  const mapMarkers = Array.isArray(context.mapMarkers) ? context.mapMarkers : [];

  // 1. Direct explicit waypoint / active stage / active target coordinates (generic & test quests).
  const directCandidates = [];
  if (quest.waypoint && typeof quest.waypoint === 'object') directCandidates.push(quest.waypoint);
  if (quest.target && typeof quest.target === 'object') directCandidates.push(quest.target);
  if (Array.isArray(quest.targets)) {
    for (const t of quest.targets) if (t && !t.done && !t.completed) directCandidates.push(t);
  }
  if (Array.isArray(quest.stages)) {
    const activeStage = quest.stages.find((s) => s && (s.active || (!s.done && !s.completed)));
    if (activeStage) directCandidates.push(activeStage.target ?? activeStage);
  }
  for (const cand of directCandidates) {
    if (!cand || typeof cand !== 'object') continue;
    const candLoc = cand.interior || cand.location || null;
    const inScene = !candLoc || !location || sameLocation(candLoc, location);
    if (inScene && Number.isFinite(cand.x) && Number.isFinite(cand.z)) {
      return makeWaypoint(quest, {
        kind: cand.kind || 'quest',
        label: cand.label || cand.name || quest.title,
        location: candLoc || location || null,
        sameScene: true,
        x: cand.x,
        y: cand.y ?? null,
        z: cand.z,
        destinationHint: cand.hint || cand.destinationHint || shortPlaceHint(candLoc),
      }, playerPos);
    }
    if (candLoc && location && !inScene) {
      const resolved = resolvePlaceTarget(quest, cand, playerPos, location, { doors, mapMarkers, labelOverride: cand.label || cand.name });
      if (resolved) return resolved;
    }
  }

  // 2. Quest item currently in the player's scene.
  const sceneItems = entities.filter((e) => e && e.kind === 'questItem' && Number.isFinite(e.x) && Number.isFinite(e.z)
    && (e._quest?.uid === quest.uid || (quest.title && e.quest === quest.title)));
  if (sceneItems.length) {
    const hit = pickNearest(sceneItems, playerPos);
    return makeWaypoint(quest, {
      kind: 'quest-item',
      label: hit.name || 'Quest item',
      location: location || null,
      sameScene: true,
      x: hit.x,
      y: hit.y ?? null,
      z: hit.z,
    }, playerPos);
  }

  // 3. Opening story quests (_TUTOR__ and _BRISIEN).
  if (quest.name === '_TUTOR__') {
    const hold = quest.places?.['l.00'];
    const dfCity = quest.places?.['l.01'];
    if (hold?.interior && location === hold.interior) {
      const exit = matchExitDoor(doors, mapMarkers, playerPos);
      if (exit) {
        return makeWaypoint(quest, {
          kind: 'quest-exit',
          label: "Exit Privateer's Hold",
          location,
          sameScene: true,
          x: exit.x,
          y: exit.y ?? null,
          z: exit.z,
        }, playerPos);
      }
      return makeWaypoint(quest, {
        kind: 'quest',
        label: "Privateer's Hold Exit",
        location,
        sameScene: false,
        destinationHint: 'Find Exit',
      }, playerPos);
    }
    if (dfCity?.location) {
      const inDfCity = location === dfCity.location || exteriorOf(location) === dfCity.location;
      if (!inDfCity) {
        return resolvePlaceTarget(quest, dfCity, playerPos, location, { doors, mapMarkers });
      }
    }
  }

  if (quest.name === '_BRISIEN') {
    const hold = quest.places?.['l.00'];
    const tavern = quest.places?.['l.01'];
    const letter = quest.items?.['i.00'];
    if (hold?.interior && location === hold.interior) {
      const exit = matchExitDoor(doors, mapMarkers, playerPos);
      if (exit) {
        return makeWaypoint(quest, {
          kind: 'quest-exit',
          label: "Exit Privateer's Hold",
          location,
          sameScene: true,
          x: exit.x,
          y: exit.y ?? null,
          z: exit.z,
        }, playerPos);
      }
      return makeWaypoint(quest, {
        kind: 'quest',
        label: "Escape Privateer's Hold",
        location,
        sameScene: false,
        destinationHint: 'Find Exit',
      }, playerPos);
    }
    if (letter?.held && tavern) {
      if (tavern.interior && location === tavern.interior) {
        const brisNpc = pickNearest(entities.filter((e) => e && e.kind === 'npc' && !e.dead && Number.isFinite(e.x) && Number.isFinite(e.z)
          && (/brisienna/i.test(String(e.name || '')) || e._quest?.uid === quest.uid)), playerPos);
        if (brisNpc) {
          return makeWaypoint(quest, {
            kind: 'quest-npc',
            label: brisNpc.name || 'Lady Brisienna',
            location,
            sameScene: true,
            x: brisNpc.x,
            y: brisNpc.y ?? null,
            z: brisNpc.z,
          }, playerPos);
        }
      }
      const res = resolvePlaceTarget(quest, tavern, playerPos, location, { doors, mapMarkers });
      if (res) return res;
    }
  }

  // 4. Active unkilled quest foes.
  for (const foe of Object.values(quest.foes ?? {})) {
    if (!foe || !foe.location || foe.removed) continue;
    const total = Math.max(1, (foe.count || 1) * Math.max(1, foe.ambush || 1));
    const kills = Math.max(0, foe.kills || 0);
    if (kills >= total) continue;

    const pl = foe.place ? quest.places?.[foe.place] : { location: foe.location };
    const foeLoc = pl?.interior || pl?.location || foe.location;

    // Live foe entity in current scene.
    if (!location || sameLocation(foeLoc, location) || sameLocation(foe.location, location)) {
      const foeKind = String(foe.kind || '').toLowerCase();
      const liveFoes = entities.filter((e) => e && e.kind === 'monster' && !e.dead && Number.isFinite(e.x) && Number.isFinite(e.z)
        && (e._quest?.uid === quest.uid || (quest.title && e.quest === quest.title) || (foeKind && String(e.name || e.kind || '').toLowerCase().includes(foeKind))));
      if (liveFoes.length) {
        const hit = pickNearest(liveFoes, playerPos);
        return makeWaypoint(quest, {
          kind: 'quest-foe',
          label: hit.name || foe.kind || 'Target',
          location: location || foeLoc,
          sameScene: true,
          x: hit.x,
          y: hit.y ?? null,
          z: hit.z,
        }, playerPos);
      }
      if (Number.isFinite(foe.x) && Number.isFinite(foe.z)) {
        return makeWaypoint(quest, {
          kind: 'quest-foe',
          label: foe.kind || 'Target',
          location: location || foeLoc,
          sameScene: true,
          x: foe.x,
          y: foe.y ?? null,
          z: foe.z,
        }, playerPos);
      }
    }

    const res = resolvePlaceTarget(quest, pl, playerPos, location, { doors, mapMarkers, labelOverride: pl?.buildingName || foe.kind });
    if (res) return res;
  }

  // 5. Placed uncollected quest items.
  for (const it of Object.values(quest.items ?? {})) {
    if (!it || !it.location || it.held || it.handedOver) continue;
    const pl = it.place ? quest.places?.[it.place] : { location: it.location };
    if (Number.isFinite(it.x) && Number.isFinite(it.z) && (!location || sameLocation(pl?.interior || pl?.location || it.location, location))) {
      return makeWaypoint(quest, {
        kind: 'quest-item',
        label: it.name || 'Quest item',
        location: location || it.location,
        sameScene: true,
        x: it.x,
        y: it.y ?? null,
        z: it.z,
      }, playerPos);
    }
    const res = resolvePlaceTarget(quest, pl, playerPos, location, { doors, mapMarkers, labelOverride: pl?.buildingName || it.name });
    if (res) return res;
  }

  // 6. Held quest item with a delivery/drop place.
  for (const it of Object.values(quest.items ?? {})) {
    if (!it?.held || !Array.isArray(it.dropPlaces)) continue;
    const dropKey = it.dropPlaces.find((pk) => quest.places?.[pk]?.location || quest.places?.[pk]?.interior);
    if (dropKey) {
      const res = resolvePlaceTarget(quest, quest.places[dropKey], playerPos, location, { doors, mapMarkers });
      if (res) return res;
    }
  }

  // 7. Placed non-questor person to meet.
  for (const person of Object.values(quest.people ?? {})) {
    if (!person || person.questor || !person.location || person.hidden || person.destroyed) continue;
    const pl = person.place ? quest.places?.[person.place] : { location: person.location };
    const personLoc = pl?.interior || pl?.location || person.location;

    if (!location || sameLocation(personLoc, location) || sameLocation(person.location, location)) {
      const pname = String(person.name || '').toLowerCase();
      const liveNpcs = entities.filter((e) => e && e.kind === 'npc' && !e.dead && Number.isFinite(e.x) && Number.isFinite(e.z)
        && (e._quest?.uid === quest.uid || (person.id && String(e.id) === String(person.id)) || (pname && String(e.name || '').toLowerCase() === pname)));
      if (liveNpcs.length) {
        const hit = pickNearest(liveNpcs, playerPos);
        return makeWaypoint(quest, {
          kind: 'quest-npc',
          label: hit.name || person.name || 'Contact',
          location: location || personLoc,
          sameScene: true,
          x: hit.x,
          y: hit.y ?? null,
          z: hit.z,
        }, playerPos);
      }
      if (Number.isFinite(person.x) && Number.isFinite(person.z)) {
        return makeWaypoint(quest, {
          kind: 'quest-npc',
          label: person.name || 'Contact',
          location: location || personLoc,
          sameScene: true,
          x: person.x,
          y: person.y ?? null,
          z: person.z,
        }, playerPos);
      }
    }

    const res = resolvePlaceTarget(quest, pl, playerPos, location, { doors, mapMarkers, labelOverride: pl?.buildingName || person.name });
    if (res) return res;
  }

  // 8. Quest giver (same-scene NPC, town building door, or cross-town hint).
  if (quest.giver) {
    const g = quest.giver;
    const gLoc = g.location || null;
    if (!location || !gLoc || sameLocation(gLoc, location)) {
      const gname = String(g.name || '').toLowerCase();
      const liveGivers = entities.filter((e) => e && e.kind === 'npc' && !e.dead && Number.isFinite(e.x) && Number.isFinite(e.z)
        && ((g.id && String(e.id) === String(g.id)) || (gname && String(e.name || '').toLowerCase() === gname)));
      if (liveGivers.length) {
        const hit = pickNearest(liveGivers, playerPos);
        return makeWaypoint(quest, {
          kind: 'quest-npc',
          label: hit.name || g.name || 'Quest giver',
          location: location || gLoc,
          sameScene: true,
          x: hit.x,
          y: hit.y ?? null,
          z: hit.z,
        }, playerPos);
      }
      if (Number.isFinite(g.x) && Number.isFinite(g.z)) {
        return makeWaypoint(quest, {
          kind: 'quest-npc',
          label: g.name || 'Quest giver',
          location: location || gLoc,
          sameScene: true,
          x: g.x,
          y: g.y ?? null,
          z: g.z,
        }, playerPos);
      }
    }
    if (gLoc) {
      const giverPlace = gLoc.startsWith('interior:')
        ? { location: exteriorOf(gLoc), interior: gLoc, buildingName: g.buildingName, townName: g.townName }
        : { location: gLoc, buildingName: g.buildingName, townName: g.townName };
      const res = resolvePlaceTarget(quest, giverPlace, playerPos, location, { doors, mapMarkers, labelOverride: g.buildingName || g.name });
      if (res) return res;
    }
  }

  return null;
}

// ---------------------------------------------------------------- compass DOM controller

/**
 * Normalize an external marker list from a `dfw:compass-markers` CustomEvent.
 * Exported for unit testing.
 */
export function normalizeCompassMarkers(detail, now = Date.now()) {
  if (!detail || typeof detail !== 'object') return { source: null, markers: [] };
  const source = typeof detail.source === 'string' && detail.source.trim() ? detail.source.trim() : 'external';
  const raw = Array.isArray(detail.markers) ? detail.markers : [];
  const markers = [];
  for (let i = 0; i < raw.length && markers.length < 32; i++) {
    const m = raw[i];
    if (!m || typeof m !== 'object') continue;
    if (Number.isFinite(m.expiresAt) && m.expiresAt <= now) continue;
    const hasCoords = Number.isFinite(m.x) && Number.isFinite(m.z);
    const hasBearing = Number.isFinite(m.bearingDeg) || Number.isFinite(m.bearing);
    const hasHint = Boolean(m.destinationHint || m.hint);
    if (!hasCoords && !hasBearing && !hasHint) continue;
    markers.push({
      id: String(m.id ?? `${source}-${i}`),
      source,
      kind: String(m.kind ?? 'marker'),
      label: String(m.label ?? '').trim(),
      x: hasCoords ? m.x : null,
      y: Number.isFinite(m.y) ? m.y : null,
      z: hasCoords ? m.z : null,
      bearingDeg: Number.isFinite(m.bearingDeg) ? m.bearingDeg : (Number.isFinite(m.bearing) ? m.bearing : null),
      distanceLabel: typeof m.distanceLabel === 'string' ? m.distanceLabel : '',
      destinationHint: String(m.destinationHint ?? m.hint ?? '').trim(),
      color: typeof m.color === 'string' ? m.color : '',
      expiresAt: Number.isFinite(m.expiresAt) ? m.expiresAt : null,
      location: typeof m.location === 'string' ? m.location : null,
    });
  }
  return { source, markers };
}

/**
 * Mount the live waypoint & marker projection layer inside `#hud-compass`.
 * Listens to:
 *   - `game:heading` (`{ yaw }` in radians, 0 = North, positive clockwise)
 *   - `dfw:waypoint` (`{ waypoint }` or waypoint object; `null` clears)
 *   - `dfw:compass-markers` (`{ source, markers: [...] }` for Co-op Pings and other systems)
 */
export function installCompassWaypoints(compassEl, { win = globalThis.window, doc = globalThis.document, game = globalThis.dfwGame } = {}) {
  if (!compassEl || !doc?.createElement) return null;
  let layer = compassEl.querySelector?.('.compass-waypoints');
  if (!layer) {
    layer = doc.createElement('div');
    layer.className = 'compass-waypoints';
    layer.setAttribute('aria-hidden', 'true');
    compassEl.append(layer);
  }

  let yawDeg = 0;
  let playerPos = null;
  let currentLocation = game?.location ?? null;
  let questWaypoint = null;
  const externalSources = new Map(); // source -> marker[]
  const nodes = new Map(); // key -> { root, diamond, dist, chevL, chevR }
  let rafId = 0;

  function measureFov() {
    try {
      const width = compassEl.clientWidth || compassEl.getBoundingClientRect?.().width || 0;
      if (width > 0 && win?.getComputedStyle) {
        const degPx = parseFloat(win.getComputedStyle(compassEl).getPropertyValue('--deg-px')) || 1.6;
        if (degPx > 0) return Math.max(60, Math.min(220, width / degPx));
      }
    } catch { /* ignore */ }
    return DEFAULT_FOV_DEG;
  }

  function ensureNode(key, kind, isQuest) {
    let entry = nodes.get(key);
    if (entry) return entry;
    const root = doc.createElement('div');
    root.className = `cw-marker${isQuest ? ' cw-quest' : ' cw-external'}`;
    root.dataset.key = key;
    root.dataset.kind = kind || 'quest';

    const chevL = doc.createElement('span');
    chevL.className = 'cw-chevron cw-chevron-left';
    chevL.textContent = '◂';

    const body = doc.createElement('span');
    body.className = 'cw-body';

    const diamond = doc.createElement('span');
    diamond.className = 'cw-diamond';

    const dist = doc.createElement('span');
    dist.className = 'cw-dist';

    body.append(diamond, dist);

    const chevR = doc.createElement('span');
    chevR.className = 'cw-chevron cw-chevron-right';
    chevR.textContent = '▸';

    root.append(chevL, body, chevR);
    layer.append(root);
    entry = { root, diamond, dist, chevL, chevR };
    nodes.set(key, entry);
    return entry;
  }

  function renderNow() {
    rafId = 0;
    const now = Date.now();
    const fov = measureFov();
    const cam = game?.camera;
    const origin = (cam && Number.isFinite(cam.x) && Number.isFinite(cam.z))
      ? { x: cam.x, y: cam.y, z: cam.z }
      : playerPos;
    if (cam && Number.isFinite(cam.yaw)) {
      yawDeg = normalizeDeg(cam.yaw * RAD_TO_DEG);
    }

    const activeList = [];
    if (questWaypoint) {
      activeList.push({ key: 'quest:primary', isQuest: true, marker: questWaypoint });
    }
    for (const [source, list] of externalSources) {
      for (const m of list) {
        if (Number.isFinite(m.expiresAt) && m.expiresAt <= now) continue;
        if (m.location && currentLocation && m.location !== currentLocation) continue;
        activeList.push({ key: `${source}:${m.id}`, isQuest: false, marker: m });
      }
    }

    const seenKeys = new Set();
    let visibleCount = 0;

    for (const { key, isQuest, marker } of activeList) {
      const proj = projectCompassWaypoint(yawDeg, { ...marker, playerPos: origin }, fov);
      if (!proj.visible) continue;
      seenKeys.add(key);
      visibleCount += 1;

      const entry = ensureNode(key, marker.kind, isQuest);
      entry.root.dataset.kind = marker.kind || (isQuest ? 'quest' : 'marker');
      entry.root.dataset.side = proj.side;
      entry.root.dataset.clamped = proj.clamped ? 'true' : 'false';
      entry.root.dataset.mode = proj.directional ? 'directional' : 'hint';
      entry.root.style.setProperty('--cw-offset', `${proj.offsetPct.toFixed(2)}%`);
      if (marker.color) entry.root.style.setProperty('--cw-color', marker.color);
      else entry.root.style.removeProperty?.('--cw-color');
      if (marker.label) entry.root.setAttribute('title', proj.distanceLabel ? `${marker.label} · ${proj.distanceLabel}` : marker.label);

      const badgeText = proj.distanceLabel || '';
      if (entry.dist.textContent !== badgeText) entry.dist.textContent = badgeText;
      entry.dist.hidden = !badgeText;
      entry.chevL.hidden = !(proj.clamped && proj.side === 'left');
      entry.chevR.hidden = !(proj.clamped && proj.side === 'right');
    }

    for (const [key, entry] of nodes) {
      if (!seenKeys.has(key)) {
        entry.root.remove?.();
        nodes.delete(key);
      }
    }

    compassEl.classList?.toggle?.('has-waypoints', visibleCount > 0);
  }

  function schedule() {
    if (rafId) return;
    if (typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(renderNow);
    } else {
      renderNow();
    }
  }

  const onHeading = (e) => {
    const yaw = Number(e?.detail?.yaw);
    if (!Number.isFinite(yaw)) return;
    yawDeg = normalizeDeg(yaw * RAD_TO_DEG);
    schedule();
  };

  const onWaypoint = (e) => {
    const detail = e?.detail;
    if (detail && typeof detail === 'object' && 'waypoint' in detail) {
      questWaypoint = detail.waypoint ?? null;
      if (detail.playerPos && Number.isFinite(detail.playerPos.x) && Number.isFinite(detail.playerPos.z)) {
        playerPos = { x: detail.playerPos.x, y: detail.playerPos.y ?? 0, z: detail.playerPos.z };
      }
      if (typeof detail.location === 'string') currentLocation = detail.location;
    } else {
      questWaypoint = detail ?? null;
    }
    schedule();
  };

  const onMarkers = (e) => {
    const { source, markers } = normalizeCompassMarkers(e?.detail);
    if (!source) return;
    if (!markers.length) externalSources.delete(source);
    else externalSources.set(source, markers);
    schedule();
  };

  const onScreen = (e) => {
    if (e?.detail?.screen && e.detail.screen !== 'game') {
      questWaypoint = null;
      externalSources.clear();
      schedule();
    }
  };

  win?.addEventListener?.('game:heading', onHeading);
  win?.addEventListener?.('dfw:waypoint', onWaypoint);
  win?.addEventListener?.('dfw:compass-markers', onMarkers);
  win?.addEventListener?.('game:screen', onScreen);

  let lastFrameTick = 0;
  const offFrame = game?.on?.('frame', ({ camera } = {}) => {
    if (!questWaypoint && !externalSources.size) return;
    if (camera && Number.isFinite(camera.x) && Number.isFinite(camera.z)) {
      playerPos = { x: camera.x, y: camera.y ?? 0, z: camera.z };
    }
    const now = Date.now();
    if (now - lastFrameTick >= 50) {
      lastFrameTick = now;
      schedule();
    }
  });
  const offLoc = game?.on?.('location', (ev) => {
    currentLocation = typeof ev === 'string' ? ev : (ev?.location ?? game?.location ?? null);
    schedule();
  });

  const controller = {
    renderNow,
    setHeading(yawRad) {
      if (Number.isFinite(yawRad)) { yawDeg = normalizeDeg(yawRad * RAD_TO_DEG); schedule(); }
    },
    setPlayerPos(pos) {
      if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.z)) { playerPos = pos; schedule(); }
    },
    setWaypoint(wp) { questWaypoint = wp ?? null; schedule(); },
    setMarkers(source, markers) { onMarkers({ detail: { source, markers } }); },
    getState() {
      return {
        yawDeg,
        playerPos,
        questWaypoint,
        sources: [...externalSources.keys()],
        renderedCount: nodes.size,
      };
    },
    destroy() {
      win?.removeEventListener?.('game:heading', onHeading);
      win?.removeEventListener?.('dfw:waypoint', onWaypoint);
      win?.removeEventListener?.('dfw:compass-markers', onMarkers);
      win?.removeEventListener?.('game:screen', onScreen);
      offFrame?.();
      offLoc?.();
      layer.remove?.();
      nodes.clear();
    },
  };

  return controller;
}
