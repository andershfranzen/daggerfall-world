// Parity probes: reproducible observations of this project's existing rules, for differential
// comparison against observations gathered elsewhere. Every probe calls a real exported code path
// with fixed inputs and records only what that code returned. Nothing here asserts what the
// original game would do; `actual` is this codebase's behaviour, nothing more.
//
// No DOM, no network, no local game data (ARENA2 etc.) and no randomness: every roll is driven by a
// constant random source, named in the scenario text so the run can be repeated by hand.
//
// Usage: node tools/parity/probes.mjs   (prints the observations as JSON)

import { LOCO, newBody, normalizeMods, speedOf, maxBreath, stepBody } from '../../client/lib/locomotion.js';
import {
  CLASS_BY_NAME, derivedMaxima, hitPointsPerLevelUp, levelFor, usesForAdvancement, effectiveUses,
} from '../../client/gameplay/character/rules.js';
import {
  dateFromMinutes, formatDate, formatTime, worldMinutesAt, recoveryPerHour, CLASSIC_GAME_START_TIME,
} from '../../client/gameplay/atmosphere/calendar.js';
import { buyPrice, sellPrice, calculateCost } from '../../client/gameplay/economy/rules.js';
import { regionalHolidayPrice } from '../../server/rpg/economy/dynamic.js';
import { classicCastingCost, savingThrow, magicResist } from '../../server/rpg/magic/formulas.js';
import {
  weaponOf, playerAttack, swingSeconds, armorToHit, damageModifier, handToHandMin, handToHandMax, SWINGS,
} from '../../server/rpg/combat/formulas.js';
import { normalizeRpg, splitStack, mergeStacks, canMergeStacks, makeItem, MAX_STACK, MAX_ITEMS } from '../../server/rpg/inventory.js';
import { quoteJourney } from '../../client/gameplay/travel/journey.js';
import { CLIMATE } from '../../client/gameplay/travel/catalog.js';

export const DOMAINS = Object.freeze(['movement', 'character', 'time', 'economy', 'magic', 'combat', 'persistence', 'travel']);

/** A random source that always returns `v` (0 = lowest roll, just under 1 = highest roll). */
const fixed = (v) => () => v;
const LOW = fixed(0);
const HIGH = fixed(0.999999);
const round3 = (v) => Math.round(v * 1000) / 1000;

// ------------------------------------------------------------------------------------------- movement

function movementSpeeds() {
  const body = (over) => ({ ...newBody(0, 0, 0), ...over });
  const m0 = normalizeMods({ running: 0, swimming: 0 });
  const m100 = normalizeMods({ running: 100, swimming: 100 });
  const heavy = normalizeMods({ encumbrance: 0 }); // below the 0.1 floor
  return {
    id: 'movement.ground-speed.skills-0-vs-100',
    domain: 'movement',
    setup: 'client/lib/locomotion.js normalizeMods with Running/Swimming 0 and 100 (all other modifiers default), plus encumbrance 0 (below the 0.1 floor). Fresh body from newBody(0,0,0).',
    action: 'speedOf(body, mods) for walking, running, crouching, slow-walking and swimming bodies.',
    actual: {
      walkSpeed: round3(LOCO.walk),
      walkMps: round3(speedOf(body({}), m0)),
      runRunning0Mps: round3(speedOf(body({ running: true }), m0)),
      runRunning100Mps: round3(speedOf(body({ running: true }), m100)),
      crouchMps: round3(speedOf(body({ crouch: true }), m0)),
      slowWalkMps: round3(speedOf(body({ slow: true }), m0)),
      swimSwimming0Mps: round3(speedOf(body({ mode: 'swim' }), m0)),
      swimSwimming100Mps: round3(speedOf(body({ mode: 'swim' }), m100)),
      encumbrance0ClampedTo: heavy.encumbrance,
      walkAtEncumbrance0Mps: round3(speedOf(body({}), heavy)),
    },
  };
}

