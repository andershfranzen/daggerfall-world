// Quest text macros. Macro meanings follow Daggerfall Unity's MacroTypes / MacroHelper
// (MIT, see NOTICE.txt): _sym_ name, __sym_ town, ___sym_ place, ____sym_ region,
// =sym_ details, ==sym_ faction, %xx context macros. Unknown macros are left visible
// and counted so they can be listed in the quest report.

import { key } from './script.js';
import { symbolHash } from './qbn.js';

const pron = {
  male: { g: 'he', g1: 'he', g2: 'him', g2self: 'himself', g3: 'his' },
  female: { g: 'she', g1: 'she', g2: 'her', g2self: 'herself', g3: 'her' },
};

const PLACE_ALIAS_PATTERNS = Object.freeze({
  house: /^house\d*$/,
  home: /^house\d*$/,
  tavern: /^tavern$/,
  inn: /^tavern$/,
  temple: /^temple$/,
  shop: /^(?:shop|generalstore|apothecary|armory|bookstore|clothingshop|furnitureshop|jewelryshop|pawnshop|weaponstore)$/,
  store: /^(?:shop|generalstore|bookstore|clothingshop|furnitureshop|jewelryshop|pawnshop|weaponstore)$/,
  palace: /^palace$/,
  dungeon: /^dungeon\d*$/,
  guildhall: /^(?:guildhall|magery|fighters)$/,
  library: /^library$/,
  bank: /^bank$/,
});

/** Finds a resource key by script name, classic hash, single adjacent transposition, or canonical alias. */
function findKey(def, inst, name) {
  const k = key(name);
  if (def.resources.has(k)) return k;
  const h = symbolHash(name);
  for (const r of def.resources.values()) if (r.hash === h) return r.key;
  // Classic QRC files occasionally transpose two adjacent letters in a symbol name
  // (e.g. _treausre_ for _treasure_, =2ndpatron for =2ndparton_). Resolve only when unique.
  const s = String(name ?? '');
  if (s.length >= 3) {
    const hits = new Set();
    for (let i = 0; i < s.length - 1; i++) {
      if (s[i] === s[i + 1]) continue;
      const swapped = s.slice(0, i) + s[i + 1] + s[i] + s.slice(i + 2);
      const sk = key(swapped);
      if (def.resources.has(sk)) hits.add(sk);
      const sh = symbolHash(swapped);
      for (const r of def.resources.values()) if (r.hash === sh) hits.add(r.key);
    }
    if (hits.size === 1) return [...hits][0];
  }
  // Classic rumors sometimes refer to the quest giver as _qgiver_ even when the QBN hashed _questgiver_.
  if (/^(?:qgiver|questgiver|questor)$/i.test(k)) {
    const questor = [...def.resources.values()].find((r) => r.kind === 'person' && r.questor);
    if (questor) return questor.key;
  }
  // Classic text occasionally names a quest's single place by its building category (e.g. _house_ for _home_).
  const placePat = PLACE_ALIAS_PATTERNS[k];
  if (placePat) {
    const matches = [...def.resources.values()].filter((r) => r.kind === 'place' && r.types?.some((t) => placePat.test(t)));
    if (matches.length === 1) return matches[0].key;
  }
  return null;
}

function townOf(location, townName) {
  const m = /^[a-z]+:([^/]*)\/(.+)$/.exec(location || '');
  // interior:<Region>/<Town>/<bx>,<by>/<rec> names its town before the block address.
  return m ? { region: m[1], town: townName?.(location) || m[2].split('/')[0] } : { region: '', town: location || '' };
}

/**
 * Expands macros in `text` for `inst`. `ctx` carries {playerName, race, here (location),
 * now (world minutes), dateText(minutes)}. Returns {text, unknown:string[]}.
 */
