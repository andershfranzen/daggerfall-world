// Pure objective extraction & tracking helpers for the Quest Journal and HUD Journey overlay.
// Derives "what's next" strictly from authoritative server quest state (places, people, foes,
// items, prompts, log, messages, clocks) — never hardcodes Bethesda text or spoilers.

import { locationName } from '../api.js';
import { formatCountdown } from '../quickslots.js';
import { resolveQuestWaypoint } from '../../hud/waypoints.js';

export { resolveQuestWaypoint };

const MINUTES_PER_DAY = 1440;

/** True when a quest instance is a silent background script with nothing player-facing to show yet. */
export function isHiddenBackgroundQuest(inst) {
  return !!(inst?.background && !inst.log?.length && !inst.prompt);
}

/** The running player-facing deadline (classic minutes) of a quest instance, or null. */
export function questDeadline(inst) {
  if (!inst || inst.name === '_TUTOR__' || inst.background) return null;
  const brisienPreLetter = inst.name === '_BRISIEN' && !inst.items?.['i.00']?.held && !inst.items?.['i.00']?.handedOver;
  let end = null;
  for (const [key, c] of Object.entries(inst?.clocks ?? {})) {
    if (brisienPreLetter && key === 's.00') continue;
    if (c && c.running && !c.done && Number.isFinite(c.endAt)) end = end === null ? c.endAt : Math.min(end, c.endAt);
  }
  return end;
}

/** Personal quest clock in classic minutes (shared world clock + character personal ledger). */
export function personalClockMinutes(character, worldMinutes = null) {
  const personalOffset = Math.max(0, Number(character?.atmosphere?.personalMinutes) || 0);
  if (Number.isFinite(worldMinutes)) return worldMinutes + personalOffset;
  const qMin = character?.quests?.minutes;
  return Number.isFinite(qMin) ? qMin : null;
}

/** Exterior town/dungeon id of a location string (`interior:Reg/Town/...` -> `town:Reg/Town`). */
function exteriorOfLocation(loc) {
  if (typeof loc !== 'string' || !loc) return null;
  if (loc.startsWith('interior:')) {
    const parts = loc.slice('interior:'.length).split('/');
    if (parts.length >= 2) return `town:${parts[0]}/${parts[1]}`;
  }
  return loc;
}

/** Human-readable place label for a quest place record. */
export function formatPlaceLabel(pl) {
  if (!pl || typeof pl !== 'object') return null;
  const loc = pl.interior || pl.location;
  if (!loc) return pl.site || null;
  const town = typeof pl.location === 'string' && pl.location.startsWith('town:')
    ? locationName(pl.location)
    : null;
  const bldg = pl.buildingName || (pl.label ? `the ${pl.label.toLowerCase()}` : null);
  if (bldg && town && bldg.toLowerCase() !== town.toLowerCase()) return `${bldg}, ${town}`;
  if (bldg) return bldg;
  return locationName(loc, null, null, { to: loc, label: pl.buildingName }) || pl.site || null;
}

function destinationForPlace(pl, currentLocation) {
  if (!pl || typeof pl !== 'object') return null;
  const loc = pl.interior || pl.location;
  if (!loc) return null;
  const label = formatPlaceLabel(pl);
  if (!label) return null;
  const here = currentLocation === loc
    || (pl.location && currentLocation === pl.location && !pl.interior)
    || (pl.location && exteriorOfLocation(currentLocation) === pl.location && !pl.interior);
  const targetExt = exteriorOfLocation(loc);
  const curExt = exteriorOfLocation(currentLocation);
  const travelTarget = targetExt && targetExt !== curExt && /^(town|dungeon):/.test(targetExt) ? targetExt : null;
  return { location: loc, label, here: !!here, travelTarget };
}

function firstSentence(text, max = 112) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const m = clean.match(/^(.+?[.!?])(?:\s|$)/);
  const pick = m && m[1].length >= 18 ? m[1] : clean;
  return pick.length > max ? `${pick.slice(0, max - 1).trimEnd()}…` : pick;
}

/**
 * Derives a clear, concise "what's next" view model for an active quest instance.
 * Pure; exported for tests and shared by both the Journal detail pane and the HUD Journey overlay.
 */