function movementBreath() {
  return {
    id: 'movement.breath.endurance-boundaries',
    domain: 'movement',
    setup: 'client/lib/locomotion.js normalizeMods with Endurance 0, 50, 99, 100 and breathScale 1, 2 and 3 (3 is above the cap).',
    action: 'maxBreath(normalizeMods({endurance, breathScale})) in seconds of breath before drowning starts.',
    actual: {
      endurance0: maxBreath(normalizeMods({ endurance: 0 })),
      endurance50: maxBreath(normalizeMods({ endurance: 50 })),
      endurance99: maxBreath(normalizeMods({ endurance: 99 })),
      endurance100: maxBreath(normalizeMods({ endurance: 100 })),
      endurance100Scale2: maxBreath(normalizeMods({ endurance: 100, breathScale: 2 })),
      endurance100Scale3: maxBreath(normalizeMods({ endurance: 100, breathScale: 3 })),
    },
  };
}

function movementJump() {
  const jump = (jumping) => {
    const mods = normalizeMods({ jumping });
    const body = newBody(0, 0, 0);
    stepBody(null, body, { yaw: 0, jumpSeq: 0 }, 0.04, mods); // adopt the counter
    const kinds = [];
    let peak = 0;
    let ticks = 0;
    let land = null;
    for (let i = 0; i < 200; i++) {
      const evs = stepBody(null, body, { yaw: 0, jumpSeq: 1 }, 0.04, mods);
      ticks++;
      peak = Math.max(peak, body.y);
      for (const e of evs) if (e.kind !== 'exert') kinds.push(e.kind);
      land = evs.find((e) => e.kind === 'land') ?? land;
      if (land) break;
    }
    return { peak: round3(peak), ticks, damage: land?.damage ?? -1, mode: body.mode, events: kinds.join(',') };
  };
  const a = jump(0);
  const b = jump(100);
  return {
    id: 'movement.standing-jump.jumping-0-vs-100',
    domain: 'movement',
    setup: 'Open plane (world = null), body newBody(0,0,0), mods normalizeMods({jumping}) with Jumping 0 and 100, no spells.',
    action: 'stepBody with jumpSeq 0 once (adopt), then jumpSeq 1 at dt 0.04 s per tick until a land event.',
    actual: {
      jumping0PeakM: a.peak, jumping0AirTicks: a.ticks, jumping0LandDamage: a.damage, jumping0Events: a.events, jumping0FinalMode: a.mode,
      jumping100PeakM: b.peak, jumping100AirTicks: b.ticks, jumping100LandDamage: b.damage,
    },
  };
}

// ------------------------------------------------------------------------------------------ character

function characterDerived(careers) {
  const knight = careers.Knight;
  const mage = careers.Mage;
  const attrs = { Strength: 60, Intelligence: 70, Willpower: 50, Agility: 50, Endurance: 55, Personality: 50, Speed: 50, Luck: 50 };
  const k = derivedMaxima(attrs, knight);
  const m = derivedMaxima(attrs, mage);
  return {
    id: 'character.derived-maxima.knight-vs-mage',
    domain: 'character',
    setup: careers !== CLASS_BY_NAME
      ? 'Standard Knight and Mage from CLASS*.CFG. Strength 60, Intelligence 70, Endurance 55, all other attributes 50. No active effects.'
      : 'client/gameplay/character/rules.js CLASS_BY_NAME Knight and Mage; attributes Strength 60, Intelligence 70, Endurance 55, all others 50.',
    action: 'derivedMaxima(attrs, career) and the career hitPointsPerLevel / spellPointMultiplier fields.',
    actual: {
      knightHitPointsPerLevel: knight.hitPointsPerLevel,
      knightSpellPointMultiplier: knight.spellPointMultiplier,
      knightMaxFatigue: k.maxFatigue,
      knightMaxMagicka: k.maxMagicka,
      mageHitPointsPerLevel: mage.hitPointsPerLevel,
      mageSpellPointMultiplier: mage.spellPointMultiplier,
      mageMaxFatigue: m.maxFatigue,
      mageMaxMagicka: m.maxMagicka,
    },
  };
}

