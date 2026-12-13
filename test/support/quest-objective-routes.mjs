// Objective-route driver for test/rpg-quest-objective-routes.test.mjs (scope and constraints:
// docs/quest-objective-routes.md).
//
// Builds on the offer sweep's harness (test/support/quest-offers.mjs): the same installed catalogue, the same real quest
// feature on the real runtime, the same character profile per QuestList row and the same seeded pool draw. The quest
// is never chosen, forced, advanced or paid by this file. After quest.accept the driver only does what a player can do
// and lets the production code decide what happens:
//
//   PRODUCTION ACTIONS  quest.request, quest.accept, quest.answer, quest.click (take an item), quest.use, quest.drop
//   PRODUCTION EVENTS   the quest feature's own `talk`, `kill` and `locationChanged` listeners, raised by the three
//                       labelled TRIGGER STAND-INS below with the payload their production emitters send
//   PRODUCTION CLOCK    the runtime tick on the fallback clock (5 s of ctx.now per game minute)
//
// TRIGGER STAND-INS (test code, registered on the runtime as actions so each runs in the runtime's own transaction):
//   test.walk   enter a location: sets rpg.location and raises `locationChanged` {player, from, to, portal: null}, as
//               interiors.js / travel.js do after a portal or travel move. No collision, doors, travel time or
//               encounters.
//   test.talk   speak to an NPC within TALK_RANGE in the same location: raises `talk` {player, entity}, as npcs.js
//               `npc.talk` does. No dialogue, muting or disposition.
//   test.slay   a lethal blow on a quest foe in reach: sets hp 0 / dead, raises `kill` {player, entity, noLoot}, as
//               combat.js does on a player kill. No weapons, stats, AI or damage rolls; a wound short of death
//               (test.wound) lowers hp by one and lets the quest tick notice it, as combat damage would.
// MARKER STAND-IN: each of the sweep's stand-in ruins reports one quest item marker (services.interiors.questMarkers), so
// items the script places in a dungeon appear; people and foes use the feature's own no-marker fallback.
// The player is placed beside each target before acting (FIXTURE POSITIONING); quest people, items and foes stand where
// the quest feature put them. When nothing the player does changes the quest, game hours pass, and after 72 idle hours
// time runs to the end of the next running quest clock (twice at most); the script's clock task decides the outcome.
import { profileFor, questWorld, drawOffer } from './quest-offers.mjs';

export const MIN_MS = 5000; // fallback clock: one game minute
const TALK_RANGE = 4.5; // server/rpg/quests.js and npcs.js reach

/**
 * Route strategies: the order in which the driver tries each kind of interaction every round. Data only; a quest's
 * route is the first strategy (in this order) under which production reports success.
 *   foe     wound then slay quest foes present        item    take quest items on the ground (quest.click)
 *   person  talk to quest people present              giver   go back to the questor and talk
 *   place   enter every bound quest place             use     quest.use on held items the script can use
 *   drop    carry held items to their drop place      wound   wound foes without killing them
 * `answer: false` answers prompts no; `reverse: true` meets quest people, items and foes in reverse order.
 */
export const STRATEGIES = {
  direct: { order: ['item', 'person', 'foe', 'drop', 'use', 'giver', 'place'] },
  explore: { order: ['place', 'item', 'person', 'foe', 'drop', 'use', 'giver'] },
  fight: { order: ['foe', 'place', 'item', 'person', 'drop', 'use', 'giver'] },
  talk: { order: ['person', 'giver', 'item', 'drop', 'use', 'place', 'foe'] },
  spare: { order: ['wound', 'item', 'person', 'drop', 'use', 'giver', 'place'] },
  decline: { order: ['item', 'person', 'foe', 'drop', 'use', 'giver', 'place'], answer: false },
  reverse: { order: ['item', 'person', 'foe', 'drop', 'use', 'giver', 'place'], reverse: true },
};
/** Discovery order. `idle` is the control: only prompts and the questor, no objective (never a route). */
export const STRATEGY_ORDER = ['direct', 'explore', 'fight', 'talk', 'spare', 'decline', 'reverse'];
STRATEGIES.idle = { order: ['giver'] };