export function describeQuestStep(inst, { location = '', nowMinutes = null, entities = [] } = {}) {
  if (!inst || typeof inst !== 'object') {
    return { summary: '', destination: null, action: null, urgency: 'active', dueMinutes: null, dueText: '' };
  }
  const dueAt = questDeadline(inst);
  const dueMinutes = dueAt !== null && Number.isFinite(nowMinutes) ? dueAt - nowMinutes : null;
  const dueText = dueMinutes !== null ? formatCountdown(dueMinutes) : '';
  const urgentClock = dueMinutes !== null && dueMinutes <= MINUTES_PER_DAY;

  const finish = (summary, { destination = null, action = null, urgency = 'active' } = {}) => ({
    summary,
    destination,
    action,
    urgency: urgency === 'active' && urgentClock ? 'urgent' : urgency,
    dueMinutes,
    dueText,
  });

  // 1. Waiting Yes/No question always takes top priority.
  if (inst.prompt) {
    const label = inst.name === '_TUTOR__'
      ? (inst.prompt.id === 1010 ? 'Choose whether to play the opening tutorial' : 'Answer the tutorial prompt to continue')
      : `Answer a waiting question for ${inst.title}`;
    return finish(label, {
      urgency: 'prompt',
      action: { kind: 'prompt', label: 'Answer (J)' },
    });
  }

  // 2. Quest object lying right here in the player's current room/area.
  const nearbyItem = (entities ?? []).find((e) => e && e.kind === 'questItem' && (e.quest === inst.title || e._quest?.uid === inst.uid));
  if (nearbyItem) {
    return finish(`Pick up ${nearbyItem.name} nearby`, {
      urgency: 'ready',
      action: { kind: 'take', targetId: String(nearbyItem.id), label: `Take ${nearbyItem.name}` },
    });
  }

  // 3. Held quest item that can be placed back at the current location.
  for (const [k, it] of Object.entries(inst.items ?? {})) {
    if (!it?.held || !Array.isArray(it.dropPlaces) || !it.dropPlaces.length) continue;
    const atDrop = it.dropPlaces.some((pk) => {
      const pl = inst.places?.[pk];
      return !!pl && (pl.interior ?? (pl.noBuilding ? pl.location : null)) === location;
    });
    if (atDrop) {
      return finish(`Leave the ${it.name} here`, {
        urgency: 'ready',
        action: { kind: 'drop', item: k, label: `Put back ${it.name}` },
      });
    }
  }

  // 4. Story-specific clear guidance for the opening quests (_TUTOR__ & _BRISIEN).
  if (inst.name === '_TUTOR__') {
    const hold = inst.places?.['l.00'];
    const dfCity = inst.places?.['l.01'];
    const inHold = !!hold?.interior && location === hold.interior;
    const inDfCity = !!dfCity?.location && (location === dfCity.location || exteriorOfLocation(location) === dfCity.location);
    if (inHold) {
      const lastMsg = Array.isArray(inst.messages) ? inst.messages.at(-1) : null;
      const hint = lastMsg?.id === 1012
        ? 'Practice moving (WASD) and looking around, then explore Privateer’s Hold'
        : 'Explore Privateer’s Hold and find the exit to the Iliac Bay';
      return finish(hint, { destination: destinationForPlace(hold, location) });
    }
    if (!inDfCity && dfCity?.location) {
      return finish('Travel to the city of Daggerfall to continue the tutorial', {
        destination: destinationForPlace(dfCity, location),
        action: { kind: 'map', label: 'Travel Map (M)' },
      });
    }
    return finish('Explore the city of Daggerfall and speak with townsfolk (G)', {
      destination: destinationForPlace(dfCity, location),
    });
  }

  if (inst.name === '_BRISIEN') {
    const hold = inst.places?.['l.00'];
    const tavern = inst.places?.['l.01'];
    const letter = inst.items?.['i.00'];
    if (hold?.interior && location === hold.interior) {
      return finish('Escape Privateer’s Hold to begin the Emperor’s quest', {
        destination: destinationForPlace(hold, location),
      });
    }
    if (letter?.held) {
      const dest = tavern?.location ? destinationForPlace(tavern, location) : null;
      if (dest && tavern.interior && location === tavern.interior) {
        return finish('Speak with Lady Brisienna here (G)', {
          destination: dest,
          urgency: 'ready',
          action: { kind: 'use', item: 'i.00', label: 'Read letter' },
        });
      }
      if (dest && tavern.location && exteriorOfLocation(location) === tavern.location && tavern.buildingName) {
        return finish(`Enter ${tavern.buildingName} to meet Lady Brisienna`, {
          destination: dest,
          urgency: 'ready',
          action: { kind: 'use', item: 'i.00', label: 'Read letter' },
        });
      }
      if (dest) {
        return finish(`Meet Lady Brisienna at ${dest.label}`, {
          destination: dest,
          action: { kind: 'use', item: 'i.00', label: 'Read letter' },
        });
      }
      return finish('Read Lady Brisienna’s letter in your Journal', {
        urgency: 'ready',
        action: { kind: 'use', item: 'i.00', label: 'Read letter' },
      });
    }
    if (!letter?.handedOver) {
      return finish('Explore the Iliac Bay while awaiting Lady Brisienna’s courier', {
        urgency: 'waiting',
      });
    }
  }

  // 5. Generic active quest objectives from authoritative resources.
  // 5a. Unkilled quest foes.
  for (const foe of Object.values(inst.foes ?? {})) {
    if (!foe || !foe.location || foe.removed) continue;
    const total = Math.max(1, (foe.count || 1) * Math.max(1, foe.ambush || 1));
    const kills = Math.max(0, foe.kills || 0);
    if (kills >= total) continue;
    const pl = foe.place ? inst.places?.[foe.place] : { location: foe.location };
    const dest = destinationForPlace(pl, location);
    const progress = total > 1 ? ` (${kills}/${total})` : '';
    const where = dest ? (dest.here ? ' here' : ` at ${dest.label}`) : '';
    return finish(`Defeat ${foe.kind || 'the target'}${progress}${where}`, {
      destination: dest,
      urgency: dest?.here ? 'ready' : 'active',
      action: dest?.travelTarget ? { kind: 'map', label: 'Travel Map (M)' } : null,
    });
  }

  // 5b. Placed uncollected quest items.
  for (const it of Object.values(inst.items ?? {})) {
    if (!it || !it.location || it.held || it.handedOver) continue;
    const pl = it.place ? inst.places?.[it.place] : { location: it.location };
    const dest = destinationForPlace(pl, location);
    const where = dest ? (dest.here ? ' here' : ` at ${dest.label}`) : '';
    return finish(`Find ${it.name}${where}`, {
      destination: dest,
      urgency: dest?.here ? 'ready' : 'active',
      action: dest?.travelTarget ? { kind: 'map', label: 'Travel Map (M)' } : null,
    });
  }

  // 5c. Held quest item with a delivery/drop destination.
  for (const [k, it] of Object.entries(inst.items ?? {})) {
    if (!it?.held) continue;
    const dropKey = Array.isArray(it.dropPlaces) ? it.dropPlaces.find((pk) => inst.places?.[pk]?.location) : null;
    if (dropKey) {
      const dest = destinationForPlace(inst.places[dropKey], location);
      return finish(`Bring ${it.name} to ${dest?.label ?? 'its destination'}`, {
        destination: dest,
        action: it.usedMessage ? { kind: 'use', item: k, label: `Read ${it.name}` } : (dest?.travelTarget ? { kind: 'map', label: 'Travel Map (M)' } : null),
      });
    }
  }

  // 5d. Placed non-questor person to meet.
  for (const person of Object.values(inst.people ?? {})) {
    if (!person || person.questor || !person.location || person.hidden || person.destroyed) continue;
    const pl = person.place ? inst.places?.[person.place] : { location: person.location };
    const dest = destinationForPlace(pl, location);
    const where = dest ? (dest.here ? ' here' : ` at ${dest.label}`) : '';
    return finish(`Meet ${person.name}${where}`, {
      destination: dest,
      urgency: dest?.here ? 'ready' : 'active',
      action: dest?.travelTarget ? { kind: 'map', label: 'Travel Map (M)' } : null,
    });
  }

  // 5e. Readable held quest item (letters, notes).
  for (const [k, it] of Object.entries(inst.items ?? {})) {
    if (it?.held && (it.usedMessage || it.useTask)) {
      const logLine = inst.log?.length ? firstSentence(inst.log.at(-1).text) : `Read ${it.name} in your Journal`;
      return finish(logLine, {
        urgency: 'ready',
        action: { kind: 'use', item: k, label: `${it.usedMessage ? 'Read' : 'Use'} ${it.name}` },
      });
    }
  }

  // 5f. Latest journal log or persisted message, or return to giver.
  if (inst.log?.length) {
    const giverPlace = inst.giver?.location ? destinationForPlace({ location: inst.giver.location, buildingName: inst.giver.buildingName }, location) : null;
    return finish(firstSentence(inst.log.at(-1).text), {
      destination: giverPlace,
      action: giverPlace?.travelTarget ? { kind: 'map', label: 'Travel Map (M)' } : null,
    });
  }
  if (inst.messages?.length) {
    return finish(firstSentence(inst.messages.at(-1).text));
  }
  if (inst.giver?.name) {
    const dest = inst.giver.location
      ? destinationForPlace({ location: inst.giver.location, buildingName: inst.giver.buildingName }, location)
      : null;
    return finish(`Speak with ${inst.giver.name}${dest ? ` at ${dest.label}` : ''}`, { destination: dest });
  }
  return finish('Open your Journal (J) for details.');
}

