// Per-quest offer harness for test/rpg-quest-all-offers.test.mjs (docs/quest-census.md, "Offer sweep").
//
// PRODUCTION: the installed catalogue (server/rpg/quests/catalog.js, same artifact resolver as the census), the real
// quest feature (server/rpg/quests.js install) on the real runtime (server/rpg/runtime.js), and only the player-facing
// actions quest.request / quest.refuse / quest.accept / quest.answer. Offers come from the full ordinary pool through
// eligible() and makeOffer(); the harness never picks the quest, it requests and refuses until the pool's own seeded
// draw names the target (or gives up and reports it missing).
//
// STAND-INS (labelled, test code): reputation, guild/temple rank and hall lookups read fields this harness sets on the
// player; the giver's town is a portal table with every classic building type, a second tavern and its own dungeon.
// The region holds one ruin of every quest dungeon type (regionTravel below); time
// is the runtime's fallback clock (5 s of ctx.now per game minute). No NPC, guild, travel, combat or SQLite feature is
// installed, so nothing here proves those modules or the socket protocol.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRpgRuntime } from '../../server/rpg/runtime.js';
import { install as installQuests } from '../../server/rpg/quests.js';
import { loadCatalog } from '../../server/rpg/quests/catalog.js';
import { artifactResolver, loadMagicDef } from '../../server/rpg/alchemy/magicdef.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

export function installedArena2() {
  return [process.env.ARENA2_DIR, 'gamedata/DaggerfallGameFiles/arena2'].filter(Boolean).map((d) => resolve(ROOT, d))
    .find((d) => existsSync(join(d, 'A0C00Y10.QBN'))) ?? null;
}

/** The catalogue exactly as the census builds it (tools/quest-eligibility.mjs buildCensus). */
export function installedCatalog(dir) {
  const magic = loadMagicDef(dir);
  const art = magic.error ? null : artifactResolver(magic.records.filter((r) => r.type === 1 || r.type === 2));
  return loadCatalog({ dataPath: dir, artifact: art ? (r) => !!art(r.detail ?? r.classicItem?.index) : null });
}

export const GUILD_OF_GROUP = { FightersGuild: 'fighters', MagesGuild: 'mages', HolyOrder: 'temple', KnightlyOrder: 'knights', DarkBrotherHood: 'brotherhood', GeneralPopulace: 'thieves' };
/** Ordinary-giver groups (server/rpg/npcs/people.js marks these on source people). */
export const ORDINARY_GROUPS = new Set(['Commoners', 'Merchants', 'Nobility', 'Witches', ...Object.keys(GUILD_OF_GROUP)]);
const TEMPLE_ANY = 26; // Akatosh hall for temple work without a deity letter
const KNIGHT_HALL = 368; // any knightly hall faction; only feeds Quest.FactionId and name lookup

/**
 * Character and giver that satisfy one quest's QuestList row and nothing more: rank/level equal to minReq (or
 * reputation equal to minReq for the >= 10 form), membership as the row says, giver sex for social M/F rows.
 * Returns null for a group with no ordinary giver.
 */
export function profileFor(entry) {
  const m = entry.meta;
  if (!ORDINARY_GROUPS.has(m.group) || m.membership === 'P') return null;
  const guild = GUILD_OF_GROUP[m.group];
  const rankNeed = m.minReq < 10 ? m.minReq : 0;
  const repNeed = m.minReq >= 10 ? m.minReq : 0;
  let faction = 201;
  if (guild === 'temple') faction = m.deity ?? TEMPLE_ANY;
  else if (guild === 'knights') faction = KNIGHT_HALL;
  const member = guild ? m.membership !== 'N' : false;
  return {
    key: `${m.group}|${m.membership}|${m.minReq}|${m.deity ?? ''}|${m.adult ? 'adult' : ''}`,
    group: m.group,
    guild: guild ?? null,
    faction,
    adult: !!m.adult,
    level: guild ? 1 : Math.max(1, rankNeed),
    rank: member ? rankNeed : null,
    reputation: repNeed,
    giverGender: m.membership === 'F' ? 'female' : 'male',
  };
}