/** Registers the labelled trigger stand-ins on a questWorld runtime (see the header). */
function installStandIns(w) {
  const { ctx } = w.rt;
  // MARKER STAND-IN: the sweep's ruins have no RDB, so each gets one quest item marker (production reads
  // services.interiors.questMarkers for dungeons; without it, items placed in a dungeon never appear).
  ctx.services.interiors = { questMarkers: async (location) => [{ id: `stand-in:${location}:0`, x: 0, y: 0, z: 0 }] };
  const at = (p, e) => e && e.location === p.rpg.location && Math.hypot(e.x - p.x, e.z - p.z) <= TALK_RANGE;
  const visible = (p, e) => e.visibleTo == null || e.visibleTo.includes?.(p.id);
  ctx.onAction('test.walk', (p, { to }) => {
    const from = p.rpg.location;
    if (from === to) return;
    p.rpg.location = to;
    p.x = 0; p.z = 0;
    ctx.dirty(p);
    ctx.emit('locationChanged', { player: p, from, to, portal: null });
  });
  ctx.onAction('test.talk', (p, { targetId }) => {
    const e = ctx.entities.get(targetId);
    if (!e || e.kind !== 'npc' || !visible(p, e) || !at(p, e)) throw new Error('nobody to talk to');
    ctx.emit('talk', { player: p, entity: e });
  });
  ctx.onAction('test.wound', (p, { targetId }) => {
    const e = ctx.entities.get(targetId);
    if (!e || e.dead || !e._quest?.foe || !at(p, e)) throw new Error('no foe in reach');
    if (e.hp > 1) e.hp -= 1;
  });
  ctx.onAction('test.slay', (p, { targetId }) => {
    const e = ctx.entities.get(targetId);
    if (!e || e.dead || !e._quest?.foe || !at(p, e)) throw new Error('no foe in reach');
    e.hp = 0;
    e.dead = true;
    e._diedAt = ctx.now();
    e._loot = [];
    ctx.emit('kill', { player: p, entity: e, noLoot: true });
    // The stand-in has no random drops or combat feature. Search the body
    // immediately and exercise the real private evidence transfer.
    e._claimedBy = p.id;
    ctx.services.quests.claimLoot(p, e);
  });
}

const RESULT_EVENTS = ['questComplete', 'questFailed', 'questEnded'];

/** One quest world with the stand-ins, listeners for the feature's end events, and the accepted instance. */
export function openRoute({ catalog, dataPath, entry, maxDraws = 2000, playerId = 'p1' }) {
  const profile = profileFor(entry);
  if (!profile) return { error: `no ordinary giver for ${entry.meta.group}` };
  const w = questWorld({ catalog, dataPath, profile, playerId });
  installStandIns(w);
  const ended = [];
  for (const kind of RESULT_EVENTS) w.rt.ctx.on(kind, (ev) => ended.push({ kind, uid: ev.quest?.uid, reputation: ev.reputation }));
  const d = drawOffer(w, entry.name, maxDraws);
  if (!d.offer) return { error: `not drawn in ${d.draws} requests${d.error ? `: ${d.error}` : ''}` };
  const a = w.act('quest.accept', { offerId: d.offer.offerId });
  if (!a.ok) return { error: `accept: ${a.error}` };
  return { w, profile, ended, uid: d.offer.offerId, draws: d.draws };
}

const instOf = (w, uid) => w.p.rpg.quests.active.find((i) => i.uid === uid) ?? null;
const doneOf = (w, uid) => (w.p.rpg.quests.done ?? []).filter((d) => d.uid === uid);
const ownedEntities = (w, uid) => [...w.rt.entities.values()].filter((e) => e._quest?.owner === w.p.id && e._quest.uid === uid && !e.dead);
const fingerprint = (inst) => (inst ? JSON.stringify([inst.status, inst.tasks, inst.people, inst.items, inst.foes, inst.places, inst.prompt, inst.clocks]) : 'gone');

/** Route signature: the objective kinds in a step log, sorted (moves omitted; `giver` is talking to the questor). */
export function objectiveKinds(steps) {
  return [...new Set(steps.filter((s) => !s.startsWith('enter ')).map((s) => (s === 'talk giver' ? 'giver' : s.split(' ')[0])))].sort().join('+');
}

/** Lets the feature's asynchronous lookups (marker lists) settle, as the game loop would between ticks. */
const settle = () => new Promise((r) => setImmediate(r));
/** One game interval on the fallback clock, ticking the runtime and letting pending lookups resolve. */
async function pass(w, ms, ticks = 2) {
  w.advance(ms, ticks);
  await settle();
  w.advance(0, 1);
}

/**
 * Drives one accepted quest with one strategy until production ends it or nothing the player can do changes it.
 * Returns the evidence record (and the live world for replayAfterEnd); it asserts nothing.
 */