/**
 * Picks which visible active quest the Journey overlay should display:
 *   1. Explicitly tracked quest (if still active & visible)
 *   2. Any quest with a waiting Yes/No prompt
 *   3. Quest with the soonest active player-facing deadline
 *   4. First visible active quest
 */
export function selectTrackedQuest(active, trackedUid = null, nowMinutes = null) {
  const visible = (Array.isArray(active) ? active : []).filter((inst) => inst && !isHiddenBackgroundQuest(inst));
  if (!visible.length) return null;
  if (trackedUid) {
    const pinned = visible.find((i) => i.uid === trackedUid);
    if (pinned) return pinned;
  }
  const prompting = visible.find((i) => i.prompt);
  if (prompting) return prompting;
  let soonest = null;
  let soonestDue = Infinity;
  for (const inst of visible) {
    const due = questDeadline(inst);
    if (due !== null && due < soonestDue) {
      soonestDue = due;
      soonest = inst;
    }
  }
  return soonest ?? visible[0];
}

/**
 * Convenience wrapper combining the active tracked quest and live world context into a
 * normalized compass & automap waypoint (or null if none can be derived).
 */
export function extractQuestWaypoint(inst, { playerPos = null, location = '', entities = [], doors = [], mapMarkers = [] } = {}) {
  return resolveQuestWaypoint(inst, playerPos, location, { entities, doors, mapMarkers });
}