function characterLevelling(careers) {
  const warrior = careers.Warrior;
  return {
    id: 'character.level-and-hp-gain.boundaries',
    domain: 'character',
    setup: careers !== CLASS_BY_NAME
      ? 'Standard Warrior from CLASS*.CFG. Fixed random source 0 (lowest roll) and 0.999999 (highest roll).'
      : 'client/gameplay/character/rules.js; Warrior career; fixed random source 0 (lowest roll) and 0.999999 (highest roll).',
    action: 'levelFor(startSum, startSum + delta) for delta 0, 1, 2, 17, 32; hitPointsPerLevelUp(Warrior, endurance, rng) for endurance 10/50/100 at low and high roll; usesForAdvancement and effectiveUses.',
    actual: {
      levelDelta0: levelFor(100, 100),
      levelDelta1: levelFor(100, 101),
      levelDelta2: levelFor(100, 102),
      levelDelta17: levelFor(100, 117),
      levelDelta32: levelFor(100, 132),
      warriorHitPointsPerLevel: warrior.hitPointsPerLevel,
      hpGainEnd10Low: hitPointsPerLevelUp(warrior, 10, LOW),
      hpGainEnd50Low: hitPointsPerLevelUp(warrior, 50, LOW),
      hpGainEnd50High: hitPointsPerLevelUp(warrior, 50, HIGH),
      hpGainEnd100High: hitPointsPerLevelUp(warrior, 100, HIGH),
      usesLongBlade20Mult1Level1: usesForAdvancement(20, 'Long Blade', 1, 1),
      usesLongBlade50Mult1Level10: usesForAdvancement(50, 'Long Blade', 1, 10),
      effectiveUses100VeryHigh: effectiveUses(100, 'Very High'),
      effectiveUses100Average: effectiveUses(100, 'Average'),
      effectiveUses100VeryLow: effectiveUses(100, 'Very Low'),
    },
  };
}

// ----------------------------------------------------------------------------------------------- time

function timeCalendar() {
  const at = (m) => dateFromMinutes(m);
  const start = at(CLASSIC_GAME_START_TIME);
  const endDay = at(1439);
  const nextDay = at(1440);
  const endYear = at(360 * 1440 - 1);
  const newYear = at(360 * 1440);
  return {
    id: 'time.calendar.rollover-boundaries',
    domain: 'time',
    setup: 'client/gameplay/atmosphere/calendar.js dateFromMinutes on classic minutes 0, 1439, 1440, 518399 (last minute of the first year), 518400 and CLASSIC_GAME_START_TIME.',
    action: 'dateFromMinutes(m) then formatDate/formatTime.',
    actual: {
      minute0: `${formatDate(at(0))} ${formatTime(at(0))}`,
      minute0Weekday: at(0).weekday,
      minute1439: `${formatDate(endDay)} ${formatTime(endDay)}`,
      minute1440: `${formatDate(nextDay)} ${formatTime(nextDay)}`,
      minute518399: `${formatDate(endYear)} ${formatTime(endYear)}`,
      minute518400: `${formatDate(newYear)} ${formatTime(newYear)}`,
      gameStartMinutes: CLASSIC_GAME_START_TIME,
      gameStart: `${formatDate(start)} ${formatTime(start)}`,
      gameStartSeason: String(start.season),
      gameStartIsNight: start.isNight,
    },
  };
}

