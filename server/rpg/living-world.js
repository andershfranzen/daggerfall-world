// Living World & Persistent Followers (§9 — Multi-Region Iliac Bay Expansion):
//   - Multi-region named residents (18 across 7 towns & 5 Iliac Bay regions:
//     Daggerfall/Gothway Garden, Daggerfall City, Wayrest, Sentinel, Orsinium,
//     Anticlere & Lainlyn) with deterministic 24-hour schedules.
//   - 4 cross-region trade caravan routes with stable named wain-masters, guards,
//     regional stops, and cargo manifests persisted in world state (`livingWorld/caravan:*`).
//   - Persistent character-specific relationships (`p.rpg.livingWorld.relationships`).
//   - Recruitable persistent followers across multiple regions (`p.rpg.livingWorld.follower`)
//     with recruit, dismiss, stance, and recall across doors — cleanly distinct from
//     classic quest escorts and artifact/conjured allies.
//
// Actions:
//   living.status       { region? }
//   living.talk         { residentId, topic?, region? }
//   living.gift         { residentId, gold?, region? }
//   living.caravan      { region? }
//   follower.recruit    { residentId }
//   follower.dismiss    {}
//   follower.recall     {}
//   follower.stance     { stance: 'follow'|'hold'|'guard' }
//
// Services (ctx.services.livingWorld):
//   pilotTown, regions, residents, caravans, residentAt, caravanAt,
//   residentsInRegion, caravansInRegion, relationshipOf, followerOf,
//   syncFollowerEntity, statusFor

import {
  PILOT_TOWN,
  LIVING_REGIONS,
  SCHEDULED_RESIDENTS,
  CARAVAN_ROUTES,
  extractRegionFromLocation,
  normalizeRegionKey,
} from './living-world-data.js';

export const name = 'livingWorld';
export const WORLD_PREFIX = 'livingWorld/';
export {
  PILOT_TOWN,
  LIVING_REGIONS,
  SCHEDULED_RESIDENTS,
  CARAVAN_ROUTES,
  extractRegionFromLocation,
  normalizeRegionKey,
};

const RESIDENT_BY_ID = new Map(SCHEDULED_RESIDENTS.map((r) => [r.id, r]));
const FOLLOWER_STANCES = new Set(['follow', 'hold', 'guard']);

export function affinityTier(affinity) {
  const n = Number(affinity) || 0;
  if (n >= 60) return 'Sworn Ally';
  if (n >= 30) return 'Trusted';
  if (n >= 10) return 'Friendly';
  if (n <= -20) return 'Distrustful';
  return 'Acquaintance';
}

/** Match a resident against an optional region/town filter. */
export function residentMatchesRegion(resident, regionQuery) {
  if (!regionQuery) return true;
  const raw = String(regionQuery).trim().toLowerCase();
  if (!raw || raw === 'all' || raw === 'all bay' || raw === 'iliac bay') return true;
  if (resident.town.toLowerCase() === raw) return true;
  const canonical = normalizeRegionKey(regionQuery);
  if (!canonical) return false;
  return resident.region === canonical;
}

/** Match a caravan route against an optional region/town filter. */
export function caravanMatchesRegion(route, regionQuery) {
  if (!regionQuery) return true;
  const raw = String(regionQuery).trim().toLowerCase();
  if (!raw || raw === 'all' || raw === 'all bay' || raw === 'iliac bay') return true;
  if (route.stops.some((s) => s.label.toLowerCase().includes(raw) || s.location.toLowerCase().includes(raw))) {
    return true;
  }
  const canonical = normalizeRegionKey(regionQuery);
  if (!canonical) return false;
  return route.regions.includes(canonical) || route.stops.some((s) => s.region === canonical);
}

/** Deterministic building/position of a scheduled resident for a given world hour (0..23). */
export function residentScheduleAt(resident, hour) {
  const h = ((Math.floor(Number(hour) || 0) % 24) + 24) % 24;
  const slot = resident.schedule.find((s) => h >= s.startHour && h < s.endHour) ?? resident.schedule[0];
  return {
    id: resident.id,
    name: resident.name,
    role: resident.role,
    region: resident.region,
    town: resident.town,
    homeTown: resident.homeTown,
    bio: resident.bio,
    recruitable: resident.recruitable,
    hireGold: resident.hireGold ?? 0,
    minAffinity: resident.minAffinity ?? 0,
    combatStyle: resident.combatStyle ?? null,
    location: slot.place,
    building: slot.building,
    label: slot.label,
    x: slot.x,
    z: slot.z,
    hour: h,
  };
}