export function expand(text, def, inst, ctx, _pass = 0) {
  const unknown = [];
  let lastGender = 'male';
  const resource = (name) => {
    const k = findKey(def, inst, name);
    if (!k) return null;
    const r = def.resources.get(k);
    return { r, k };
  };
  const nameOf = (r, k) => {
    if (r.kind === 'person') { lastGender = inst.people[k]?.gender ?? lastGender; return inst.people[k]?.name; }
    if (r.kind === 'foe') { lastGender = inst.foes[k]?.gender ?? lastGender; return inst.foes[k]?.kind; }
    if (r.kind === 'item') return inst.items[k]?.name;
    if (r.kind === 'place') return inst.places[k] ? placeLabel(inst.places[k], ctx.townName) : null;
    if (r.kind === 'clock') return clockDays(inst.clocks[k], ctx.now);
    return null;
  };
  const out = String(text).replace(/(%[A-Za-z][A-Za-z0-9]*)|(={1,2})([A-Za-z0-9.]+)(?:_{1,2}|={1,2})|(_{1,4})([A-Za-z0-9.]+)_{1,4}/g, (m, pct, eq, eqName, us, usName, at, template) => {
    // Some QRC sentences supply the article before a building, faction, or context macro themselves.
    const stripArticle = value => /^the\s/i.test(value) && /\bthe\s+$/i.test(template.slice(0, at))
      ? value.replace(/^the\s+/i, '') : value;
    if (pct) {
      const code = pct.slice(1).toLowerCase();
      const v = contextMacro(code, { ...ctx, lastGender, inst });
      if (v === null) { unknown.push(pct); return m; }
      return stripArticle(v);
    }
    const name = eqName ?? usName;
    const hit = resource(name);
    if (!hit) {
      // Not a symbol (e.g. a word with underscores); keep it as written.
      return m;
    }
    const { r, k } = hit;
    // QuestMacroHelper reveals only the resource's true name, never a town or title.
    if (us === '_' && ['place', 'person', 'item'].includes(r.kind)) ctx.onName?.(r.kind, k);
    if (eq === '==') {
      const fac = factionOf(r, k, inst, ctx);
      return fac ? stripArticle(fac) : m;
    }
    if (eq === '=' && r.kind === 'foe') { lastGender = inst.foes[k]?.gender ?? lastGender; return inst.foes[k]?.name ?? m; }
    if (eq === '=' && r.kind === 'person') { lastGender = inst.people[k]?.gender ?? lastGender; return ctx.titleOf?.(inst.people[k]) ?? 'resident'; }
    const depth = us?.length;
    if (eq === '=' || depth === 1) {
      const val = nameOf(r, k) ?? m;
      return r.kind === 'place' ? stripArticle(val) : val;
    }
    // Daggerfall Unity MacroTypes: places _ building, __ town, ___ town/dungeon, ____ region;
    // people _ name, __ building they are in, ___ town, ____ region.
    let pl = null;
    if (r.kind === 'place') pl = inst.places[k];
    else if (r.kind === 'person') {
      const person = inst.people[k];
      lastGender = person?.gender ?? lastGender;
      pl = person?.place ? inst.places[person.place] : null;
      if (!pl) pl = { location: person?.location ?? person?.home ?? (person?.questor ? inst.giver?.location : null) ?? ctx.here };
    } else if (r.kind === 'foe' || r.kind === 'item') {
      const thing = r.kind === 'foe' ? inst.foes[k] : inst.items[k];
      pl = thing?.place ? inst.places[thing.place] : { location: thing?.location ?? ctx.here };
    }
    const t = townOf(pl?.location ?? ctx.here, ctx.townName);
    if (depth === 2) {
      if (r.kind !== 'person') return t.town;
      if (pl?.buildingName || pl?.building || pl?.label) return stripArticle(placeLabel(pl, ctx.townName));
      // A person standing in a building (a merchant questor): that building's name.
      if (inst.giver?.buildingName && inst.giver.location === pl?.location) return stripArticle(inst.giver.buildingName);
      const inside = /^interior:/.test(pl?.location ?? '') ? ctx.buildingName?.(pl.location) : null;
      return inside ? stripArticle(inside) : t.town;
    }
    if (depth === 3) return t.town;
    return t.region;
  });
  if (_pass > 0) return { text: out, unknown };
  // Classic text sometimes drops a symbol's closing or opening delimiter
  // ("I am _qgiver.", "___npc1.", "=2ndpatron days", "in only 1stparton_ days"):
  // restore it when the name resolves, then expand once in a bounded follow-up pass.
  let repaired = out.replace(/(^|[^A-Za-z0-9_=])(={1,2}|_{1,4})([A-Za-z0-9](?:[A-Za-z0-9.]*[A-Za-z0-9])?)(?=[.,!?;:'"\s]|$)/g, (m, pre, delim, name) =>
    resource(name) ? `${pre}${delim}${name}_` : m);
  repaired = repaired.replace(/(^|[^A-Za-z0-9_=])([A-Za-z0-9](?:[A-Za-z0-9.]*[A-Za-z0-9])?)_(?=[.,!?;:'"\s]|$)/g, (m, pre, name) =>
    resource(name) ? `${pre}_${name}_` : m);
  if (repaired === out) return { text: out, unknown };
  const second = expand(repaired, def, inst, ctx, _pass + 1);
  return { text: second.text, unknown: [...new Set([...unknown, ...second.unknown])] };
}

/** Building name for a place ("the tavern", "a house"); the town is a separate macro. */
export function placeLabel(pl, townName) {
  if (pl.buildingName) return pl.buildingName;
  if (pl.label) return `the ${pl.label.toLowerCase()}`;
  const b = pl.building ? pl.building.replace(/\d+$/, '').toLowerCase() : '';
  const kinds = {
    generalstore: 'the general store', tavern: 'the tavern', temple: 'the temple', palace: 'the palace',
    library: 'the library', bank: 'the bank', armory: 'the armory', apothecary: 'the alchemist',
    bookstore: 'the bookstore', clothingshop: 'the clothier', jewelryshop: 'the jeweler',
    pawnshop: 'the pawnshop', weaponstore: 'the weaponsmith', furnitureshop: 'the furniture store',
    guildhall: 'the guildhall', magery: 'the Mages Guild', fighters: 'the Fighters Guild',
    house: 'a house', shop: 'a shop', random: 'a building', public: 'a local building',
    town: 'a building in town', dungeon: 'the dungeon',
  };
  const spaced = pl.building ? pl.building.replace(/\d+$/, '').replace(/([a-z])([A-Z])/g, '$1 $2') : '';
  return b ? kinds[b] ?? spaced : townOf(pl.location, townName).town;
}

function clockDays(c, now) {
  if (!c) return 'a few';
  // Clock.GetDaysString rounds every fraction of a day upwards.
  const left = c.done ? 0 : c.running && c.endAt !== null ? c.endAt - now : c.remaining ?? c.total;
  return String(Math.max(0, Math.ceil(left / 1440)));
}

function factionOf(r, k, inst, ctx) {
  if (r.kind === 'person') {
    const person = inst.people[k];
    if (person?.questor && inst.giver?.factionName) return inst.giver.factionName;
    const fid = person?.questor ? inst.giver?.faction : (person?.faction ?? inst.giver?.faction);
    if (fid != null) {
      const name = ctx?.factionNameOf?.(fid);
      if (name) return name;
    }
    return inst.giver?.factionName ?? 'the local order';
  }
  if (inst.giver?.factionName) return inst.giver.factionName;
  if (inst.factionId != null) {
    const name = ctx?.factionNameOf?.(inst.factionId);
    if (name) return name;
  }
  return 'the local order';
}

const REGION_VAMPIRE_CLAN = Object.freeze({
  Daggerfall: 'the Lyrezi',
  Wayrest: 'the Anthotis',
  Sentinel: 'the Montalion',
  Betony: 'the Lyrezi',
  Anticlere: 'the Lyrezi',
  Alikr: 'the Montalion',
  'Alik\'r Desert': 'the Montalion',
  Dragontail: 'the Selenu',
  Wrothgarian: 'the Haarvenu',
  'Wrothgarian Mountains': 'the Haarvenu',
  Menevia: 'the Vraseth',
  Gavaudon: 'the Thrafey',
  Orsinium: 'the Haarvenu',
});

const REGION_KNIGHTLY_ORDER = Object.freeze({
  Daggerfall: 'Order of the Dragon',
  Wayrest: 'Order of the Rose',
  Sentinel: 'Order of the Candle',
  Anticlere: 'Order of the Flame',
  Betony: 'Order of the Dragon',
  Menevia: 'Order of the Raven',
  Bhoriane: 'Order of the Hawk',
  Gavaudon: 'Order of the Scarab',
  'Alik\'r Desert': 'Order of the Scarab',
});

const REGION_RULER = Object.freeze({
  Daggerfall: { title: 'King', name: 'Gothryd' },
  Wayrest: { title: 'King', name: 'Eadwyre' },
  Sentinel: { title: 'Queen', name: 'Akorithi' },
  Orsinium: { title: 'Lord', name: 'Gortwog' },
});

function contextMacro(code, ctx) {
  const g = pron[ctx.lastGender] ?? pron.male;
  if (g[code]) return g[code];
  const first = String(ctx.playerName || '').split(/\s+/)[0];
  const here = townOf(ctx.here, ctx.townName);
  const ruler = REGION_RULER[here.region] ?? { title: 'Lord', name: 'the local lord' };
  switch (code) {
    case 'pcn': return ctx.playerName || 'traveler';
    case 'pcf': return first || 'traveler';
    case 'pct': case 'cl': return ctx.playerTitle || ctx.className || 'adventurer';
    case 'ra': return ctx.race || 'traveler';
    case 'cn': case 'cn2': case 'ct': case 'lp': return here.town || 'this town';
    case 'crn': case 'reg': case 'rg': case 'nr': return here.region || 'the Iliac Bay';
    case 'qdt': case 'qdat': return ctx.dateText?.(ctx.inst?.startedAt) ?? '';
    case 'dat': case 'dt': return ctx.dateText?.(ctx.now) ?? ctx.dateText?.(ctx.inst?.startedAt) ?? '';
    case 'di': return ctx.direction || 'nearby';
    case 'it': return Object.values(ctx.inst?.items ?? {}).find((i) => !i?.gold && i?.name)?.name || 'the item';
    case 'oth': return 'by the gods';
    case 'god': return ctx.deity || 'the Divines';
    case 'vam': case 'vcn': return REGION_VAMPIRE_CLAN[here.region] || 'the bloodline';
    case 'kno': return REGION_KNIGHTLY_ORDER[here.region] || 'the knightly order';
    case 'jok': return 'Why did the Breton bring a ladder to the tavern? He heard the drinks were on the house.';
    case 't': case 'rt': return ctx.title || ruler.title;
    case 'rn': return ctx.rulerName || ruler.name;
    case 'n': return ctx.inst?.giver?.name || ctx.playerName || 'a friend';
    case 'qbn': return ctx.playerName || 'traveler';
    case 'nrn': case 'nam': case 'mn': return ctx.makeName?.('male') || 'Alaric';
    case 'fn': return ctx.makeName?.('female') || 'Mirabelle';
    default: return null;
  }
}