function timeClockAndRest() {
  const epochMs = Date.UTC(2026, 0, 1);
  const ch = { maxHealth: 60, maxFatigue: 110, maxMagicka: 80, attributes: { Endurance: 55 }, skills: { Medical: 20 } };
  const r = recoveryPerHour(ch);
  const rapid = recoveryPerHour(ch, { rapid: true });
  const weak = recoveryPerHour({ maxHealth: 5, maxFatigue: 3, maxMagicka: 0, attributes: { Endurance: 0 } });
  return {
    id: 'time.world-clock-and-rest-recovery',
    domain: 'time',
    setup: 'worldMinutesAt with epochMs = 2026-01-01T00:00Z, default timeScale and start minutes. recoveryPerHour for maxHealth 60, maxFatigue 110, maxMagicka 80, Endurance 55, Medical 20; and a weak body maxHealth 5, maxFatigue 3, maxMagicka 0, Endurance 0.',
    action: 'worldMinutesAt at epoch, epoch+59 s, epoch+60 s, epoch+1 h and epoch-1 h; recoveryPerHour normal, rapid and weak.',
    actual: {
      clockAtEpoch: worldMinutesAt(epochMs, { epochMs }),
      clockAt59s: worldMinutesAt(epochMs + 59_000, { epochMs }),
      clockAt60s: worldMinutesAt(epochMs + 60_000, { epochMs }),
      clockAt1h: worldMinutesAt(epochMs + 3_600_000, { epochMs }),
      clockBeforeEpoch: worldMinutesAt(epochMs - 3_600_000, { epochMs }),
      restHealthPerHour: r.health,
      restFatiguePerHour: r.fatigue,
      restMagickaPerHour: r.magicka,
      rapidHealthPerHour: rapid.health,
      weakHealthPerHour: weak.health,
      weakFatiguePerHour: weak.fatigue,
      weakMagickaPerHour: weak.magicka,
    },
  };
}

// -------------------------------------------------------------------------------------------- economy

function economyTrade() {
  const ctx = (quality, mercantile, personality) => ({ quality, adjust: 1000, mercantile, personality });
  return {
    id: 'economy.trade-price.quality-and-skill-extremes',
    domain: 'economy',
    setup: 'client/gameplay/economy/rules.js; item base value 100, quantity 1, neutral regional adjust 1000, no holiday. Shop quality 1, 10, 20; Mercantile and Personality 0/50/100.',
    action: 'calculateCost(100, quality), buyPrice(100, 1, ctx) and sellPrice(100, 1, ctx).',
    actual: {
      costQ1: calculateCost(100, 1),
      costQ10: calculateCost(100, 10),
      costQ20: calculateCost(100, 20),
      buyQ10Merc0Pers50: buyPrice(100, 1, ctx(10, 0, 50)),
      buyQ10Merc100Pers100: buyPrice(100, 1, ctx(10, 100, 100)),
      buyQ20Merc0Pers0: buyPrice(100, 1, ctx(20, 0, 0)),
      buyQ1Merc100Pers100: buyPrice(100, 1, ctx(1, 100, 100)),
      sellQ10Merc0Pers50: sellPrice(100, 1, ctx(10, 0, 50)),
      sellQ10Merc100Pers100: sellPrice(100, 1, ctx(10, 100, 100)),
      buyValue1Q10: buyPrice(1, 1, ctx(10, 50, 50)),
      buyValue100Qty5Q10: buyPrice(100, 5, ctx(10, 50, 50)),
    },
  };
}

function economyHoliday() {
  return {
    id: 'economy.regional-holiday-discount',
    domain: 'economy',
    setup: 'server/rpg/economy/dynamic.js regionalHolidayPrice with base line costs 0, 1, 3 and 200.',
    action: 'regionalHolidayPrice(base, holidayKey, {itemGroup, guildFaction}) for saturalia, festival-of-blades (Weapons vs Books), an unknown key and a guild shop.',
    actual: {
      saturalia200: regionalHolidayPrice(200, 'saturalia').price,
      saturalia3: regionalHolidayPrice(3, 'saturalia').price,
      saturalia1: regionalHolidayPrice(1, 'saturalia').price,
      saturalia0: regionalHolidayPrice(0, 'saturalia').price,
      bladesWeapons200: regionalHolidayPrice(200, 'festival-of-blades', { itemGroup: 'Weapons' }).price,
      bladesBooks200: regionalHolidayPrice(200, 'festival-of-blades', { itemGroup: 'Books' }).price,
      unknownHoliday200: regionalHolidayPrice(200, 'no-such-day').price,
      saturaliaGuildShop200: regionalHolidayPrice(200, 'saturalia', { guildFaction: 40 }).price,
      saturaliaRule: String(regionalHolidayPrice(200, 'saturalia').rule),
    },
  };
}

