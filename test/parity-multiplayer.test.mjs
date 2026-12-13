// Multiplayer deviation regression: shared-world time vs. per-character private timers.
//
// The single-player game moves its one global clock forward when the player rests, trains or travels.
// This server keeps one shared clock for everyone and charges those hours to a personal ledger instead
// (docs/multiplayer-deviations.md, docs/calendar-rest-protocol.md). These tests pin down what that
// isolation means in practice. Within one shared world minute, player A's training cooldown runs out
// through A's own rest, travel and training. Player B's cooldown, the world clock, the HUD clock and
// public shop opening hours do not move at all.
//
// The tests use only the real runtime with existing features: character, travel (starter catalogue),
// townServices (building access), atmosphere and calendar. They need no game data. Wall-clock time is
// injected and frozen, so the shared world clock never moves unless a test moves it.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRpgRuntime } from '../server/rpg/runtime.js';
import { install as installCharacter, TRAINING_COOLDOWN_MINUTES, TRAINING_MINUTES } from '../server/rpg/character.js';
import { install as installTravel } from '../server/rpg/travel.js';
import { install as installTownServices } from '../server/rpg/townServices.js';
import { install as installAtmosphere } from '../server/rpg/atmosphere.js';
import { install as installCalendar } from '../server/rpg/calendar.js';
import { createShopEconomy } from '../server/rpg/economy/ledger.js';
import { BUILDING, isBuildingOpen } from '../server/rpg/npcs/people.js';
import { CLASSIC_GAME_START_TIME, MINUTES_PER_DAY } from '../client/gameplay/atmosphere/calendar.js';

const EPOCH = Date.UTC(2026, 0, 1);
const DAGGERFALL = 17;
/** Classic minutes at `hour`:00 on day-of-year `doy` of 3E405 (same helper as test/rpg-calendar.test.mjs). */
const minuteOn = (doy, hour = 12) => CLASSIC_GAME_START_TIME - (3 * MINUTES_PER_DAY + 13 * 60 + 30) + (doy - 1) * MINUTES_PER_DAY + hour * 60;
const COOLDOWN_AFTER_SESSION = TRAINING_COOLDOWN_MINUTES - TRAINING_MINUTES; // a session costs its own 180 minutes

function world({ minute = minuteOn(150, 13) } = {}) {
  let wall = EPOCH + (minute - CLASSIC_GAME_START_TIME) * 5000; // 12x: one game minute per 5 real seconds
  const players = new Map();
  const notes = [];
  const spent = [];
  const runtime = createRpgRuntime({
    players,
    features: [
      { name: 'character', install: installCharacter },
      { name: 'travel', install: (ctx) => installTravel(ctx) },
      { name: 'townServices', install: (ctx) => installTownServices(ctx) },
      { name: 'atmosphere', install: (ctx) => installAtmosphere(ctx, { wallNow: () => wall, restSecondsPerHour: 1 }) },
      { name: 'calendar', install: installCalendar },
      { name: 'probe', install: (ctx) => ctx.on('timeSpent', (ev) => spent.push({ id: ev.player.id, reason: ev.reason, minutes: ev.minutes, from: ev.from, to: ev.to })) },
    ],
    save() {},
    send: (p, msg) => { if (msg.type === 'gameEvent') notes.push({ ...msg.event, pid: p.id }); },
    log: { info() {}, warn() {}, error() {} },
  });
  const s = runtime.ctx.services;
  const join = (id, location = 'wilderness:109,160', rpg = null) => {
    const p = { id, name: `P${id}`, x: 0, z: 0, yaw: 0, moving: false, rpg: rpg ?? { location } };
    players.set(id, p);
    runtime.join(p);
    return p;
  };
  return {
    runtime, s, notes, spent, join,
    act: (p, verb, args) => runtime.act(p, verb, args),
    tick: (dt) => runtime.tick(dt),
    setMinute: (m) => { wall = EPOCH + (m - CLASSIC_GAME_START_TIME) * 5000; },
    /** Training through the same service the guild trainer's dialogue uses (server/rpg/npcs.js `train`). */
    train: (p, skill = 'Medical') => s.characterTraining(p, skill, { commit: true }),
    cooldown: (p, skill = 'Medical') => s.characterTraining(p, skill),
    /** Public opening of a general store at the shared clock (doors, keepers and baskets all read this). */
    storeOpen: (minutes) => s.buildingAccess.publicOpen(BUILDING.GeneralStore, DAGGERFALL, minutes),
    lastRest: (id) => notes.filter((n) => n.kind === 'rest' && n.pid === id).at(-1),
    hudMinutes(p) {
      runtime.act(p, 'time.sync');
      return notes.filter((n) => n.kind === 'clock' && n.pid === p.id).at(-1).minutes;
    },
  };
}

