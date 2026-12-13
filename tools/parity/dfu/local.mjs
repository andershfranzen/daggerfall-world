// Only the project side of the comparison imports our game logic.
import { openAsBlob, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SKILLS, SKILL_INDEX, SKILL_ADVANCEMENT, SKILL_ATTRIBUTE, spellPoints, usesForAdvancement,
  hitPointsModifier, attributeModifier, levelFor, CLASSES, ATTRIBUTES } from '../../../client/gameplay/character/rules.js';
import { dateFromMinutes, recoveryPerHour, WEATHER_TABLE } from '../../../client/gameplay/atmosphere/calendar.js';
import { calculateCost, applyRegional, tradePrice } from '../../../client/gameplay/economy/rules.js';
import { maxEncumbrance } from '../../../client/gameplay/inventory/weight.js';
import { repairMinutes } from '../../../client/gameplay/townServices/rules.js';
import { quoteJourney } from '../../../client/gameplay/travel/journey.js';
import { readLocation } from '../../../client/world/maps.js';
import { readDungeon } from '../../../client/world/interiors/dungeonMaps.js';
import { BsaArchive } from '../../../client/world/bsa.js';
import { PakMap, readCatalog, LOCATION_TYPES } from '../../../client/gameplay/travel/catalog.js';
import { damageModifier, handToHandMin, handToHandMax } from '../../../server/rpg/combat/formulas.js';
import { magicResist, classicCastingCost } from '../../../server/rpg/magic/formulas.js';
import { exteriorLockpickChance, pickpocketChance, shopliftCaughtChance } from '../../../server/rpg/law/rules.js';
import { loadCatalogue, STARTING_SPELLS } from '../../../server/rpg/magic/catalogue.js';
import { loadMagicDef } from '../../../server/rpg/alchemy/magicdef.js';
import { parseSpellsStd } from '../../../server/rpg/magic/spells-std.js';
import { checkCareers } from '../careers.mjs';

const skillName = name => name === 'Hand-to-Hand' ? 'HandToHand' : name.replace(/[- ]/g, '');
const checks = {
  attributes: n => [maxEncumbrance({}, n), magicResist(n), hitPointsModifier(n), attributeModifier(n),
    damageModifier(n), handToHandMin(n), handToHandMax(n)],
  magicka: (n, mult) => [spellPoints(n, mult / 100)],
  skills: i => [skillName(SKILLS[i]), SKILL_ATTRIBUTE[SKILLS[i]], SKILL_ADVANCEMENT[SKILLS[i]]],
  advancement: (n, index, mult, level) => [usesForAdvancement(n, SKILLS[index], mult / 100, level)],
  level: delta => [levelFor(100, 100 + delta)],
  recovery(n, endurance, medical, rapid, noMagicka) {
    const r = recoveryPerHour({ maxHealth: n, maxMagicka: n, maxFatigue: n, skills: { Medical: medical } },
      { endurance, rapid: !!rapid, noMagicka: !!noMagicka });
    return [r.health, r.fatigue, r.magicka];
  },
  calendar(minutes) {
    const d = dateFromMinutes(minutes);
    return [d.year, d.month, d.day, d.hour, d.minute, d.weekday, d.dayOfYear, d.season, +d.isNight];
  },
  prices: (amount, q, adj) => [applyRegional(amount, adj), calculateCost(amount, q, adj)],
  trade: (cost, quality, mercantile, personality) =>
    [false, true].map(sell => tradePrice(cost, quality, sell, { mercantile, personality })),
  repairs: (maxCondition, condition) => [repairMinutes({ condition, maxCondition })],
  law: (skill, level, target) => [exteriorLockpickChance(target, skill), pickpocketChance(skill),
    pickpocketChance(skill, level - target), shopliftCaughtChance(skill, level, target)],
};