// ---------------------------------------------------------------------------------------------- magic

/** A raw SPELLS.STD-shaped record (one effect), so no game data is needed. */
const spellRecord = (type, subType, rangeType, over = {}) => ({
  rangeType,
  effects: [{
    type, subType,
    durationBase: 0, durationMod: 0, durationPerLevel: 1,
    chanceBase: 0, chanceMod: 0, chancePerLevel: 1,
    magnitudeBaseLow: 0, magnitudeBaseHigh: 0, magnitudeLevelBase: 0, magnitudeLevelHigh: 0, magnitudePerLevel: 1,
    ...over,
  }],
});

function magicCastingCost() {
  // Effect type 1 subType 0: a Damage-style magnitude effect (settings type 2) in the classic tables.
  const dmg = (range) => spellRecord(1, 0, range, { magnitudeBaseLow: 10, magnitudeBaseHigh: 20, magnitudeLevelBase: 2, magnitudeLevelHigh: 4, magnitudePerLevel: 1 });
  const skill = (v) => () => v;
  return {
    id: 'magic.classic-casting-cost.skill-and-range',
    domain: 'magic',
    setup: 'server/rpg/magic/formulas.js classicCastingCost on a synthetic one-effect record: type 1 subType 0, magnitude base 10-20, per-level 2-4 every 1 level, zero duration/chance. Also an empty record.',
    action: 'classicCastingCost(record, () => skill) for skill 0, 50, 100 and 110 at rangeType 0 (caster), and skill 50 at rangeType 2 and 4; classicCastingCost({effects: []}).',
    actual: {
      skill0Caster: classicCastingCost(dmg(0), skill(0)),
      skill50Caster: classicCastingCost(dmg(0), skill(50)),
      skill100Caster: classicCastingCost(dmg(0), skill(100)),
      skill110Caster: classicCastingCost(dmg(0), skill(110)),
      itemMakerDefaultCaster: classicCastingCost(dmg(0)),
      skill50Range2: classicCastingCost(dmg(2), skill(50)),
      skill50Range4: classicCastingCost(dmg(4), skill(50)),
      emptyRecord: classicCastingCost({ effects: [] }),
    },
  };
}

function magicSavingThrow() {
  const target = (willpower, tolerance) => ({ willpower, tolerance: () => tolerance });
  const save = (willpower, tolerance, rng) => savingThrow({ element: 'fire', target: target(willpower, tolerance), rng });
  return {
    id: 'magic.saving-throw.fixed-rolls',
    domain: 'magic',
    setup: 'server/rpg/magic/formulas.js savingThrow for a fire effect; target Willpower 0, 50 or 100; tolerance none, resistant, critical or immune-by-tolerance-sum; fixed random 0 (roll 1) or 0.999999 (roll 100).',
    action: 'savingThrow({element: "fire", target, rng}) returns percent of the effect the target suffers; also magicResist(willpower).',
    actual: {
      magicResistWill0: magicResist(0),
      magicResistWill55: magicResist(55),
      magicResistWill100: magicResist(100),
      will50NoTolRoll1: save(50, undefined, LOW),
      will50NoTolRoll100: save(50, undefined, HIGH),
      will100NoTolRoll1: save(100, undefined, LOW),
      will0CriticalRoll1: save(0, 'critical', LOW),
      will50ResistantRoll1: save(50, 'resistant', LOW),
      immuneFlag: savingThrow({ element: 'fire', target: { willpower: 50, immune: () => true }, rng: HIGH }),
    },
  };
}