export async function driveRoute({ catalog, dataPath, entry, strategy = 'direct', rounds = 40, waitHours = 72, clockJumps = 2 }) {
  const plan = STRATEGIES[strategy];
  const rec = { id: entry.name, strategy, status: null, steps: [], waited: 0, gold: 0, rewards: [], results: [], problems: [], draws: 0 };
  const o = openRoute({ catalog, dataPath, entry });
  if (o.error) { rec.problems.push(o.error); rec.status = 'not-started'; return { rec }; }
  const { w, uid } = o;
  rec.draws = o.draws;
  const def = entry.def;
  const sym = (s) => s.replace(/_/g, '').toLowerCase();
  const goldAtAccept = w.p.rpg.gold ?? 0;
  const rewardMark = w.events('questReward').length;
  const actions = def.tasks.flatMap((t) => t.actions);
  const usable = new Set(actions.filter((a) => a.name === 'itemUsedDo').map((a) => sym(a.args.item)));
  const dropAt = new Map();
  for (const a of actions.filter((x) => x.name === 'dropped')) dropAt.set(sym(a.args.item), [...(dropAt.get(sym(a.args.item)) ?? []), sym(a.args.place)]);
  await pass(w, MIN_MS);

  // The route log keeps every action that changed the instance, and the move that brought the player there.
  let lastWalk = null;
  const live = () => instOf(w, uid);
  const act = async (verb, args, label) => {
    const before = fingerprint(live());
    const r = w.act(verb, args);
    await pass(w, MIN_MS);
    const changed = r.ok && before !== fingerprint(live());
    if (r.ok && verb === 'test.walk') lastWalk = label;
    if (changed) {
      if (lastWalk && lastWalk !== label) rec.steps.push(lastWalk);
      rec.steps.push(label);
      lastWalk = null;
    }
    return r.ok;
  };
  const walk = async (to) => { if (to && w.p.rpg.location !== to) await act('test.walk', { to }, `enter ${to}`); };
  const beside = async (e) => { await walk(e.location); w.p.x = e.x; w.p.z = e.z + 1; };
  // `reverse` meets people, items and foes in the opposite order (another branch when two people share a trigger).
  const present = (pred) => { const l = ownedEntities(w, uid).filter(pred); return plan.reverse ? l.reverse() : l; };

  const perform = {
    prompt: async () => {
      for (let i = 0; i < 6 && live()?.prompt; i++) await act('quest.answer', { uid, yes: plan.answer !== false }, `answer ${plan.answer !== false ? 'yes' : 'no'}`);
    },
    item: async () => {
      for (const e of present((x) => x.kind === 'questItem')) {
        if (!live()) return;
        await beside(e);
        await act('quest.click', { targetId: e.id }, `take ${e._quest.item}`);
      }
    },
    person: async () => {
      for (const e of present((x) => x.kind === 'npc' && x._quest.person)) {
        if (!live()) return;
        await beside(e);
        await act('test.talk', { targetId: e.id }, `talk ${e._quest.person}`);
      }
    },
    foe: async () => {
      for (const e of present((x) => x._quest.foe)) {
        if (!live()) return;
        await beside(e);
        await act('test.wound', { targetId: e.id }, `wound ${e._quest.foe}`);
        const still = w.rt.entities.get(e.id);
        if (still && !still.dead && live()) { await beside(still); await act('test.slay', { targetId: e.id }, `slay ${e._quest.foe}`); }
      }
    },
    wound: async () => {
      for (const e of present((x) => x._quest.foe)) {
        if (!live()) return;
        await beside(e);
        await act('test.wound', { targetId: e.id }, `wound ${e._quest.foe}`);
      }
    },
    giver: async () => {
      const inst = live();
      if (!inst) return;
      const questor = Object.values(inst.people).find((x) => x.questor);
      if (questor && (questor.hidden || questor.destroyed || questor.moved)) return;
      await beside(w.giver);
      await act('test.talk', { targetId: w.giver.id }, 'talk giver');
    },
    place: async () => {
      for (const pl of Object.values(live()?.places ?? {})) {
        if (!live()) return;
        await walk(pl.interior ?? pl.location);
      }
    },
    use: async () => {
      for (const [k, it] of Object.entries(live()?.items ?? {})) {
        if (live() && it.held && (usable.has(k) || it.useTask)) await act('quest.use', { uid, item: k }, `use ${k}`);
      }
    },
    drop: async () => {
      for (const [k, it] of Object.entries(live()?.items ?? {})) {
        if (!it.held || !dropAt.has(k)) continue;
        for (const pk of dropAt.get(k)) {
          const pl = live()?.places[pk];
          if (!pl) continue;
          await walk(pl.interior ?? pl.location);
          if (await act('quest.drop', { uid, item: k }, `drop ${k} at ${pk}`)) break;
        }
      }
    },
  };

  let idle = 0;
  let jumps = 0;
  for (let r = 0; r < rounds && live()?.status === 'active'; r++) {
    const before = rec.steps.length;
    await perform.prompt();
    for (const kind of plan.order) {
      if (live()?.status !== 'active') break;
      await perform[kind]();
      await perform.prompt();
    }
    if (rec.steps.length === before) {
      // Nothing the player did changed the quest: let an hour pass (timed appearances, daily windows). After
      // `waitHours` idle hours, let time run to the end of the next running quest clock (at most `clockJumps` times),
      // as a player who waits would; the clock's own task decides the outcome.
      if (++idle > waitHours) {
        const next = Object.entries(live()?.clocks ?? {}).filter(([, c]) => c.running && !c.done && Number.isFinite(c.endAt))
          .sort(([, a], [, b]) => a.endAt - b.endAt)[0];
        if (!next || jumps >= clockJumps) break;
        jumps++;
        const minutes = Math.max(1, next[1].endAt - w.now / MIN_MS + 1);
        await pass(w, minutes * MIN_MS, 3);
        rec.waited += minutes;
        rec.steps.push(`clock ${next[0]}`);
        idle = 0;
        continue;
      }
      await pass(w, 60 * MIN_MS);
      rec.waited += 60;
    } else idle = 0;
  }
  // `end quest` takes effect on the next update (Quest.EndQuest ticksToEnd = 2).
  for (let i = 0; i < 3 && live(); i++) await pass(w, MIN_MS);
  const done = doneOf(w, uid);
  rec.status = live() ? 'active' : done[0]?.result ?? 'gone';
  rec.rewards = w.events('questReward').slice(rewardMark).filter((e) => e.uid === uid).map((e) => ({ item: e.item, gold: e.gold }));
  rec.gold = (w.p.rpg.gold ?? 0) - goldAtAccept;
  rec.results = o.ended.filter((e) => e.uid === uid).map((e) => e.kind);
  rec.errors = [...w.errors];
  return { rec, w, uid, ended: o.ended, profile: o.profile, catalog, dataPath };
}