async function installed(dir) {
  const archives = [];
  for (const name of ['MAPS.BSA', 'BLOCKS.BSA', 'ARCH3D.BSA']) {
    const file = await openAsBlob(join(dir, name));
    const bsa = await BsaArchive.open(file, name);
    for (const [i, e] of bsa.entries.entries()) {
      archives.push([name, i, bsa.directoryType, e.name ?? e.id, e.position, e.size].join(','));
    }
  }
  const catalog = await readCatalog(await openAsBlob(join(dir, 'MAPS.BSA')));
  const locations = catalog.locations.map(r => [r.regionIndex, r.index, r.mapId,
    LOCATION_TYPES.findIndex(type => type.id === r.type), r.dungeonType, +r.discovered,
    r.longitude, r.latitude, r.x, r.y, Buffer.from(r.sourceName).toString('base64')].join(','));

  // Keep the production decoders, but cache raw regional records to avoid
  // fetching a whole region from disk for every location within it.
  const maps = await BsaArchive.open(await openAsBlob(join(dir, 'MAPS.BSA')), 'MAPS.BSA');
  const regionalRecords = new Map();
  const cached = {
    indexOfName: name => maps.indexOfName(name),
    read(index) {
      if (!regionalRecords.has(index)) regionalRecords.set(index, maps.read(index));
      return regionalRecords.get(index);
    },
  };
  const exteriors = [], dungeons = [];
  for (const { regionIndex: r, index: i } of catalog.locations) {
    const loc = await readLocation(cached, r, i);
    exteriors.push([r, i, loc.width, loc.height, loc.portTown, ...loc.blockNames].join(','));
    const dungeon = await readDungeon(cached, r, i);
    if (dungeon) dungeons.push([r, i, dungeon.locationId, dungeon.dungeonLocationId,
      ...dungeon.blocks.flatMap(b => [b.x, b.z, +b.isStartingBlock, b.blockName])].join(','));
  }
  const { careers } = checkCareers(dir);
  const classes = CLASSES.map(({ name }) => {
    const c = careers[name];
    return [c.hitPointsPerLevel, c.spellPointMultiplier, c.advancementMultiplier, +c.noRegenMagicka,
      ...ATTRIBUTES.map(key => c.attributes[key]), ...[...c.primarySkills, ...c.majorSkills, ...c.minorSkills].map(skillName)].join(',');
  });
  const items = loadMagicDef(dir);
  if (items.error) throw new Error(items.error);
  const raw = readFileSync(join(dir, 'SPELLS.STD'));
  if (!raw.length || raw.length % 89) throw new Error('Invalid SPELLS.STD length');
  const records = parseSpellsStd(raw);
  const catalogue = loadCatalogue({ spellsStd: raw });
  if (catalogue.error || catalogue.source !== 'SPELLS.STD' || catalogue.spells.size !== records.length) {
    throw new Error('The server did not publish every installed spell');
  }
  const spells = records.map(s => [s.index, s.element, s.rangeType, s.cost, s.icon, +s.name.startsWith('!'),
    ...s.effects.flatMap(e => [e.type, e.subType, e.durationBase, e.durationMod, e.durationPerLevel, e.chanceBase,
      e.chanceMod, e.chancePerLevel, e.magnitudeBaseLow, e.magnitudeBaseHigh, e.magnitudeLevelBase, e.magnitudeLevelHigh,
      e.magnitudePerLevel])].join(','));
  // Records with a zero per-level divisor are also priced with each divisor raised to one.
  // The reference applies the same rule through its pinned settings conversion.
  const zero = e => e.type !== -1 && (e.durationPerLevel < 1 || e.chancePerLevel < 1 || e.magnitudePerLevel < 1);
  const raised = r => ({ ...r, effects: r.effects.map(e => e.type === -1 ? e : { ...e,
    durationPerLevel: Math.max(e.durationPerLevel, 1), chancePerLevel: Math.max(e.chancePerLevel, 1),
    magnitudePerLevel: Math.max(e.magnitudePerLevel, 1) }) });
  const casting = [], normalized = [];
  const modes = ['item', 0, 25, 50, 75, 100, 110, -1];
  const skillOf = skill => skill === 'item' ? null : name => skill === -1 ? SKILL_INDEX[name] * 3 : skill;
  for (const s of catalogue.spells.values()) {
    for (const skill of modes) casting.push([s.index, skill, classicCastingCost(s.classic, skillOf(skill))].join(','));
    if (!s.classic.effects.some(zero)) continue;
    for (const skill of modes) normalized.push([s.index, skill, classicCastingCost(raised(s.classic), skillOf(skill))].join(','));
  }
  function mapRows(file) {
    const map = new PakMap(readFileSync(join(dir, file)), file);
    const row = Buffer.alloc(1000);
    return Array.from({ length: 500 }, (_, y) => {
      for (let x = 0; x < row.length; x++) row[x] = map.atMapPixel(x, y);
      return row.toString('base64');
    });
  }
  return {
    archives, locations, exteriors, dungeons, careers: classes, spells, casting, normalized,
    items: items.records.map(m => [m.type, m.group, m.groupIndex, m.uses, m.value, m.material,
      ...m.enchantments.flatMap(e => [e.type, e.param])].join(',')),
    climate: mapRows('CLIMATE.PAK'), politics: mapRows('POLITIC.PAK'),
  };
}

export async function localRows(inputs, dir) {
  const rows = {};
  const climate = dir && new PakMap(readFileSync(join(dir, 'CLIMATE.PAK')), 'CLIMATE.PAK');
  const travel = (x, y, endX, endY, cautious, inn, ship, transport, owns, free) => {
    const q = quoteJourney({ x, y }, { x: endX, y: endY }, {
      speed: cautious ? 'cautious' : 'reckless', lodging: inn ? 'inn' : 'camp', ship: !!ship,
    }, {
      transport: ['foot', 'horse', 'cart'][transport], ownsShip: !!owns, freeInnRooms: !!free,
      climateAt: (i, j) => climate.atMapPixel(i, j),
    });
    return [q.minutes, q.oceanPixels, q.cost.inn, q.cost.total];
  };
  const handlers = { ...checks, travel };
  for (const [name, cases] of Object.entries(inputs)) rows[name] = cases.map(a => handlers[name](...a).join(','));
  rows.weather = Object.entries(WEATHER_TABLE).flatMap(([group, seasons]) =>
    Object.entries(seasons).map(([k, v]) => [group, k, ...v].join(','))).sort();
  rows.starting = Object.entries(STARTING_SPELLS).map(([name, ids]) => [name, ...ids].join(',')).sort();
  return dir ? Object.assign(rows, await installed(dir)) : rows;
}