// --------------------------------------------------------------------------------------------- combat

function combatAttack() {
  const view = { agility: 50, luck: 50, criticalStrike: 0, dodging: 0, strength: 50, armor: armorToHit({}) };
  const monsterView = { agility: 50, luck: 50, criticalStrike: 0, dodging: 0, armor: armorToHit({}), monster: true };
  const skills = { 'Long Blade': 50, 'Hand-to-Hand': 50, Backstabbing: 0 };
  const player = { skill: (s) => skills[s] ?? 0, view };
  const sword = weaponOf({ name: 'Iron Longsword', skill: 'Long Blade', damage: { min: 2, max: 16 }, material: 'iron', base: 'longsword' });
  const daedric = weaponOf({ name: 'Daedric Longsword', skill: 'Long Blade', damage: { min: 2, max: 16 }, material: 'daedric', base: 'longsword' });
  const atk = (weapon, monster, random, swing = SWINGS.left) => playerAttack({ player, weapon, swing, monster, monsterView, facingAway: false, random });
  const rat = { id: 0, minMetal: 0 };
  const ghost = { id: 13, minMetal: 2 }; // illustrative: a monster needing silver-or-better (material index 2)
  const lowIron = atk(sword, rat, LOW);
  const highIron = atk(sword, rat, HIGH);
  const highDaedric = atk(daedric, rat, HIGH);
  const ineffective = atk(sword, ghost, LOW);
  const fists = atk(null, rat, LOW);
  return {
    id: 'combat.player-attack.fixed-rolls',
    domain: 'combat',
    setup: 'server/rpg/combat/formulas.js; player Long Blade 50, Hand-to-Hand 50, Strength/Agility/Luck 50, no armour; target monster view with no armour; weaponOf() iron and daedric longsword damage 2-16; monster minMetal 0 (rat) or 2 (synthetic). Swing "left" (no modifiers).',
    action: 'playerAttack with fixed random 0 and 0.999999; plus swingSeconds(1/50/100), damageModifier, handToHand min/max and armorToHit.',
    actual: {
      ironLowRollHit: lowIron.hit,
      ironLowRollDamage: lowIron.damage,
      ironHighRollHit: highIron.hit,
      ironHighRollDamage: highIron.damage,
      daedricMaterialMod: daedric.materialMod,
      daedricHighRollHit: highDaedric.hit,
      daedricHighRollDamage: highDaedric.damage,
      ironVsMinMetal2Ineffective: !!ineffective.ineffective,
      ironVsMinMetal2Damage: ineffective.damage,
      fistsLowRollHit: fists.hit,
      fistsLowRollDamage: fists.damage,
      swingSecondsSpeed1: round3(swingSeconds(1)),
      swingSecondsSpeed50: round3(swingSeconds(50)),
      swingSecondsSpeed100: round3(swingSeconds(100)),
      swingSecondsSpeed50Bow: round3(swingSeconds(50, true)),
      damageModStr0: damageModifier(0),
      damageModStr50: damageModifier(50),
      damageModStr100: damageModifier(100),
      handToHand50Min: handToHandMin(50),
      handToHand50Max: handToHandMax(50),
      armorToHitUnarmouredHead: armorToHit({})[0],
      armorToHitChestRating10: armorToHit({ chest: 10 })[3],
    },
  };
}

// ---------------------------------------------------------------------------------------- persistence

