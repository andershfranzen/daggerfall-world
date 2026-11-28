// Multi-region Iliac Bay Living World catalog:
//   - Canonical regions & town normalization across Daggerfall, Wayrest, Sentinel,
//     Orsinium Area, and Anticlere / Lainlyn.
//   - 18 named scheduled residents with deterministic 24-hour routines (keeping the
//     3 original Gothway Garden pilot residents first and 100% backward-compatible).
//   - 4 deterministic cross-region trade caravan routes with named wain-masters,
//     guards, regional stops, and cargo manifests.

export const PILOT_TOWN = 'town:Daggerfall/Gothway Garden';

export const LIVING_REGIONS = Object.freeze([
  Object.freeze({
    id: 'Daggerfall',
    label: 'Daggerfall',
    aliases: Object.freeze(['daggerfall', 'gothway garden', 'gothway']),
    towns: Object.freeze(['Gothway Garden', 'Daggerfall']),
    summary: 'High Rock coast from Gothway Garden to the royal harbor of Daggerfall City.',
  }),
  Object.freeze({
    id: 'Wayrest',
    label: 'Wayrest',
    aliases: Object.freeze(['wayrest', 'wayrest city', 'bjoulsae']),
    towns: Object.freeze(['Wayrest']),
    summary: 'Merchant jewel of the Bjoulsae estuary, court factors, and river docks.',
  }),
  Object.freeze({
    id: 'Sentinel',
    label: 'Sentinel',
    aliases: Object.freeze(['sentinel', 'sentinel city', "alik'r desert", 'alikr']),
    towns: Object.freeze(['Sentinel']),
    summary: 'Crown port of Hammerfell famed for spice bazaars and Redguard sword-singers.',
  }),
  Object.freeze({
    id: 'Orsinium',
    label: 'Orsinium',
    aliases: Object.freeze(['orsinium', 'orsinium area', 'wrothgarian mountains']),
    towns: Object.freeze(['Orsinium']),
    summary: 'Mountain stronghold of Orcish smith-masters and citadel wardens.',
  }),
  Object.freeze({
    id: 'Anticlere',
    label: 'Anticlere',
    aliases: Object.freeze(['anticlere', 'lainlyn', 'anticlere / lainlyn', 'anticlere-lainlyn']),
    towns: Object.freeze(['Anticlere', 'Lainlyn']),
    summary: 'High Road crossroad inns of Anticlere and coastal archives of Lainlyn.',
  }),
]);

const REGION_BY_ALIAS = new Map();
for (const reg of LIVING_REGIONS) {
  REGION_BY_ALIAS.set(reg.id.toLowerCase(), reg.id);
  REGION_BY_ALIAS.set(reg.label.toLowerCase(), reg.id);
  for (const alias of reg.aliases) REGION_BY_ALIAS.set(alias.toLowerCase(), reg.id);
  for (const town of reg.towns) REGION_BY_ALIAS.set(town.toLowerCase(), reg.id);
}

/** Extract canonical Living World region ID from a location string like "town:Wayrest/Wayrest". */
export function extractRegionFromLocation(location) {
  if (!location || typeof location !== 'string') return null;
  const colonIdx = location.indexOf(':');
  const body = colonIdx >= 0 ? location.slice(colonIdx + 1) : location;
  const parts = body.split('/').map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    const hit = REGION_BY_ALIAS.get(part.toLowerCase());
    if (hit) return hit;
  }
  return null;
}

/** Normalize a region filter argument to canonical region ID, or null for "all" / empty. */
export function normalizeRegionKey(input) {
  if (input == null) return null;
  const raw = String(input).trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower === 'all' || lower === 'all bay' || lower === 'iliac' || lower === 'iliac bay' || lower === '*') {
    return null;
  }
  if (REGION_BY_ALIAS.has(lower)) return REGION_BY_ALIAS.get(lower);
  const fromLoc = extractRegionFromLocation(raw);
  if (fromLoc) return fromLoc;
  return null;
}

const freezeSlot = (slot) => Object.freeze({ ...slot });
const freezeResident = (res) => Object.freeze({
  ...res,
  schedule: Object.freeze(res.schedule.map(freezeSlot)),
});

