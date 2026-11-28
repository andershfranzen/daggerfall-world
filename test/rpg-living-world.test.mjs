// Multi-region Iliac Bay Living World & Persistent Follower tests:
//   - Backward compatibility with Gothway Garden pilot residents & caravan-iliac-north.
//   - Deterministic 24-hour schedules for all 18+ residents across 7 towns & 5 regions.
//   - Deterministic multi-stop progress for all 4 cross-region caravan routes.
//   - Enhanced living.status & living.caravan (Iliac-wide summaries + { region } filtering).
//   - Multi-region follower recruiting, affinity gating, homeTown dismissal, and SQLite persistence.
//   - Client coopWorldView multi-region filtering & Living World pill bar metadata.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { createFixtureWorld, tempDir } from './support/rpg-session.mjs';
import { install as installCharacter } from '../server/rpg/character.js';
import { install as installInventory } from '../server/rpg/inventory.js';
import { install as installCalendar } from '../server/rpg/calendar.js';
import * as livingWorldMod from '../server/rpg/living-world.js';
import {
  LIVING_REGIONS,
  SCHEDULED_RESIDENTS,
  CARAVAN_ROUTES,
  PILOT_TOWN,
  normalizeRegionKey,
  extractRegionFromLocation,
} from '../server/rpg/living-world-data.js';
import { coopWorldView, LIVING_REGION_PILLS } from '../client/gameplay/coop-world.js';

const LIVING_FEATURES = [
  { name: 'character', install: installCharacter },
  { name: 'inventory', install: installInventory },
  { name: 'calendar', install: installCalendar },
  { name: livingWorldMod.name, install: livingWorldMod.install },
];

async function makeWorld(t, opts = {}) {
  const tmp = tempDir('dfw-living-');
  const dbPath = `${tmp.dir}/world.db`;
  const world = await createFixtureWorld({ dbPath, features: LIVING_FEATURES, ...opts });
  t.after(() => {
    try { world.close(); } finally { tmp.remove(); }
  });
  return { world, dbPath };
}