function persistenceNormalize() {
  const rpg = {
    gold: 50,
    inventory: [
      { id: 'sword-a', template: 'iron-longsword', quantity: 3, condition: 999999 },
      { id: 'sword-a', template: 'steel-dagger' }, // duplicate id: dropped
      { id: 'junk', template: 'no-such-item' }, // unknown template: dropped
      { id: 'arrows', template: 'arrow', quantity: 123456 },
      { id: 'neg', template: 'arrow', quantity: -5 },
      { id: 'bad id with spaces', template: 'steel-dagger' },
      null,
    ],
    equipment: { rightHand: 'sword-a', head: 'arrows', leftHand: 'missing' },
  };
  normalizeRpg(rpg);
  const byTemplate = (t) => rpg.inventory.filter((i) => i.template === t);
  const sword = rpg.inventory.find((i) => i.id === 'sword-a');
  const arrows = rpg.inventory.find((i) => i.id === 'arrows');
  const neg = rpg.inventory.find((i) => i.id === 'neg');
  const dagger = byTemplate('steel-dagger')[0];
  return {
    id: 'persistence.inventory-normalize.corrupt-save',
    domain: 'persistence',
    setup: 'A stored rpg record with: iron-longsword id sword-a qty 3 condition 999999; a steel-dagger reusing id sword-a; unknown template no-such-item; arrow qty 123456; arrow qty -5; steel-dagger with id "bad id with spaces"; a null entry. Equipment rightHand=sword-a, head=arrows, leftHand=missing.',
    action: 'server/rpg/inventory.js normalizeRpg(rpg) (the load-time repair path), then read back inventory and equipment.',
    actual: {
      itemsKept: rpg.inventory.length,
      maxItems: MAX_ITEMS,
      swordQuantity: sword?.quantity ?? -1,
      swordConditionEqualsMax: sword ? sword.condition === sword.maxCondition : false,
      swordEquippedSlot: String(sword?.equipped ?? 'none'),
      arrowsQuantity: arrows?.quantity ?? -1,
      negativeArrowsQuantity: neg?.quantity ?? -1,
      daggerKept: !!dagger,
      daggerIdReplaced: dagger ? dagger.id !== 'bad id with spaces' : false,
      equippedRightHand: String(rpg.equipment.rightHand ?? 'none'),
      equippedHead: String(rpg.equipment.head ?? 'none'),
      equippedLeftHand: String(rpg.equipment.leftHand ?? 'none'),
      goldAfter: Number.isFinite(rpg.gold) ? rpg.gold : -1,
    },
  };
}

function persistenceStacks() {
  const a = makeItem('arrow', MAX_STACK - 1, 'stack-a');
  const b = makeItem('arrow', 1, 'stack-b');
  const c = makeItem('arrow', 2, 'stack-c');
  const merged = mergeStacks(a, b);
  const { remaining, split } = splitStack(makeItem('arrow', 10, 'stack-d'), 4);
  const full = splitStack(makeItem('arrow', 10, 'stack-e'), 10);
  let splitZeroError = '';
  try { splitStack(makeItem('arrow', 10, 'stack-f'), 0); } catch (err) { splitZeroError = err.message; }
  let swordSplitError = '';
  try { splitStack(makeItem('iron-longsword', 1, 'sword-b'), 1); } catch (err) { swordSplitError = err.message; }
  return {
    id: 'persistence.item-stacks.limits',
    domain: 'persistence',
    setup: `server/rpg/inventory.js makeItem("arrow", qty, id); MAX_STACK = ${MAX_STACK}.`,
    action: 'mergeStacks(9998, 1); canMergeStacks(9998, 2); splitStack(10 arrows, 4); splitStack(10 arrows, 10); splitStack(10 arrows, 0); splitStack(single longsword, 1).',
    actual: {
      maxStack: MAX_STACK,
      mergeToCapQuantity: merged.quantity,
      mergeKeepsTargetId: merged.id === 'stack-a',
      canMergeOverCap: canMergeStacks(a, c),
      partialRemainingQty: remaining?.quantity ?? -1,
      partialSplitQty: split.quantity,
      partialRemainingKeepsId: remaining?.id === 'stack-d',
      partialSplitNewId: split.id !== 'stack-d',
      fullSplitRemainingIsNull: full.remaining === null,
      fullSplitKeepsId: full.split.id === 'stack-e',
      splitZeroThrows: splitZeroError !== '',
      splitZeroMessage: splitZeroError || 'none',
      singleItemFullSplitThrows: swordSplitError !== '',
    },
  };
}