/**
 * After an end, repeats what could pay twice: talk to the giver, revisit every location with an entity and wait a
 * day, then save the character as JSON, load it into a fresh runtime and talk to the giver again. Records gold, reward
 * events, end events and journal entries; asserts nothing.
 */
export async function replayAfterEnd(run) {
  const { w, uid, ended, profile, catalog, dataPath } = run;
  const gold0 = w.p.rpg.gold ?? 0;
  const rewards0 = w.events('questReward').length;
  const ends0 = ended.length;
  const g = w.giver;
  const talkGiver = async (x) => {
    if (x.p.rpg.location !== g.location) x.act('test.walk', { to: g.location });
    x.p.x = g.x; x.p.z = g.z + 1;
    const r = x.act('test.talk', { targetId: g.id });
    await pass(x, MIN_MS);
    return r.ok;
  };
  const out = {};
  out.talked = await talkGiver(w);
  for (const loc of new Set([...w.rt.entities.values()].map((e) => e.location).filter(Boolean))) { w.act('test.walk', { to: loc }); await pass(w, MIN_MS); }
  await talkGiver(w);
  await pass(w, 1440 * MIN_MS, 4);
  out.answerRefused = !w.act('quest.answer', { uid, yes: true }).ok;
  out.goldDelta = (w.p.rpg.gold ?? 0) - gold0;
  out.extraRewards = w.events('questReward').length - rewards0;
  out.extraEnds = ended.length - ends0;
  out.doneEntries = doneOf(w, uid).length;
  out.activeAgain = !!instOf(w, uid);
  // Fresh runtime from the saved character: the ended quest must not come back or pay again.
  const saved = JSON.parse(JSON.stringify(w.p.rpg));
  const w2 = questWorld({ catalog, dataPath, profile, rpg: saved, clock: w.now });
  installStandIns(w2);
  const gold1 = w2.p.rpg.gold ?? 0;
  await pass(w2, MIN_MS, 3);
  out.reloadedTalked = await talkGiver(w2);
  await pass(w2, 1440 * MIN_MS, 4);
  out.reloadedGoldDelta = (w2.p.rpg.gold ?? 0) - gold1;
  out.reloadedRewards = w2.events('questReward').length;
  out.reloadedDoneEntries = doneOf(w2, uid).length;
  out.reloadedActive = !!instOf(w2, uid);
  out.errors = [...w.errors, ...w2.errors];
  return out;
}

/** Tries each strategy in STRATEGY_ORDER until production reports success. Returns the evidence for every attempt. */
export async function discoverRoute({ catalog, dataPath, entry, strategies = STRATEGY_ORDER }) {
  const attempts = [];
  for (const s of strategies) {
    const run = await driveRoute({ catalog, dataPath, entry, strategy: s });
    attempts.push(run.rec);
    if (run.rec.status === 'success') return { route: s, attempts, run };
  }
  return { route: null, attempts, run: null };
}

export { ROUTES } from './quest-route-data.mjs';


/**
 * Quests that reach success under a strategy but also succeed (or pay gold) under the idle control: talking to the
 * questor straight after accepting is enough in production. Not counted as objective routes; reported for the engine
 * owner (docs/quest-objective-routes.md). Value: the route strategy and the idle result recorded.
 */
export const SHORTCUTS = {

};