describe('Living World Multi-Region Catalog & Deterministic Schedules', () => {
  test('preserves 100% backward compatibility with Gothway Garden residents and caravan-iliac-north', () => {
    assert.equal(PILOT_TOWN, 'town:Daggerfall/Gothway Garden');
    assert.equal(livingWorldMod.PILOT_TOWN, PILOT_TOWN);

    assert.deepEqual(
      SCHEDULED_RESIDENTS.slice(0, 3).map((r) => r.id),
      ['res-maren-vell', 'res-aldric-thorne', 'res-lyra-ashford'],
    );
    assert.equal(SCHEDULED_RESIDENTS[0].recruitable, false);
    assert.equal(SCHEDULED_RESIDENTS[1].recruitable, true);
    assert.equal(SCHEDULED_RESIDENTS[1].hireGold, 50);
    assert.equal(SCHEDULED_RESIDENTS[2].recruitable, true);
    assert.equal(SCHEDULED_RESIDENTS[2].minAffinity, 10);

    const north = CARAVAN_ROUTES[0];
    assert.equal(north.id, 'caravan-iliac-north');
    assert.equal(north.merchantId, 'caravan-actor-brennan');
    assert.equal(north.guardId, 'caravan-actor-kestrel');
    assert.equal(north.legMinutes, 60);
    assert.equal(north.stops[0].location, PILOT_TOWN);
    assert.deepEqual(north.goods, ['spices', 'timber', 'iron-ingots']);
  });

  test('provides at least 18 scheduled residents across 6+ towns and 5 Iliac Bay regions with gap-free 24h schedules', () => {
    assert.ok(SCHEDULED_RESIDENTS.length >= 18, `expected >= 18 residents, got ${SCHEDULED_RESIDENTS.length}`);

    const ids = new Set(SCHEDULED_RESIDENTS.map((r) => r.id));
    assert.equal(ids.size, SCHEDULED_RESIDENTS.length, 'resident IDs must be unique');

    const towns = new Set(SCHEDULED_RESIDENTS.map((r) => r.homeTown));
    assert.ok(towns.size >= 6, `expected >= 6 distinct towns, got ${towns.size}`);

    const regions = new Set(SCHEDULED_RESIDENTS.map((r) => r.region));
    for (const expected of ['Daggerfall', 'Wayrest', 'Sentinel', 'Orsinium', 'Anticlere']) {
      assert.ok(regions.has(expected), `missing expected region ${expected}`);
    }

    // Verify deterministic 24-hour coverage for every resident.
    for (const res of SCHEDULED_RESIDENTS) {
      const seenLabels = new Set();
      const seenPlaces = new Set();
      for (let h = 0; h < 24; h++) {
        const covered = res.schedule.filter((s) => h >= s.startHour && h < s.endHour);
        assert.equal(covered.length, 1, `${res.id} hour ${h} must match exactly 1 schedule slot`);
        const a = livingWorldMod.residentScheduleAt(res, h);
        const b = livingWorldMod.residentScheduleAt(res, h + 24);
        assert.deepEqual(a, b, `${res.id} schedule must be deterministic modulo 24h`);
        assert.equal(a.region, res.region);
        assert.equal(a.town, res.town);
        seenLabels.add(a.label);
        seenPlaces.add(a.location);
      }
      assert.ok(
        seenLabels.size >= 2 || seenPlaces.size >= 2,
        `${res.id} must move between at least 2 daily spots`,
      );
    }
  });

  test('provides 4+ deterministic cross-region trade caravan routes with named crew, stops, and cargo', () => {
    assert.ok(CARAVAN_ROUTES.length >= 4, `expected >= 4 caravan routes, got ${CARAVAN_ROUTES.length}`);
    const ids = new Set(CARAVAN_ROUTES.map((c) => c.id));
    assert.equal(ids.size, CARAVAN_ROUTES.length);

    for (const route of CARAVAN_ROUTES) {
      assert.ok(route.merchantName && route.guardName, `${route.id} needs named wain-master and guard`);
      assert.ok(route.stops.length >= 3, `${route.id} needs at least 3 regional stops`);
      assert.ok(route.goods.length >= 3, `${route.id} needs cargo manifest`);

      const atStart = livingWorldMod.caravanStateAt(route, 0);
      const atMid = livingWorldMod.caravanStateAt(route, Math.floor(route.legMinutes / 2));
      const atNext = livingWorldMod.caravanStateAt(route, route.legMinutes);
      const wrapped = livingWorldMod.caravanStateAt(route, route.legMinutes * route.stops.length);

      assert.equal(atStart.progress, 0);
      assert.ok(atMid.progress > 0 && atMid.progress < 1);
      assert.notEqual(atStart.location, atNext.location);
      assert.equal(atStart.nextLocation, atNext.location);
      assert.equal(atStart.location, wrapped.location, 'route wraps cleanly after full cycle');
      assert.deepEqual(atStart.actors, atNext.actors, 'named crew stays stable across stops');
    }

    // Verify all 5 Iliac Bay regions are served by at least one caravan route.
    for (const reg of LIVING_REGIONS) {
      const serving = CARAVAN_ROUTES.filter((r) => r.regions.includes(reg.id));
      assert.ok(serving.length >= 1, `region ${reg.id} must be served by at least 1 caravan`);
    }
  });

  test('normalizes region keys and extracts regions from town/interior locations', () => {
    assert.equal(normalizeRegionKey('All Bay'), null);
    assert.equal(normalizeRegionKey('all'), null);
    assert.equal(normalizeRegionKey('Daggerfall'), 'Daggerfall');
    assert.equal(normalizeRegionKey('Orsinium Area'), 'Orsinium');
    assert.equal(normalizeRegionKey('Lainlyn'), 'Anticlere');
    assert.equal(extractRegionFromLocation('town:Wayrest/Wayrest'), 'Wayrest');
    assert.equal(extractRegionFromLocation('interior:Sentinel/Sentinel/1,0/2'), 'Sentinel');
    assert.equal(extractRegionFromLocation('town:Orsinium Area/Orsinium'), 'Orsinium');
    assert.equal(extractRegionFromLocation('town:Lainlyn/Lainlyn'), 'Anticlere');
  });
});