const TOWN = 'town:Daggerfall/Gothway Garden';
function townPortals() {
  const houses = [];
  for (let t = 0; t <= 24; t++) {
    houses.push({ kind: 'building', from: TOWN, to: `interior:Daggerfall/Gothway Garden/${t},0/1`, label: `Building ${t}`, meta: { buildingType: t, buildingName: `Building ${t}` }, entrances: [{ inner: { x: 1, z: 2 } }] });
  }
  // The informant and the thief in A0C00Y12 require separate inns.
  houses.push({ ...houses[15], to: 'interior:Daggerfall/Gothway Garden/15,0/2', label: 'Second tavern',
    meta: { buildingType: 15, buildingName: 'Second tavern' } });
  return { at: (from) => houses.filter((h) => h.from === from), into: (to) => houses.find((h) => h.to === to) ?? null };
}

/**
 * Region table stand-in for pickDungeon. The region has one ruin of each quest dungeon
 * type. An ordinary preference can widen to any eligible dungeon in this small pool.
 * A strict list always has a candidate here, unlike some real regions.
 */
function regionTravel() {
  const town = { id: TOWN, name: 'Gothway Garden', regionIndex: 17, x: 0, y: 0, dungeonType: 2, type: 'town' };
  const dungeons = Array.from({ length: 17 }, (_, n) => ({ id: `town:Daggerfall/Sweep Ruin ${n}`, name: `Sweep Ruin ${n}`, regionIndex: 17, x: 10 + n, y: 5, dungeonType: n, type: 'ruin' }));
  const all = [town, ...dungeons];
  return { lookup: (id) => all.find((l) => l.id === id) ?? null, regionLocations: (r) => (r === 17 ? dungeons : []) };
}

/** One runtime with the real quest feature and the stand-ins above. `rpg` restores a saved character. */
export function questWorld({ catalog, dataPath, profile, playerId = 'p1', rpg = null, clock = 0 }) {
  let now = clock;
  const players = new Map();
  const sent = [];
  const errors = [];
  const features = [
    (ctx) => {
      ctx.services.reputation = (p, f) => (f === profile.faction || f === 41 || f === 40 || f === 108 || f === 42 ? p.rpg.testReputation ?? 0 : 0);
      ctx.services.adjustReputation = (p, f, d) => { p.rpg.repChanges = [...(p.rpg.repChanges ?? []), [f, d]]; };
      ctx.services.addGold = (p, n) => { p.rpg.gold = (p.rpg.gold ?? 0) + n; };
      ctx.services.guildRank = (p, guild) => (guild === profile.guild ? p.rpg.testRank ?? null : null);
      ctx.services.templeRank = (p) => (profile.guild === 'temple' ? p.rpg.testRank ?? null : null);
      ctx.services.guilds = { hallOf: () => ({ variant: profile.faction, factionId: profile.faction }) };
      ctx.services.portals = townPortals();
      ctx.services.travel = regionTravel();
    },
    (ctx) => installQuests(ctx, { catalog, allowAdult: profile.adult }),
  ];
  const rt = createRpgRuntime({
    players, features, dataPath,
    save: () => {}, send: (p, msg) => sent.push(msg), now: () => now,
    log: { error: (...a) => errors.push(a.map(String).join(' ')), warn() {}, info() {} },
  });
  const giver = {
    id: 'npc:offer-sweep:0', kind: 'npc', role: 'resident', name: 'Sweep Giver', location: TOWN, x: 0, z: -3, yaw: 0,
    questGiver: true, questGroup: profile.group, faction: profile.faction, gender: profile.giverGender,
  };
  rt.entities.set(giver.id, giver);
  const p = { id: playerId, name: 'Sweeper', x: 0, z: -2, yaw: 0,
    rpg: rpg ?? { gold: 0, location: TOWN, character: { name: 'Sweeper', level: profile.level, gender: 'Male' }, testRank: profile.rank, testReputation: profile.reputation } };
  players.set(p.id, p);
  rt.join(p);
  const events = (kind) => sent.filter((m) => m.type === 'gameEvent' && (!kind || m.event.kind === kind)).map((m) => m.event);
  const act = (verb, args) => rt.act(p, verb, args);
  const advance = (ms, ticks = 3) => { now += ms; for (let i = 0; i < ticks; i++) rt.tick(1); };
  return { rt, p, giver, events, act, advance, errors, get now() { return now; } };
}