/** Two players who train the same skill at the same shared minute: both are then on an identical cooldown. */
function twoTrainees(h) {
  const a = h.join(1);
  const b = h.join(2);
  assert.equal(h.train(a).ok, true);
  assert.equal(h.train(b).ok, true);
  for (const p of [a, b]) {
    const c = h.cooldown(p);
    assert.equal(c.reason, 'cooldown');
    assert.equal(c.minutesLeft, COOLDOWN_AFTER_SESSION);
  }
  return { a, b };
}

describe('shared-world time: one character’s spent hours are private', () => {
  test('A rests until A’s training cooldown expires; B, the world clock, the HUD clock and shop hours stay put', () => {
    const h = world(); // 13:00, an ordinary day; general stores keep 06:00–23:00 (PlayerActivate.openHours)
    const world0 = h.s.worldClock().minutes;
    const { a, b } = twoTrainees(h);
    assert.equal(h.storeOpen(), true);

    const hours = COOLDOWN_AFTER_SESSION / 60; // 9 hours
    assert.equal(h.act(a, 'rest.start', { hours }).ok, true);
    for (let i = 0; i < hours; i++) h.tick(1);
    assert.equal(h.lastRest(1).reason, 'done');

    // A: the private timer ran through to expiry, and A may train again.
    assert.equal(h.cooldown(a).minutesLeft, 0);
    assert.equal(h.cooldown(a).ok, true);
    assert.equal(h.s.playerMinutes(a), world0 + TRAINING_MINUTES + COOLDOWN_AFTER_SESSION);
    // B: untouched, to the minute.
    assert.equal(h.cooldown(b).minutesLeft, COOLDOWN_AFTER_SESSION);
    assert.equal(h.train(b).ok, false);
    assert.equal(h.s.playerMinutes(b), world0 + TRAINING_MINUTES);
    // The shared world: same minute, same HUD reading for both players, and the store is still open.
    assert.equal(h.s.worldClock().minutes, world0);
    assert.equal(h.hudMinutes(a), world0);
    assert.equal(h.hudMinutes(b), world0);
    assert.equal(h.storeOpen(), true);
    // Discriminating check: on A's personal clock it is now 01:00 the next day, and the store would be shut.
    assert.equal(h.s.playerClock(a).hour, 1);
    assert.equal(isBuildingOpen(BUILDING.GeneralStore, h.s.playerClock(a).hour), false);
    assert.equal(h.storeOpen(h.s.playerMinutes(a)), false, 'publicOpen would close if it were fed A’s clock');

    // Ledger trail: training and nine hourly rest entries for A, and only B's training for B.
    assert.deepEqual(h.spent.filter((e) => e.id === 1).map((e) => e.reason), ['training', ...Array(hours).fill('rest')]);
    assert.deepEqual(h.spent.filter((e) => e.id === 2).map((e) => [e.reason, e.minutes]), [['training', TRAINING_MINUTES]]);
  });

  test('A travels; the journey alone carries A’s cooldown through expiry while B stays mid-cooldown', () => {
    const h = world();
    const world0 = h.s.worldClock().minutes;
    const a = h.join(1, 'town:Daggerfall/Gothway Garden');
    const b = h.join(2, 'town:Daggerfall/Gothway Garden');
    assert.equal(h.train(a).ok, true);
    assert.equal(h.train(b).ok, true);

    const go = h.act(a, 'travel.go', { to: 'town:Wayrest/Wayrest', options: { speed: 'cautious', lodging: 'camp' } });
    assert.equal(go.ok, true, go.error);
    assert.equal(a.rpg.location, 'town:Wayrest/Wayrest');
    const trip = a.rpg.travel.lastTrip.minutes;
    assert.ok(trip > COOLDOWN_AFTER_SESSION, `cross-bay journey (${trip} min) outlasts the cooldown`);

    assert.equal(h.cooldown(a).ok, true);
    assert.equal(h.cooldown(b).minutesLeft, COOLDOWN_AFTER_SESSION);
    assert.equal(h.s.worldClock().minutes, world0);
    assert.equal(h.s.playerMinutes(a) - h.s.playerMinutes(b), trip, 'the clocks differ by exactly the journey');
    assert.equal(h.storeOpen(), true);
    assert.equal(b.rpg.location, 'town:Daggerfall/Gothway Garden');
    const travel = h.spent.filter((e) => e.reason === 'travel');
    assert.deepEqual(travel.map((e) => [e.id, e.minutes]), [[1, trip]], 'one whole-journey entry, for the traveller only');
  });

  test('back-to-back training is A’s own business: each session pushes only A’s clock', () => {
    const h = world();
    const world0 = h.s.worldClock().minutes;
    const { a, b } = twoTrainees(h);
    // A loiters out the cooldown (loitering recovers nothing but still counts as personal time), then trains again.
    assert.equal(h.act(a, 'rest.start', { mode: 'loiter', hours: COOLDOWN_AFTER_SESSION / 60 }).ok, true);
    for (let i = 0; i < COOLDOWN_AFTER_SESSION / 60; i++) h.tick(1);
    assert.equal(h.train(a).ok, true, 'second session');
    assert.equal(h.cooldown(a).minutesLeft, COOLDOWN_AFTER_SESSION, 'a fresh cooldown on A’s clock');
    assert.equal(h.s.personalMinutes(a), 2 * TRAINING_MINUTES + COOLDOWN_AFTER_SESSION);
    assert.equal(h.s.personalMinutes(b), TRAINING_MINUTES);
    assert.equal(h.cooldown(b).minutesLeft, COOLDOWN_AFTER_SESSION);
    assert.equal(h.s.worldClock().minutes, world0);
  });

  test('shared time, by contrast, ages everyone’s private timers together and does move shop hours', () => {
    const h = world();
    const world0 = h.s.worldClock().minutes;
    const { a, b } = twoTrainees(h);
    h.setMinute(world0 + COOLDOWN_AFTER_SESSION - 1);
    assert.equal(h.cooldown(a).minutesLeft, 1);
    assert.equal(h.cooldown(b).minutesLeft, 1);
    h.setMinute(world0 + COOLDOWN_AFTER_SESSION); // 22:00 shared
    assert.equal(h.cooldown(a).ok, true);
    assert.equal(h.cooldown(b).ok, true);
    assert.equal(h.storeOpen(), true, '22:00: still open');
    h.setMinute(world0 + 10 * 60); // 23:00 shared
    assert.equal(h.storeOpen(), false, 'the shared clock, not anyone’s rest, closes the store');
    assert.equal(h.s.personalMinutes(a), h.s.personalMinutes(b), 'wall time adds nothing to personal ledgers');
  });

  test('the personal ledger and the expired timer survive a reconnect; the peer’s pending timer does too', () => {
    const h = world();
    const { a, b } = twoTrainees(h);
    h.s.spendTime(a, COOLDOWN_AFTER_SESSION, 'wait');
    assert.equal(h.cooldown(a).ok, true);
    const savedA = JSON.parse(JSON.stringify(a.rpg));
    const savedB = JSON.parse(JSON.stringify(b.rpg));
    h.runtime.leave(a);
    h.runtime.leave(b);
    h.runtime.ctx.players.delete(1);
    h.runtime.ctx.players.delete(2);
    const a2 = h.join(1, null, savedA);
    const b2 = h.join(2, null, savedB);
    assert.equal(h.s.personalMinutes(a2), TRAINING_MINUTES + COOLDOWN_AFTER_SESSION);
    assert.equal(h.cooldown(a2).ok, true);
    assert.equal(h.cooldown(b2).minutesLeft, COOLDOWN_AFTER_SESSION);
  });

  test('shop holiday and opening follow the shared date, not a customer’s privately rested date (Sun’s Rest)', () => {
    const h = world({ minute: minuteOn(199, 22) }); // 22:00 on 19 Sun's Height; Sun's Rest (shops shut) is day 200
    const a = h.join(1);
    const b = h.join(2);
    assert.equal(h.act(a, 'rest.start', { mode: 'loiter', hours: 4 }).ok, true);
    for (let i = 0; i < 4; i++) h.tick(1);
    assert.equal(h.s.playerClock(a).dayOfYear, 200, 'A has privately loitered into Sun’s Rest');
    assert.equal(h.s.holidayAt(h.s.playerMinutes(a), DAGGERFALL), 'suns-rest', 'discriminating: A’s own date is the holiday');
    // The shop price context (server/rpg/economy/ledger.js reads services.worldClock) and the door rules see day 199.
    const economy = createShopEconomy(h.runtime.ctx, { describe: () => null });
    const keeper = { location: 'town:Daggerfall/Gothway Garden', name: 'Keeper' };
    for (const p of [a, b]) {
      assert.equal(economy.context(p, keeper).holiday, null);
      assert.equal(h.s.holidayFor(p), null);
    }
    assert.equal(h.storeOpen(), true);
    // When the shared clock reaches Sun's Rest, everyone gets it at once.
    h.setMinute(minuteOn(200, 10));
    for (const p of [a, b]) assert.equal(economy.context(p, keeper).holiday, 'suns-rest');
    assert.equal(h.storeOpen(), false);
  });
});