export const SCHEDULED_RESIDENTS = Object.freeze([
  // ── Daggerfall: Gothway Garden (Original 3 pilot residents — preserved 100% compatible) ──
  freezeResident({
    id: 'res-maren-vell',
    name: 'Maren Vell',
    role: 'Quartermaster',
    region: 'Daggerfall',
    town: 'Gothway Garden',
    homeTown: PILOT_TOWN,
    recruitable: false,
    bio: 'Keeps Gothway Garden’s caravan manifests and supply ledgers.',
    schedule: [
      { startHour: 0, endHour: 6, building: 'home', place: 'interior:Daggerfall/Gothway Garden/0,0/0', label: 'Maren’s Cottage', x: -8, z: 6 },
      { startHour: 6, endHour: 17, building: 'market', place: PILOT_TOWN, label: 'Gothway Market Square', x: 6, z: -4 },
      { startHour: 17, endHour: 22, building: 'tavern', place: 'interior:Daggerfall/Gothway Garden/1,0/2', label: 'The Hedge Tavern', x: 2, z: -2 },
      { startHour: 22, endHour: 24, building: 'home', place: 'interior:Daggerfall/Gothway Garden/0,0/0', label: 'Maren’s Cottage', x: -8, z: 6 },
    ],
  }),
  freezeResident({
    id: 'res-aldric-thorne',
    name: 'Aldric Thorne',
    role: 'Sellsword Companion',
    region: 'Daggerfall',
    town: 'Gothway Garden',
    homeTown: PILOT_TOWN,
    recruitable: true,
    hireGold: 50,
    minAffinity: 0,
    combatStyle: 'sword-and-shield',
    bio: 'A dependable Breton bladesman willing to swear companionship across doors and delves.',
    schedule: [
      { startHour: 0, endHour: 7, building: 'tavern', place: 'interior:Daggerfall/Gothway Garden/1,0/2', label: 'The Hedge Tavern', x: 3, z: -3 },
      { startHour: 7, endHour: 18, building: 'gate', place: PILOT_TOWN, label: 'Gothway North Gate', x: -4, z: -10 },
      { startHour: 18, endHour: 24, building: 'tavern', place: 'interior:Daggerfall/Gothway Garden/1,0/2', label: 'The Hedge Tavern', x: 3, z: -3 },
    ],
  }),
  freezeResident({
    id: 'res-lyra-ashford',
    name: 'Lyra Ashford',
    role: 'Hedge Alchemist',
    region: 'Daggerfall',
    town: 'Gothway Garden',
    homeTown: PILOT_TOWN,
    recruitable: true,
    hireGold: 75,
    minAffinity: 10,
    combatStyle: 'restoration-and-frost',
    bio: 'Collects Iliac herbs by dawn and offers restorative aid to trusted allies.',
    schedule: [
      { startHour: 0, endHour: 6, building: 'home', place: 'interior:Daggerfall/Gothway Garden/2,0/5', label: 'Ashford Apothecary', x: 10, z: 8 },
      { startHour: 6, endHour: 12, building: 'garden', place: PILOT_TOWN, label: 'Gothway Herb Verge', x: 12, z: 4 },
      { startHour: 12, endHour: 19, building: 'shop', place: 'interior:Daggerfall/Gothway Garden/3,0/16', label: 'General Store', x: 0, z: -2 },
      { startHour: 19, endHour: 24, building: 'home', place: 'interior:Daggerfall/Gothway Garden/2,0/5', label: 'Ashford Apothecary', x: 10, z: 8 },
    ],
  }),

  // ── Daggerfall: Daggerfall City ──
  freezeResident({
    id: 'res-corvus-delane',
    name: 'Corvus Delane',
    role: 'Harbor Master',
    region: 'Daggerfall',
    town: 'Daggerfall',
    homeTown: 'town:Daggerfall/Daggerfall',
    recruitable: false,
    bio: 'Logs every brigantine and spice bark clearing Daggerfall’s western breakwater.',
    schedule: [
      { startHour: 0, endHour: 5, building: 'home', place: 'interior:Daggerfall/Daggerfall/0,1/4', label: 'Harbor Master’s Loft', x: -16, z: 12 },
      { startHour: 5, endHour: 13, building: 'harbor', place: 'town:Daggerfall/Daggerfall', label: 'Daggerfall Customs Quay', x: -24, z: 22 },
      { startHour: 13, endHour: 19, building: 'office', place: 'interior:Daggerfall/Daggerfall/1,1/9', label: 'Admiralty Ledger Hall', x: -10, z: 14 },
      { startHour: 19, endHour: 24, building: 'tavern', place: 'interior:Daggerfall/Daggerfall/2,0/3', label: 'The Anchor & Oar', x: -6, z: 8 },
    ],
  }),
  freezeResident({
    id: 'res-isolde-march',
    name: 'Isolde March',
    role: 'Guild Scribe',
    region: 'Daggerfall',
    town: 'Daggerfall',
    homeTown: 'town:Daggerfall/Daggerfall',
    recruitable: false,
    bio: 'Copies regional charters and arcane correspondence for the Daggerfall Mages Guild.',
    schedule: [
      { startHour: 0, endHour: 7, building: 'home', place: 'interior:Daggerfall/Daggerfall/3,1/6', label: 'Scribe’s Garret', x: 14, z: 10 },
      { startHour: 7, endHour: 15, building: 'guild', place: 'interior:Daggerfall/Daggerfall/2,2/12', label: 'Mages Guild Scriptorium', x: 8, z: -6 },
      { startHour: 15, endHour: 20, building: 'market', place: 'town:Daggerfall/Daggerfall', label: 'Daggerfall Bookstall Square', x: 4, z: -2 },
      { startHour: 20, endHour: 24, building: 'home', place: 'interior:Daggerfall/Daggerfall/3,1/6', label: 'Scribe’s Garret', x: 14, z: 10 },
    ],
  }),
  freezeResident({
    id: 'res-garrick-lute',
    name: 'Garrick the Lute',
    role: 'Tavern Bard',
    region: 'Daggerfall',
    town: 'Daggerfall',
    homeTown: 'town:Daggerfall/Daggerfall',
    recruitable: false,
    bio: 'Collects Iliac ballads and news from passing caravans to sing by hearthlight.',
    schedule: [
      { startHour: 0, endHour: 9, building: 'inn', place: 'interior:Daggerfall/Daggerfall/1,0/7', label: 'The Lion’s Mane Loft', x: 2, z: 4 },
      { startHour: 9, endHour: 16, building: 'plaza', place: 'town:Daggerfall/Daggerfall', label: 'Castle Fountain Plaza', x: 0, z: -8 },
      { startHour: 16, endHour: 24, building: 'tavern', place: 'interior:Daggerfall/Daggerfall/1,0/7', label: 'The Lion’s Mane Hearth', x: 2, z: 2 },
    ],
  }),
  freezeResident({
    id: 'res-ser-rowan-hale',
    name: 'Ser Rowan Hale',
    role: 'Knight-Errant',
    region: 'Daggerfall',
    town: 'Daggerfall',
    homeTown: 'town:Daggerfall/Daggerfall',
    recruitable: true,
    hireGold: 120,
    minAffinity: 10,
    combatStyle: 'heavy-plate-greatsword',
    bio: 'A sworn Breton knight-errant seeking worthy ventures beyond Daggerfall’s walls.',
    schedule: [
      { startHour: 0, endHour: 6, building: 'barracks', place: 'interior:Daggerfall/Daggerfall/0,2/11', label: 'Dragon Order Barracks', x: -12, z: -14 },
      { startHour: 6, endHour: 14, building: 'courtyard', place: 'town:Daggerfall/Daggerfall', label: 'Daggerfall North Gate', x: -10, z: -18 },
      { startHour: 14, endHour: 19, building: 'smithy', place: 'interior:Daggerfall/Daggerfall/2,1/5', label: 'Royal Armorer’s Yard', x: 6, z: -12 },
      { startHour: 19, endHour: 24, building: 'tavern', place: 'interior:Daggerfall/Daggerfall/1,0/7', label: 'The Lion’s Mane Tavern', x: 3, z: 1 },
    ],
  }),

  // ── Wayrest: Wayrest City ──
  freezeResident({
    id: 'res-cassian-virel',
    name: 'Cassian Virel',
    role: 'Court Factor',
    region: 'Wayrest',
    town: 'Wayrest',
    homeTown: 'town:Wayrest/Wayrest',
    recruitable: false,
    bio: 'Brokers bullion rates and High Road trade tariffs for the Wayrest exchange.',
    schedule: [
      { startHour: 0, endHour: 7, building: 'manor', place: 'interior:Wayrest/Wayrest/1,1/2', label: 'Virel Townhouse', x: 12, z: 10 },
      { startHour: 7, endHour: 16, building: 'exchange', place: 'town:Wayrest/Wayrest', label: 'Wayrest Grand Exchange', x: 4, z: -4 },
      { startHour: 16, endHour: 21, building: 'court', place: 'interior:Wayrest/Wayrest/2,2/8', label: 'Castle Wayrest Gallery', x: 0, z: -16 },
      { startHour: 21, endHour: 24, building: 'manor', place: 'interior:Wayrest/Wayrest/1,1/2', label: 'Virel Townhouse', x: 12, z: 10 },
    ],
  }),
  freezeResident({
    id: 'res-mirelle-sable',
    name: 'Mirelle Sable',
    role: 'Court Alchemist',
    region: 'Wayrest',
    town: 'Wayrest',
    homeTown: 'town:Wayrest/Wayrest',
    recruitable: false,
    bio: 'Distills Bjoulsae river lotus and Alik’r mineral tinctures for Wayrest’s nobles.',
    schedule: [
      { startHour: 0, endHour: 6, building: 'home', place: 'interior:Wayrest/Wayrest/0,1/5', label: 'Sable Crucible', x: -8, z: 6 },
      { startHour: 6, endHour: 12, building: 'market', place: 'town:Wayrest/Wayrest', label: 'Wayrest Apothecary Row', x: -4, z: 2 },
      { startHour: 12, endHour: 20, building: 'shop', place: 'interior:Wayrest/Wayrest/0,1/5', label: 'Sable Crucible Lab', x: -8, z: 6 },
      { startHour: 20, endHour: 24, building: 'tavern', place: 'interior:Wayrest/Wayrest/1,0/4', label: 'The Gilded Goblet', x: 6, z: 8 },
    ],
  }),
  freezeResident({
    id: 'res-tomas-kerr',
    name: 'Tomas Kerr',
    role: 'Dock Watchman',
    region: 'Wayrest',
    town: 'Wayrest',
    homeTown: 'town:Wayrest/Wayrest',
    recruitable: false,
    bio: 'Keeps watch over the Bjoulsae river ferries and Sentinel spice barges.',
    schedule: [
      { startHour: 0, endHour: 6, building: 'docks', place: 'town:Wayrest/Wayrest', label: 'Bjoulsae Lantern Pier', x: -16, z: 22 },
      { startHour: 6, endHour: 14, building: 'barracks', place: 'interior:Wayrest/Wayrest/0,2/9', label: 'Rivergate Watchhouse', x: -14, z: 14 },
      { startHour: 14, endHour: 21, building: 'docks', place: 'town:Wayrest/Wayrest', label: 'Wayrest River Quay', x: -18, z: 24 },
      { startHour: 21, endHour: 24, building: 'tavern', place: 'interior:Wayrest/Wayrest/0,0/3', label: 'The Oarsman’s Rest', x: -10, z: 18 },
    ],
  }),
  freezeResident({
    id: 'res-elara-fenn',
    name: 'Elara Fenn',
    role: 'Wayrest Archer',
    region: 'Wayrest',
    town: 'Wayrest',
    homeTown: 'town:Wayrest/Wayrest',
    recruitable: true,
    hireGold: 110,
    minAffinity: 5,
    combatStyle: 'longbow-skirmisher',
    bio: 'Sharp-eyed Bjoulsae ranger who scouts caravan roads and lends bow support in delves.',
    schedule: [
      { startHour: 0, endHour: 6, building: 'inn', place: 'interior:Wayrest/Wayrest/1,0/4', label: 'The Gilded Goblet', x: 5, z: 7 },
      { startHour: 6, endHour: 13, building: 'rampart', place: 'town:Wayrest/Wayrest', label: 'Wayrest West Rampart', x: -14, z: -10 },
      { startHour: 13, endHour: 19, building: 'range', place: 'town:Wayrest/Wayrest', label: 'Bjoulsae Archery Yard', x: 10, z: -12 },
      { startHour: 19, endHour: 24, building: 'tavern', place: 'interior:Wayrest/Wayrest/1,0/4', label: 'The Gilded Goblet', x: 5, z: 7 },
    ],
  }),

  // ── Sentinel: Sentinel City ──
  freezeResident({
    id: 'res-rashid-al-qamar',
    name: 'Rashid al-Qamar',
    role: 'Alik’r Spice Merchant',
    region: 'Sentinel',
    town: 'Sentinel',
    homeTown: 'town:Sentinel/Sentinel',
    recruitable: false,
    bio: 'Trades saffron, desert amber, and glass vials across the southern Iliac sea lanes.',
    schedule: [
      { startHour: 0, endHour: 6, building: 'home', place: 'interior:Sentinel/Sentinel/1,1/3', label: 'Al-Qamar Courtyard', x: 10, z: 12 },
      { startHour: 6, endHour: 15, building: 'bazaar', place: 'town:Sentinel/Sentinel', label: 'Sentinel Grand Bazaar', x: 4, z: -6 },
      { startHour: 15, endHour: 20, building: 'harbor', place: 'town:Sentinel/Sentinel', label: 'Sentinel Sun Port', x: -16, z: 20 },
      { startHour: 20, endHour: 24, building: 'teahouse', place: 'interior:Sentinel/Sentinel/2,0/6', label: 'Oasis Tea House', x: 8, z: 4 },
    ],
  }),
  freezeResident({
    id: 'res-zaynab-al-hamra',
    name: 'Zaynab al-Hamra',
    role: 'Redguard Sword-Singer',
    region: 'Sentinel',
    town: 'Sentinel',
    homeTown: 'town:Sentinel/Sentinel',
    recruitable: true,
    hireGold: 150,
    minAffinity: 15,
    combatStyle: 'curved-blade-duelist',
    bio: 'Master of curved-blade forms who walks beside allies of proven resolve.',
    schedule: [
      { startHour: 0, endHour: 5, building: 'quarters', place: 'interior:Sentinel/Sentinel/0,2/7', label: 'Hall of Virtues Alcove', x: -8, z: -12 },
      { startHour: 5, endHour: 12, building: 'arena', place: 'town:Sentinel/Sentinel', label: 'Sentinel Training Sands', x: -4, z: -14 },
      { startHour: 12, endHour: 18, building: 'plaza', place: 'town:Sentinel/Sentinel', label: 'Palace Causeway', x: 2, z: -18 },
      { startHour: 18, endHour: 24, building: 'inn', place: 'interior:Sentinel/Sentinel/1,0/2', label: 'Desert Star Inn', x: 6, z: 2 },
    ],
  }),
  freezeResident({
    id: 'res-tariq-ben-salah',
    name: 'Tariq ben Salah',
    role: 'Palace Herald',
    region: 'Sentinel',
    town: 'Sentinel',
    homeTown: 'town:Sentinel/Sentinel',
    recruitable: false,
    bio: 'Announces royal edicts, admiralty dispatches, and bay ferry arrivals at Sentinel Palace.',
    schedule: [
      { startHour: 0, endHour: 7, building: 'quarters', place: 'interior:Sentinel/Sentinel/2,2/9', label: 'Herald’s Chambers', x: 14, z: -10 },
      { startHour: 7, endHour: 14, building: 'palace', place: 'town:Sentinel/Sentinel', label: 'Castle Sentinel Plaza', x: 0, z: -20 },
      { startHour: 14, endHour: 19, building: 'bazaar', place: 'town:Sentinel/Sentinel', label: 'Proclamation Steps', x: 4, z: -4 },
      { startHour: 19, endHour: 24, building: 'quarters', place: 'interior:Sentinel/Sentinel/2,2/9', label: 'Herald’s Chambers', x: 14, z: -10 },
    ],
  }),

  // ── Orsinium Area: Orsinium ──
  freezeResident({
    id: 'res-grom-gro-khash',
    name: 'Grom gro-Khash',
    role: 'Orcish Smith-Master',
    region: 'Orsinium',
    town: 'Orsinium',
    homeTown: 'town:Orsinium Area/Orsinium',
    recruitable: false,
    bio: 'Tempers orichalcum plate and oversees iron convoy shipments down the Wrothgarian passes.',
    schedule: [
      { startHour: 0, endHour: 5, building: 'home', place: 'interior:Orsinium Area/Orsinium/0,1/1', label: 'Khash Forge Quarters', x: -10, z: 8 },
      { startHour: 5, endHour: 16, building: 'foundry', place: 'town:Orsinium Area/Orsinium', label: 'Orsinium Great Foundry', x: -6, z: -4 },
      { startHour: 16, endHour: 20, building: 'market', place: 'town:Orsinium Area/Orsinium', label: 'Iron Convoy Yard', x: 8, z: -10 },
      { startHour: 20, endHour: 24, building: 'hall', place: 'interior:Orsinium Area/Orsinium/1,0/4', label: 'Mead Hall of Malacath', x: 4, z: 6 },
    ],
  }),
  freezeResident({
    id: 'res-shazgob-gra-morg',
    name: 'Shazgob gra-Morg',
    role: 'Stronghold Warden',
    region: 'Orsinium',
    town: 'Orsinium',
    homeTown: 'town:Orsinium Area/Orsinium',
    recruitable: true,
    hireGold: 140,
    minAffinity: 10,
    combatStyle: 'battleaxe-vanguard',
    bio: 'Stalwart Orcish vanguard who guards the mountain approaches and respects strength of deed.',
    schedule: [
      { startHour: 0, endHour: 6, building: 'barracks', place: 'interior:Orsinium Area/Orsinium/0,2/5', label: 'Citadel Garrison', x: -12, z: -12 },
      { startHour: 6, endHour: 15, building: 'gate', place: 'town:Orsinium Area/Orsinium', label: 'Orsinium Citadel Gate', x: 0, z: -16 },
      { startHour: 15, endHour: 20, building: 'overlook', place: 'town:Orsinium Area/Orsinium', label: 'Wrothgarian Overlook', x: 12, z: -14 },
      { startHour: 20, endHour: 24, building: 'hall', place: 'interior:Orsinium Area/Orsinium/1,0/4', label: 'Mead Hall of Malacath', x: 4, z: 6 },
    ],
  }),

  // ── Anticlere / Lainlyn ──
  freezeResident({
    id: 'res-bram-harrow',
    name: 'Bram Harrow',
    role: 'Roadhouse Keeper',
    region: 'Anticlere',
    town: 'Anticlere',
    homeTown: 'town:Anticlere/Anticlere',
    recruitable: false,
    bio: 'Hosts High Road wagoneers and keeps fresh remounts at the Anticlere crossroads inn.',
    schedule: [
      { startHour: 0, endHour: 6, building: 'inn', place: 'interior:Anticlere/Anticlere/0,0/2', label: 'Crossroads Roadhouse', x: 2, z: 4 },
      { startHour: 6, endHour: 12, building: 'stables', place: 'town:Anticlere/Anticlere', label: 'Anticlere Caravan Yard', x: -6, z: -8 },
      { startHour: 12, endHour: 24, building: 'inn', place: 'interior:Anticlere/Anticlere/0,0/2', label: 'Crossroads Roadhouse', x: 2, z: 4 },
    ],
  }),
  freezeResident({
    id: 'res-sylvia-verne',
    name: 'Sylvia Verne',
    role: 'Iliac Bay Scholar',
    region: 'Anticlere',
    town: 'Lainlyn',
    homeTown: 'town:Lainlyn/Lainlyn',
    recruitable: false,
    bio: 'Charts ancient Direnni ruins and maritime trade chronicles from the cliffs of Lainlyn.',
    schedule: [
      { startHour: 0, endHour: 7, building: 'study', place: 'interior:Lainlyn/Lainlyn/1,0/3', label: 'Verne Cliffside Study', x: 8, z: 10 },
      { startHour: 7, endHour: 14, building: 'archive', place: 'interior:Lainlyn/Lainlyn/1,1/6', label: 'Lainlyn Hall of Chronicles', x: 2, z: -6 },
      { startHour: 14, endHour: 19, building: 'harbor', place: 'town:Lainlyn/Lainlyn', label: 'Lainlyn Coastal Landing', x: -12, z: 16 },
      { startHour: 19, endHour: 24, building: 'study', place: 'interior:Lainlyn/Lainlyn/1,0/3', label: 'Verne Cliffside Study', x: 8, z: 10 },
    ],
  }),
]);