/** Requests from the giver and refuses until the pool's own draw names `name`. Returns the offer event or null. */
export function drawOffer(w, name, maxDraws) {
  const seen = new Set();
  for (let i = 0; i < maxDraws; i++) {
    const r = w.act('quest.request', { targetId: w.giver.id });
    if (!r.ok) return { offer: null, draws: i + 1, seen, error: r.error };
    const offer = w.events('questOffer').at(-1);
    const drawn = w.p.rpg.quests.offer?.name;
    seen.add(drawn);
    if (drawn === name) return { offer, draws: i + 1, seen };
    const refused = w.act('quest.refuse', { offerId: offer.offerId });
    if (!refused.ok) return { offer: null, draws: i + 1, seen, error: refused.error };
  }
  return { offer: null, draws: maxDraws, seen };
}

const MIN_MS = 5000; // fallback clock: one game minute
const ownedBy = (w) => [...w.rt.entities.values()].filter((e) => e._quest?.owner === w.p.id);
const RESOURCE_MAP = { place: 'places', person: 'people', item: 'items', foe: 'foes', clock: 'clocks' };

/**
 * Runs one installed quest through the production actions and records what was observed. Nothing is asserted here;
 * test/rpg-quest-all-offers.test.mjs asserts on the record so that every quest reports, even after a failure.
 *   route      'ordinary' (quest.request pool draw) | 'clan' (services.quests.startSpecial, as server/rpg/special.js)
 *   steps      the stages reached, in order: offered, refused, reoffered, accepted, state, prompts, saved, reloaded,
 *              clock, ended
 */