// --------------------------------------------------------------------------------------------- travel

function travelQuotes() {
  const from = { x: 100, y: 100 };
  const east50 = { x: 150, y: 100 };
  const q = (to, options, extra = {}) => quoteJourney(from, to, options, extra);
  const footFast = q(east50, { speed: 'reckless', lodging: 'camp' });
  const footSafeInn = q(east50, { speed: 'cautious', lodging: 'inn' });
  const horse = q(east50, { speed: 'reckless', lodging: 'camp' }, { transport: 'horse' });
  const cart = q(east50, { speed: 'reckless', lodging: 'camp' }, { transport: 'cart' });
  const ocean = () => CLIMATE.OCEAN;
  const seaShip = q(east50, { speed: 'reckless', lodging: 'inn', ship: true }, { climateAt: ocean });
  const seaNoShip = q(east50, { speed: 'reckless', lodging: 'camp', ship: false }, { climateAt: ocean });
  const desert = q(east50, { speed: 'reckless', lodging: 'camp' }, { climateAt: () => CLIMATE.DESERT });
  const zero = q(from, {});
  const one = q({ x: 101, y: 100 }, {});
  const diagonal = q({ x: 130, y: 140 }, {});
  return {
    id: 'travel.fast-travel-quote.transport-terrain-lodging',
    domain: 'travel',
    setup: 'client/gameplay/travel/journey.js quoteJourney from map pixel (100,100). Default climate (no PAK) counts as Woodlands; some runs force every pixel to Ocean or Desert via climateAt.',
    action: 'quoteJourney to (150,100) on foot reckless+camp, cautious+inn, horse, cart; all-ocean with and without ship; all-desert; to the same pixel; to (101,100); diagonal to (130,140). Defaults option values when omitted.',
    actual: {
      footRecklessCampMinutes: footFast.minutes,
      footRecklessCampDays: footFast.days,
      footRecklessCampGold: footFast.cost.total,
      footCautiousInnMinutes: footSafeInn.minutes,
      footCautiousInnDays: footSafeInn.days,
      footCautiousInnGold: footSafeInn.cost.total,
      horseMinutes: horse.minutes,
      cartMinutes: cart.minutes,
      oceanShipInnMinutes: seaShip.minutes,
      oceanShipInnPassageGold: seaShip.cost.passage,
      oceanShipInnInnGold: seaShip.cost.inn,
      oceanNoShipMinutes: seaNoShip.minutes,
      oceanPixels: seaShip.oceanPixels,
      desertMinutes: desert.minutes,
      samePixelMinutes: zero.minutes,
      samePixelDays: zero.days,
      samePixelSteps: zero.steps,
      onePixelMinutes: one.minutes,
      onePixelDays: one.days,
      diagonalSteps: diagonal.steps,
      diagonalMinutes: diagonal.minutes,
      defaultSpeed: zero.options.speed,
      defaultLodging: zero.options.lodging,
    },
  };
}

const PROBES = [
  movementSpeeds, movementBreath, movementJump,
  characterDerived, characterLevelling,
  timeCalendar, timeClockAndRest,
  economyTrade, economyHoliday,
  magicCastingCost, magicSavingThrow,
  combatAttack,
  persistenceNormalize, persistenceStacks,
  travelQuotes,
];

/** Run every probe. Returns [{id, domain, setup, action, actual}] in a stable order. */
export function observe(careers = CLASS_BY_NAME) {
  return PROBES.map((probe) => probe(careers));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify(await observe(), null, 2));
}