describe('Living World Runtime Actions, Region Filtering & Cross-Region Followers', () => {
  test('living.status returns Iliac-wide regional summary plus local residents/caravans and supports { region } filter', async (t) => {
    const { world } = await makeWorld(t);
    const p = world.connect('acct-lw-status', 'Caelia');

    // Unfiltered Iliac-wide status from Gothway Garden (Daggerfall).
    p.must('living.status', {});
    const allEv = p.events('livingWorld').at(-1);
    assert.equal(allEv.currentRegion, 'Daggerfall');
    assert.equal(allEv.activeRegion, 'all');
    assert.equal(allEv.totalResidents, SCHEDULED_RESIDENTS.length);
    assert.equal(allEv.totalCaravans, CARAVAN_ROUTES.length);
    assert.ok(allEv.activeTownCount >= 6);
    assert.equal(allEv.residents.length, SCHEDULED_RESIDENTS.length);
    assert.equal(allEv.caravans.length, CARAVAN_ROUTES.length);
    assert.equal(allEv.regions.length, LIVING_REGIONS.length);
    assert.ok(allEv.localResidents.every((r) => r.region === 'Daggerfall'));
    assert.equal(allEv.localResidents.length, 7);

    // Filter by Sentinel.
    p.must('living.status', { region: 'Sentinel' });
    const sentEv = p.events('livingWorld').at(-1);
    assert.equal(sentEv.activeRegion, 'Sentinel');
    assert.equal(sentEv.residents.length, 3);
    assert.ok(sentEv.residents.every((r) => r.region === 'Sentinel'));
    assert.ok(sentEv.caravans.some((c) => c.id === 'caravan-bay-ferry'));
    assert.equal(sentEv.totalResidents, SCHEDULED_RESIDENTS.length, 'Iliac-wide totals remain intact when filtered');

    // Filter by Orsinium Area alias.
    p.must('living.status', { region: 'Orsinium Area' });
    const orcEv = p.events('livingWorld').at(-1);
    assert.equal(orcEv.activeRegion, 'Orsinium');
    assert.equal(orcEv.residents.length, 2);
    assert.ok(orcEv.caravans.some((c) => c.id === 'caravan-iron-convoy'));

    // Filter living.caravan by region and verify persistence.
    p.must('living.caravan', { region: 'Wayrest' });
    const carEv = p.events('livingCaravan').at(-1);
    assert.equal(carEv.region, 'Wayrest');
    assert.ok(carEv.caravans.length >= 2);
    assert.ok(carEv.caravans.every((c) => c.regions.includes('Wayrest')));
  });

  test('recruits multi-region companions with affinity/gold checks, dismisses to homeTown, and survives restart', async (t) => {
    const { world } = await makeWorld(t);
    const p = world.connect('acct-lw-rec', 'Valen');
    p.player.rpg.gold = 1000;

    // Non-recruitable resident rejection references their actual homeTown.
    const badRecruit = p.act('follower.recruit', { residentId: 'res-grom-gro-khash' });
    assert.equal(badRecruit.ok, false);

    // Sentinel Redguard Sword-Singer requires 15 affinity & 150g.
    assert.equal(p.act('follower.recruit', { residentId: 'res-zaynab-al-hamra' }).ok, false, 'blocked below 15 affinity');
    p.must('living.talk', { residentId: 'res-zaynab-al-hamra' }); // +5
    p.must('living.gift', { residentId: 'res-zaynab-al-hamra', gold: 50 }); // +10 -> 15
    p.must('follower.recruit', { residentId: 'res-zaynab-al-hamra' });
    assert.equal(p.character.livingWorld.follower.residentId, 'res-zaynab-al-hamra');
    assert.equal(p.character.livingWorld.follower.region, 'Sentinel');
    assert.equal(p.character.livingWorld.follower.homeTown, 'town:Sentinel/Sentinel');
    assert.equal(p.character.livingWorld.follower.active, true);

    // Dismissing returns Zaynab to Sentinel, NOT Gothway Garden.
    p.must('follower.dismiss', {});
    assert.equal(p.character.livingWorld.follower.active, false);
    assert.equal(p.character.livingWorld.follower.location, 'town:Sentinel/Sentinel');

    // Now recruit Elara Fenn (Wayrest Archer, minAffinity 5, 110g).
    p.must('living.talk', { residentId: 'res-elara-fenn' }); // +5
    p.must('follower.recruit', { residentId: 'res-elara-fenn' });
    assert.equal(p.character.livingWorld.follower.name, 'Elara Fenn');
    assert.equal(p.character.livingWorld.follower.region, 'Wayrest');

    // Follow across doors into Wayrest interior, then survive SQLite restart.
    world.ctx.emit('locationChanged', { player: p.player, from: PILOT_TOWN, to: 'interior:Wayrest/Wayrest/1,0/4' });
    assert.equal(p.player.rpg.livingWorld.follower.location, 'interior:Wayrest/Wayrest/1,0/4');

    world.restart();
    const p2 = world.connect('acct-lw-rec', 'Valen');
    assert.equal(p2.character.livingWorld.follower.residentId, 'res-elara-fenn');
    assert.equal(p2.character.livingWorld.follower.active, true);
    assert.ok(p2.character.livingWorld.relationships['res-zaynab-al-hamra'].affinity >= 15);
  });

  test('client coopWorldView exposes region pills and filters residents & caravans cleanly', async (t) => {
    const { world } = await makeWorld(t);
    const p = world.connect('acct-lw-view', 'Sera');
    p.must('living.status', {});
    const fullStatus = p.events('livingWorld').at(-1);

    assert.deepEqual(
      LIVING_REGION_PILLS.map((x) => x.label),
      ['All Bay', 'Daggerfall', 'Wayrest', 'Sentinel', 'Orsinium', 'Anticlere'],
    );

    const allView = coopWorldView({ character: p.character }, { livingWorld: fullStatus });
    assert.equal(allView.living.filteredResidents.length, SCHEDULED_RESIDENTS.length);
    assert.equal(allView.living.filteredCaravans.length, CARAVAN_ROUTES.length);

    const sentinelView = coopWorldView({ character: p.character }, { livingWorld: fullStatus, livingRegion: 'Sentinel' });
    assert.equal(sentinelView.living.filteredResidents.length, 3);
    assert.ok(sentinelView.living.filteredResidents.every((r) => r.region === 'Sentinel'));
    assert.equal(sentinelView.living.filteredCaravans.length, 1);
    assert.equal(sentinelView.living.filteredCaravans[0].id, 'caravan-bay-ferry');

    const anticlereView = coopWorldView({ character: p.character }, { livingWorld: fullStatus, livingRegion: 'Anticlere' });
    assert.equal(anticlereView.living.filteredResidents.length, 2);
    assert.ok(anticlereView.living.filteredResidents.some((r) => r.town === 'Lainlyn'));
  });
});