export function sweepQuest({ catalog, dataPath, entry, maxDraws = 2000, longDays = 60 }) {
  const rec = { id: entry.name, route: null, steps: [], draws: 0, poolSeen: 0, problems: [], offerText: 0,
    resources: {}, missingState: [], prompts: 0, entities: 0, clocksRunning: 0, outcome: null, errors: [] };
  const fail = (s) => { rec.problems.push(s); return rec; };
  let profile = profileFor(entry);
  let w;
  let inst;
  if (profile) {
    rec.route = 'ordinary';
    w = questWorld({ catalog, dataPath, profile });
    const first = drawOffer(w, entry.name, maxDraws);
    rec.draws += first.draws;
    rec.poolSeen = first.seen.size;
    if (!first.offer) return fail(`not drawn from the ordinary pool in ${first.draws} requests${first.error ? `: ${first.error}` : ''}`);
    rec.steps.push('offered');
    rec.offerText = first.offer.text.length;
    if (!first.offer.text.trim()) rec.problems.push('offer message 1000 expanded to nothing');
    const r = w.act('quest.refuse', { offerId: first.offer.offerId });
    const refused = w.events('questRefused').at(-1);
    if (!r.ok || refused?.title !== first.offer.title || w.p.rpg.quests.offer || w.p.rpg.quests.active.length) return fail(`refuse: ${r.error ?? 'state not cleared'}`);
    rec.steps.push('refused');
    const again = drawOffer(w, entry.name, maxDraws);
    rec.draws += again.draws;
    if (!again.offer) return fail('not drawn again after a refusal');
    if (again.offer.offerId === first.offer.offerId) return fail('refused offer id came back');
    rec.steps.push('reoffered');
    const a = w.act('quest.accept', { offerId: again.offer.offerId });
    if (!a.ok) return fail(`accept: ${a.error}`);
    const accepted = w.events('questAccepted').at(-1);
    inst = w.p.rpg.quests.active.find((i) => i.uid === again.offer.offerId) ?? w.p.rpg.quests.done?.find((d) => d.uid === again.offer.offerId);
    if (!inst || accepted?.uid !== again.offer.offerId) return fail('accepted quest not in the journal');
  } else if (entry.meta.group === 'Vampires') {
    rec.route = 'clan';
    profile = { key: 'Vampires', group: 'Vampires', guild: null, faction: 150, adult: false, level: 1, rank: null, reputation: 0, giverGender: 'male' };
    w = questWorld({ catalog, dataPath, profile });
    const started = w.rt.ctx.services.quests.startSpecial(w.p, entry.name, { source: 'clan', factionId: 150 });
    if (!started || started.blocked) return fail(`clan start blocked: ${started?.blocked?.join('; ')}`);
    inst = started;
  } else return fail(`no ordinary giver for ${entry.meta.group}`);
  rec.steps.push('accepted');

  // Quest-specific state: every place, person, item, foe and clock the script declares is in the instance.
  const def = entry.def;
  for (const r of def.resources.values()) {
    const slot = RESOURCE_MAP[r.kind];
    if (!slot) continue;
    rec.resources[r.kind] = (rec.resources[r.kind] ?? 0) + 1;
    if (!inst[slot] || !(r.key in inst[slot])) rec.missingState.push(`${r.kind} ${r.key}`);
  }
  for (const [k, pl] of Object.entries(inst.places ?? {})) {
    if (!pl.location && !pl.interior && !pl.fixed) rec.missingState.push(`place ${k} unbound`);
  }
  if (rec.missingState.length) rec.problems.push(`instance lacks ${rec.missingState.join(', ')}`);
  else rec.steps.push('state');

  // Advance: answer start-up questions yes, as the journal prompt does, then let a game hour pass.
  for (let i = 0; i < 6 && inst.status === 'active' && inst.prompt; i++) {
    const r = w.act('quest.answer', { uid: inst.uid, yes: true });
    if (!r.ok) { rec.problems.push(`answer: ${r.error}`); break; }
    rec.prompts++;
  }
  if (rec.prompts) rec.steps.push('prompts');
  w.advance(60 * MIN_MS);
  rec.entities = ownedBy(w).length;
  rec.clocksRunning = Object.values(inst.clocks ?? {}).filter((c) => c.running && !c.done).length;

  // Persistence: the character record survives a JSON save and a fresh runtime, with the same instance.
  const saved = JSON.parse(JSON.stringify(w.p.rpg));
  rec.steps.push('saved');
  rec.errors.push(...w.errors);
  const w2 = questWorld({ catalog, dataPath, profile, rpg: saved, clock: w.now });
  w2.advance(MIN_MS);
  const live = (x) => x.p.rpg.quests.active.find((i) => i.uid === inst.uid);
  const back = live(w2);
  const wasActive = !!live(w);
  if (wasActive && !back) rec.problems.push('active quest missing after reload');
  else if (back && JSON.stringify(back.clocks) !== JSON.stringify(live(w).clocks)) rec.problems.push('clocks changed across reload');
  else rec.steps.push('reloaded');

  // Long run on the reloaded character: running clocks must fire; record how the quest stands afterwards.
  const runningBefore = Object.entries(back?.clocks ?? {}).filter(([, c]) => c.running && !c.done).map(([k]) => k);
  // Past the latest running clock's end (classic clocks run up to 1001 days), at least `longDays`, at most 1500 days.
  const lastEnd = Math.max(0, ...runningBefore.map((k) => back.clocks[k].endAt ?? 0));
  const until = Math.min(w2.now / MIN_MS + 1500 * 1440, Math.max(w2.now / MIN_MS + longDays * 1440, lastEnd + 2 * 1440));
  while (w2.now / MIN_MS < until && (!live(w2) || live(w2).status === 'active')) w2.advance(10 * 1440 * MIN_MS, 2);
  rec.days = Math.round((w2.now - w.now) / MIN_MS / 1440);
  const after = live(w2);
  const ended = w2.p.rpg.quests.done?.find((x) => x.uid === inst.uid) ?? (wasActive ? null : w.p.rpg.quests.done?.find((x) => x.uid === inst.uid));
  if (runningBefore.length) {
    const fired = !after || runningBefore.every((k) => after.clocks[k]?.done || !after.clocks[k]?.running);
    if (!fired) rec.problems.push(`clock ${runningBefore.join(', ')} still running after ${rec.days} days`);
    else rec.steps.push('clock');
  }
  if (ended) { rec.outcome = `ended:${ended.result ?? 'ended'}`; rec.steps.push('ended'); }
  else rec.outcome = after ? 'active' : 'gone';
  if (!after && !ended) rec.problems.push('quest left the journal without a done record');
  rec.leftover = after ? 0 : ownedBy(w2).length; // quest people, items and foes still standing after the end
  rec.repChanges = (w2.p.rpg.repChanges ?? []).length;
  rec.errors.push(...w2.errors);
  if (rec.errors.length) rec.problems.push(`runtime errors: ${rec.errors.slice(0, 2).join(' | ')}`);
  return rec;
}