export const CARAVAN_ROUTES = Object.freeze([
  // ── Route 0: Original Gothway–Daggerfall caravan — preserved 100% compatible ──
  Object.freeze({
    id: 'caravan-iliac-north',
    name: 'Gothway–Daggerfall Merchant Train',
    corridor: 'Gothway–Daggerfall',
    regions: Object.freeze(['Daggerfall']),
    merchantId: 'caravan-actor-brennan',
    merchantName: 'Brennan the Wain-Master',
    guardId: 'caravan-actor-kestrel',
    guardName: 'Kestrel of the Road',
    legMinutes: 60, // 1 game hour per stop
    stops: Object.freeze([
      Object.freeze({ location: 'town:Daggerfall/Gothway Garden', label: 'Gothway Garden', region: 'Daggerfall', x: 4, z: -14 }),
      Object.freeze({ location: 'town:Daggerfall/Daggerfall', label: 'Daggerfall Gate', region: 'Daggerfall', x: -12, z: 18 }),
      Object.freeze({ location: 'town:Daggerfall/Aldingwall', label: 'Aldingwall Crossing', region: 'Daggerfall', x: 8, z: 6 }),
    ]),
    goods: Object.freeze(['spices', 'timber', 'iron-ingots']),
  }),

  // ── Route 1: Daggerfall–Wayrest High Road ──
  Object.freeze({
    id: 'caravan-high-road',
    name: 'Daggerfall–Wayrest High Road Caravan',
    corridor: 'Daggerfall–Wayrest High Road',
    regions: Object.freeze(['Daggerfall', 'Anticlere', 'Wayrest']),
    merchantId: 'caravan-actor-sabine',
    merchantName: 'Sabine Vance',
    guardId: 'caravan-actor-dorn',
    guardName: 'Dorn Ironhelm',
    legMinutes: 90,
    stops: Object.freeze([
      Object.freeze({ location: 'town:Daggerfall/Daggerfall', label: 'Daggerfall East Gate', region: 'Daggerfall', x: 18, z: -6 }),
      Object.freeze({ location: 'town:Anticlere/Anticlere', label: 'Anticlere Roadhouse', region: 'Anticlere', x: -6, z: -8 }),
      Object.freeze({ location: 'town:Wayrest/Wayrest', label: 'Wayrest Grand Exchange', region: 'Wayrest', x: 4, z: -4 }),
    ]),
    goods: Object.freeze(['breton-silks', 'silverware', 'high-rock-wine', 'alchemical-salts']),
  }),

  // ── Route 2: Wayrest–Sentinel Bay Ferry / Spice Train ──
  Object.freeze({
    id: 'caravan-bay-ferry',
    name: 'Wayrest–Sentinel Bay Ferry & Spice Train',
    corridor: 'Wayrest–Sentinel Bay Ferry/Spice Train',
    regions: Object.freeze(['Wayrest', 'Sentinel', 'Anticlere']),
    merchantId: 'caravan-actor-farid',
    merchantName: 'Captain Farid al-Bahr',
    guardId: 'caravan-actor-nadia',
    guardName: 'Nadia of the Dunes',
    legMinutes: 75,
    stops: Object.freeze([
      Object.freeze({ location: 'town:Wayrest/Wayrest', label: 'Wayrest River Quay', region: 'Wayrest', x: -18, z: 24 }),
      Object.freeze({ location: 'town:Sentinel/Sentinel', label: 'Sentinel Sun Port', region: 'Sentinel', x: -16, z: 20 }),
      Object.freeze({ location: 'town:Lainlyn/Lainlyn', label: 'Lainlyn Coastal Landing', region: 'Anticlere', x: -12, z: 16 }),
    ]),
    goods: Object.freeze(['alikr-saffron', 'sentinel-glass', 'incense', 'pearl-oil']),
  }),

  // ── Route 3: Daggerfall–Orsinium Iron Convoy ──
  Object.freeze({
    id: 'caravan-iron-convoy',
    name: 'Daggerfall–Orsinium Iron Convoy',
    corridor: 'Daggerfall–Orsinium Iron Convoy',
    regions: Object.freeze(['Daggerfall', 'Orsinium', 'Wayrest']),
    merchantId: 'caravan-actor-borug',
    merchantName: 'Borug gro-Shakul',
    guardId: 'caravan-actor-yrsa',
    guardName: 'Yrsa Stoneblade',
    legMinutes: 80,
    stops: Object.freeze([
      Object.freeze({ location: 'town:Daggerfall/Daggerfall', label: 'Daggerfall North Gate', region: 'Daggerfall', x: -10, z: -18 }),
      Object.freeze({ location: 'town:Orsinium Area/Orsinium', label: 'Orsinium Foundry Gate', region: 'Orsinium', x: 8, z: -10 }),
      Object.freeze({ location: 'town:Wayrest/Wayrest', label: 'Wayrest Northern Causeway', region: 'Wayrest', x: 10, z: -14 }),
    ]),
    goods: Object.freeze(['orichalcum-ore', 'mountain-iron', 'forge-coal', 'steel-ingots']),
  }),
]);