/** Deterministic cross-scene caravan state for a given world minute timestamp. */
export function caravanStateAt(route, worldMinutes) {
  const mins = Math.max(0, Math.floor(Number(worldMinutes) || 0));
  const totalStops = route.stops.length;
  const legIndex = Math.floor(mins / route.legMinutes);
  const stopIdx = legIndex % totalStops;
  const nextIdx = (stopIdx + 1) % totalStops;
  const stop = route.stops[stopIdx];
  const nextStop = route.stops[nextIdx];
  const progress = Math.round(((mins % route.legMinutes) / route.legMinutes) * 100) / 100;
  return {
    id: route.id,
    name: route.name,
    corridor: route.corridor,
    regions: [...route.regions],
    region: stop.region ?? extractRegionFromLocation(stop.location) ?? route.regions[0],
    nextRegion: nextStop.region ?? extractRegionFromLocation(nextStop.location) ?? route.regions[0],
    actors: [
      { id: route.merchantId, name: route.merchantName, role: 'Caravan Master' },
      { id: route.guardId, name: route.guardName, role: 'Outrider' },
    ],
    location: stop.location,
    stopLabel: stop.label,
    nextLocation: nextStop.location,
    nextLabel: nextStop.label,
    stopIndex: stopIdx,
    totalStops,
    stops: route.stops.map((s) => ({
      location: s.location,
      label: s.label,
      region: s.region ?? extractRegionFromLocation(s.location),
    })),
    x: stop.x,
    z: stop.z,
    legIndex,
    progress,
    goods: [...route.goods],
  };
}

function ensureLivingWorldState(p) {
  if (!p.rpg || typeof p.rpg !== 'object') p.rpg = {};
  const cur = p.rpg.livingWorld;
  if (!cur || typeof cur !== 'object') {
    p.rpg.livingWorld = { relationships: {}, follower: null };
  } else {
    if (!cur.relationships || typeof cur.relationships !== 'object') cur.relationships = {};
    if (cur.follower !== null && typeof cur.follower !== 'object') cur.follower = null;
  }
  return p.rpg.livingWorld;
}

export function install(ctx) {
  const services = (ctx.services ||= {});
  const caravanMeta = new Map(); // caravanId -> { escortsCompleted, lastStop }

  for (const [k, v] of ctx.loadWorld?.(`${WORLD_PREFIX}caravan:`) ?? []) {
    if (v && typeof v === 'object') caravanMeta.set(k.slice(`${WORLD_PREFIX}caravan:`.length), v);
  }

  function worldTime() {
    const c = services.worldClock?.();
    if (c && Number.isFinite(c.minutes)) {
      const hour = Number.isFinite(c.hour) ? c.hour : Math.floor((c.minutes % 1440) / 60);
      return { minutes: Math.trunc(c.minutes), hour };
    }
    const mins = Math.floor((ctx.now?.() ?? Date.now()) / 60_000);
    return { minutes: mins, hour: Math.floor((mins % 1440) / 60) };
  }

  function followerEntityId(playerId) {
    return `follower:${playerId}`;
  }

  function removeFollowerEntity(playerId) {
    const eid = followerEntityId(playerId);
    if (ctx.entities?.has(eid)) ctx.entities.delete(eid);
  }

  function syncFollowerEntity(p) {
    const lw = ensureLivingWorldState(p);
    const f = lw.follower;
    const eid = followerEntityId(p.id);
    if (!f || !f.active) {
      removeFollowerEntity(p.id);
      return null;
    }
    const entity = {
      id: eid,
      kind: 'follower',
      name: f.name,
      role: f.role,
      residentId: f.residentId,
      ownerId: p.id,
      stance: f.stance,
      location: f.location,
      x: Math.round((Number(f.x) || 0) * 100) / 100,
      y: Number(f.y) || 0,
      z: Math.round((Number(f.z) || 0) * 100) / 100,
      isQuestEscort: false,
      isArtifactAlly: false,
      persistentFollower: true,
    };
    ctx.entities?.set(eid, entity);
    return entity;
  }

  function relationshipOf(p, residentId) {
    const lw = ensureLivingWorldState(p);
    const rel = lw.relationships[residentId] ?? { affinity: 0, interactions: 0, giftsGold: 0, lastTalkAt: 0 };
    return { ...rel, tier: affinityTier(rel.affinity) };
  }

  function buildRegionSummaries(allResidents, allCaravans) {
    return LIVING_REGIONS.map((reg) => {
      const regResidents = allResidents.filter((r) => r.region === reg.id);
      const regCaravans = allCaravans.filter((c) => c.regions.includes(reg.id));
      const currentlyHere = allCaravans.filter((c) => c.region === reg.id);
      return {
        id: reg.id,
        label: reg.label,
        summary: reg.summary,
        towns: [...reg.towns],
        residentCount: regResidents.length,
        recruitableCount: regResidents.filter((r) => r.recruitable).length,
        caravanCount: regCaravans.length,
        activeCaravanCount: currentlyHere.length,
        activeCaravanIds: currentlyHere.map((c) => c.id),
      };
    });
  }

  function resolveFilterRegion(regionArg) {
    if (regionArg == null) return null;
    const raw = String(regionArg).trim();
    if (!raw) return null;
    const lower = raw.toLowerCase();
    if (lower === 'all' || lower === 'all bay' || lower === 'iliac bay') return null;
    return normalizeRegionKey(raw) ?? raw;
  }

  function statusFor(p, opts = {}) {
    const { minutes, hour } = worldTime();
    const currentLocation = ctx.location?.(p) ?? p?.rpg?.location ?? PILOT_TOWN;
    const currentRegion = extractRegionFromLocation(currentLocation) ?? 'Daggerfall';
    const filterRegion = resolveFilterRegion(opts?.region);

    const allResidents = SCHEDULED_RESIDENTS.map((r) => ({
      ...residentScheduleAt(r, hour),
      relationship: relationshipOf(p, r.id),
    }));
    const allCaravans = CARAVAN_ROUTES.map((route) => {
      const st = caravanStateAt(route, minutes);
      return { ...st, meta: caravanMeta.get(route.id) ?? { escortsCompleted: 0 } };
    });

    const residents = filterRegion
      ? allResidents.filter((r) => residentMatchesRegion(r, filterRegion))
      : allResidents;
    const caravans = filterRegion
      ? allCaravans.filter((c) => caravanMatchesRegion(c, filterRegion))
      : allCaravans;

    const localResidents = allResidents.filter((r) => r.region === currentRegion);
    const localCaravans = allCaravans.filter((c) => c.regions.includes(currentRegion));
    const regions = buildRegionSummaries(allResidents, allCaravans);
    const activeTowns = new Set(SCHEDULED_RESIDENTS.map((r) => r.homeTown));
    const lw = ensureLivingWorldState(p);

    return {
      pilotTown: PILOT_TOWN,
      currentLocation,
      currentRegion,
      activeRegion: filterRegion ?? 'all',
      hour,
      minutes,
      activeTownCount: activeTowns.size,
      totalResidents: allResidents.length,
      totalCaravans: allCaravans.length,
      regions,
      residents,
      localResidents,
      caravans,
      localCaravans,
      follower: lw.follower ? { ...lw.follower } : null,
      relationships: Object.fromEntries(
        Object.entries(lw.relationships).map(([id, rel]) => [id, { ...rel, tier: affinityTier(rel.affinity) }]),
      ),
    };
  }

  // Follow owner across doors/portals automatically unless stance is 'hold'.
  ctx.on?.('locationChanged', ({ player, to }) => {
    if (!player) return;
    const lw = ensureLivingWorldState(player);
    const f = lw.follower;
    if (!f || !f.active) return;
    if (f.stance === 'hold') return;
    f.location = to;
    f.x = (Number(player.x) || 0) - 1.2;
    f.y = Number(player.rpg?.portal?.footY) || 0;
    f.z = (Number(player.z) || 0) - 1.2;
    syncFollowerEntity(player);
    ctx.dirty(player);
    ctx.notify(player, {
      kind: 'follower',
      follower: { ...f },
      text: `${f.name} followed you to ${to}.`,
    });
  });

  ctx.onJoin?.((p) => {
    const lw = ensureLivingWorldState(p);
    if (lw.follower?.active) syncFollowerEntity(p);
  });

  ctx.onLeave?.((p) => {
    removeFollowerEntity(p.id);
  });

  ctx.onAction?.('living.status', (p, args) => {
    ctx.notify(p, { kind: 'livingWorld', ...statusFor(p, { region: args?.region }), silent: true });
  });

  ctx.onAction?.('living.caravan', (p, args) => {
    const { minutes } = worldTime();
    const filterRegion = resolveFilterRegion(args?.region);
    const matchingRoutes = filterRegion
      ? CARAVAN_ROUTES.filter((r) => caravanMatchesRegion(r, filterRegion))
      : CARAVAN_ROUTES;
    const caravans = matchingRoutes.map((r) => {
      const st = caravanStateAt(r, minutes);
      const meta = caravanMeta.get(r.id) ?? { escortsCompleted: 0 };
      meta.lastStop = st.location;
      caravanMeta.set(r.id, meta);
      ctx.dirtyWorld?.(`${WORLD_PREFIX}caravan:${r.id}`, meta);
      return { ...st, meta };
    });
    const text = caravans.length > 0
      ? `${caravans[0].name} is currently at ${caravans[0].stopLabel} (${caravans.length} active ${caravans.length === 1 ? 'route' : 'routes'}).`
      : `No trade caravans currently scheduled for ${filterRegion}.`;
    ctx.notify(p, {
      kind: 'livingCaravan',
      region: filterRegion ?? 'all',
      caravans,
      totalCaravans: CARAVAN_ROUTES.length,
      text,
    });
  });

  ctx.onAction?.('living.talk', (p, args) => {
    const res = RESIDENT_BY_ID.get(String(args?.residentId ?? ''));
    if (!res) throw new Error('Named resident not found.');
    const lw = ensureLivingWorldState(p);
    ctx.dirty(p);
    const cur = lw.relationships[res.id] ?? { affinity: 0, interactions: 0, giftsGold: 0, lastTalkAt: 0 };
    cur.interactions += 1;
    cur.affinity = Math.min(100, cur.affinity + 5);
    cur.lastTalkAt = Math.trunc(ctx.now?.() ?? Date.now());
    lw.relationships[res.id] = cur;
    const { hour } = worldTime();
    const sched = residentScheduleAt(res, hour);
    ctx.notify(p, {
      kind: 'livingWorld',
      ...statusFor(p, { region: args?.region }),
      spokeWith: res.id,
      text: `${res.name} (${sched.label}, ${res.town}): "Good to see you, ${p.name}." (${affinityTier(cur.affinity)}, affinity ${cur.affinity})`,
    });
  });

  ctx.onAction?.('living.gift', (p, args) => {
    const res = RESIDENT_BY_ID.get(String(args?.residentId ?? ''));
    if (!res) throw new Error('Named resident not found.');
    const gold = Math.max(5, Math.min(500, Math.trunc(Number(args?.gold) || 10)));
    const purse = Number(p.rpg?.gold) || 0;
    if (purse < gold) throw new Error(`You need ${gold} gold to offer that gift.`);
    ctx.dirty(p);
    if (typeof services.takeGold === 'function') services.takeGold(p, gold);
    else p.rpg.gold = purse - gold;

    const lw = ensureLivingWorldState(p);
    const cur = lw.relationships[res.id] ?? { affinity: 0, interactions: 0, giftsGold: 0, lastTalkAt: 0 };
    cur.giftsGold += gold;
    cur.affinity = Math.min(100, cur.affinity + Math.max(3, Math.floor(gold / 5)));
    lw.relationships[res.id] = cur;
    ctx.notify(p, {
      kind: 'livingWorld',
      ...statusFor(p, { region: args?.region }),
      text: `${res.name} gladly accepts your ${gold} gold gift (${affinityTier(cur.affinity)}, affinity ${cur.affinity}).`,
    });
  });

  ctx.onAction?.('follower.recruit', (p, args) => {
    const res = RESIDENT_BY_ID.get(String(args?.residentId ?? ''));
    if (!res) throw new Error('Companion not found.');
    if (!res.recruitable) throw new Error(`${res.name} cannot leave their post in ${res.homeTown}.`);
    const lw = ensureLivingWorldState(p);
    if (lw.follower?.active && lw.follower.residentId === res.id) {
      throw new Error(`${res.name} is already accompanying you.`);
    }
    const rel = relationshipOf(p, res.id);
    if (rel.affinity < (res.minAffinity ?? 0)) {
      throw new Error(`${res.name} requires at least ${res.minAffinity} affinity before travelling with you.`);
    }
    const fee = Math.max(0, res.hireGold ?? 0);
    const purse = Number(p.rpg?.gold) || 0;
    if (fee > 0 && purse < fee) throw new Error(`Recruiting ${res.name} requires ${fee} gold.`);

    ctx.dirty(p);
    if (fee > 0) {
      if (typeof services.takeGold === 'function') services.takeGold(p, fee);
      else p.rpg.gold = purse - fee;
    }
    lw.follower = {
      residentId: res.id,
      name: res.name,
      role: res.role,
      region: res.region,
      town: res.town,
      homeTown: res.homeTown,
      combatStyle: res.combatStyle,
      active: true,
      stance: 'follow',
      location: ctx.location(p),
      x: (Number(p.x) || 0) - 1.2,
      y: Number(p.rpg?.portal?.footY) || 0,
      z: (Number(p.z) || 0) - 1.2,
      recruitedAt: Math.trunc(ctx.now?.() ?? Date.now()),
      isQuestEscort: false,
      isArtifactAlly: false,
    };
    const ent = syncFollowerEntity(p);
    ctx.onRollback?.(() => removeFollowerEntity(p.id));
    ctx.notify(p, {
      kind: 'follower',
      follower: { ...lw.follower },
      entity: ent,
      text: `${res.name} (${res.town}) joins you as a persistent follower.`,
    });
  });

  ctx.onAction?.('follower.dismiss', (p) => {
    const lw = ensureLivingWorldState(p);
    if (!lw.follower?.active) throw new Error('You have no active follower to dismiss.');
    const oldName = lw.follower.name;
    const homeTown = lw.follower.homeTown ?? RESIDENT_BY_ID.get(lw.follower.residentId)?.homeTown ?? PILOT_TOWN;
    const prevEnt = ctx.entities?.get(followerEntityId(p.id)) ?? null;
    ctx.dirty(p);
    lw.follower = {
      ...lw.follower,
      active: false,
      location: homeTown,
      dismissedAt: Math.trunc(ctx.now?.() ?? Date.now()),
    };
    removeFollowerEntity(p.id);
    ctx.onRollback?.(() => {
      if (prevEnt) ctx.entities?.set(prevEnt.id, prevEnt);
    });
    ctx.notify(p, {
      kind: 'follower',
      follower: { ...lw.follower },
      text: `Dismissed ${oldName}; they have returned to ${homeTown}.`,
    });
  });

  ctx.onAction?.('follower.recall', (p) => {
    const lw = ensureLivingWorldState(p);
    if (!lw.follower) throw new Error('You have never recruited a follower to recall.');
    ctx.dirty(p);
    lw.follower.active = true;
    lw.follower.stance = 'follow';
    lw.follower.location = ctx.location(p);
    lw.follower.x = (Number(p.x) || 0) - 1.0;
    lw.follower.y = Number(p.rpg?.portal?.footY) || 0;
    lw.follower.z = (Number(p.z) || 0) - 1.0;
    const ent = syncFollowerEntity(p);
    ctx.notify(p, {
      kind: 'follower',
      follower: { ...lw.follower },
      entity: ent,
      text: `Recalled ${lw.follower.name} to your side at ${lw.follower.location}.`,
    });
  });

  ctx.onAction?.('follower.stance', (p, args) => {
    const stance = String(args?.stance ?? '').toLowerCase();
    if (!FOLLOWER_STANCES.has(stance)) throw new Error('Stance must be follow, hold, or guard.');
    const lw = ensureLivingWorldState(p);
    if (!lw.follower?.active) throw new Error('You have no active follower.');
    ctx.dirty(p);
    lw.follower.stance = stance;
    const ent = syncFollowerEntity(p);
    ctx.notify(p, {
      kind: 'follower',
      follower: { ...lw.follower },
      entity: ent,
      text: `${lw.follower.name} stance set to ${stance}.`,
    });
  });

  services.livingWorld = {
    pilotTown: PILOT_TOWN,
    regions: LIVING_REGIONS,
    residents: SCHEDULED_RESIDENTS,
    caravans: CARAVAN_ROUTES,
    residentAt: (id, hour = worldTime().hour) => {
      const r = RESIDENT_BY_ID.get(id);
      return r ? residentScheduleAt(r, hour) : null;
    },
    caravanAt: (id, minutes = worldTime().minutes) => {
      const r = CARAVAN_ROUTES.find((c) => c.id === id);
      return r ? caravanStateAt(r, minutes) : null;
    },
    residentsInRegion: (region, hour = worldTime().hour) =>
      SCHEDULED_RESIDENTS
        .filter((r) => residentMatchesRegion(r, region))
        .map((r) => residentScheduleAt(r, hour)),
    caravansInRegion: (region, minutes = worldTime().minutes) =>
      CARAVAN_ROUTES
        .filter((c) => caravanMatchesRegion(c, region))
        .map((c) => caravanStateAt(c, minutes)),
    relationshipOf,
    followerOf: (p) => ensureLivingWorldState(p).follower,
    syncFollowerEntity,
    statusFor,
  };
}
