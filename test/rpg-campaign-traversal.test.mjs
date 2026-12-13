// Connected installed-data route. Each ending begins with a cold load of the same earned Totem save.
// Movement and damage are staged. The runtime simulates elapsed time and processes player waits.
import { DEFAULTS as atmosphere } from '../server/rpg/atmosphere.js';
import { MANTELLAN } from '../client/world/interiors/dungeonAccess.js';
import assert from 'node:assert/strict';
import { existsSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { OPENING_DUNGEON } from '../server/rpg/campaign/sites.js';
import { createCampaignDriver } from './support/campaign-driver.mjs';
import { createBard, earnLevelTen } from './support/natural-progression.mjs';
import { createFixtureWorld, discoverFeatures, localArena2, readPersisted, STRICT, tempDir } from './support/rpg-session.mjs';

const dataPath = (process.env.ARENA2_DIR && existsSync(join(process.env.ARENA2_DIR, 'S0000999.QBN')) ? process.env.ARENA2_DIR : null) ?? localArena2();
const gate = { skip: !dataPath && !STRICT ? 'operator ARENA2 unavailable' : false, timeout: 600_000 };
// The seven court episodes S0000999 starts once each audience, level and standing gate passes.
const COURT_EPISODES = ['S0000001', 'S0000002', 'S0000003', 'S0000004', 'S0000005', 'S0000006', 'S0000007'];

const storyNames = (rpg) => [...rpg.quests.active, ...rpg.quests.done].map((q) => q.name).filter((n) => /^(S0000|_TUTOR__|_BRISIEN)/.test(n));

test('installed campaign from creation through all seven Totem recipients and endings', gate, async t => {
  const temp = tempDir('dfw-campaign-walk-');
  const dbPath = join(temp.dir, 'world.db');
  // Drive public time from the same monotonic clock as every other fixture
  // system. Keep the production rate and never write a personal ledger.
  const features = (await discoverFeatures()).features.map(f => f.name !== 'atmosphere' ? f : {
    ...f, install: ctx => f.install(ctx, { epochMs: 0, wallNow: ctx.now }),
  });
  const world = await createFixtureWorld({ dbPath, features, dataPath });
  let closed = false;
  t.after(() => { try { if (!closed) world.close(); } finally { temp.remove(); } });
  assert.deepEqual(world.installErrors, []);
  await world.ctx.services.quests.openingReady;
  const client = world.connect('campaign-walk', 'Aldora');
  createBard(client);
  const d = createCampaignDriver(world, client);
  const { p, s, quests, find, requireQuest: q, go, run, accept, audience, person, waitMinutes, waitClock, take, kill, mechanism } = d;
  let waitedHours = 0;
  async function loiter(minutes) {
    // Fixture travel to the inn. The calendar service decides which waits
    // are permitted and advances every quest and cooldown an hour at a time.
    await s.interiors.survey('town:Daggerfall/Gothway Garden');
    await go('interior:Daggerfall/Gothway Garden/1,2/13');
    for (let left = Math.ceil(minutes / 60); left > 0;) {
      const hours = Math.min(left, atmosphere.maxRestHours);
      const mark = client.mark();
      client.must('rest.start', { mode: 'loiter', hours });
      world.tick(hours * atmosphere.restSecondsPerHour * 1000);
      const done = client.since(mark, 'gameEvent').find(m => m.event.kind === 'rest' && m.event.state === 'done');
      assert.equal(done?.event.mode, 'loiter');
      assert.equal(done.event.hoursDone, hours);
      left -= hours;
      waitedHours += hours;
      world.tick(1100); // Quest updates can run before the last loiter hour is charged.
    }
  }
  async function waitAtInn(n, key) {
    const clock = q(n).clocks[key];
    assert.ok(clock.running);
    await loiter(clock.endAt - s.playerMinutes(p));
    assert.ok(!find(n)?.clocks[key].running, `clock ${n} ${key} expired`);
  }

  assert.equal(p.rpg.location, OPENING_DUNGEON);
  assert.deepEqual(storyNames(p.rpg).sort(), ['_BRISIEN', '_TUTOR__']);
  accept('_TUTOR__');
  for (const key of ['s.03', 's.04', 's.06', 's.05', 's.07', 's.08']) {
    waitClock('_TUTOR__', key);
    accept('_TUTOR__');
  }
  const door = s.portals.into(OPENING_DUNGEON).entrances[0].enter;
  Object.assign(p, { x: door.x, z: door.z });
  p.rpg.portal.footY = s.collision.instanceWorld(OPENING_DUNGEON).heightAt(door.x, door.z, door.y);
  client.must('portal.leave');
  q(999);
  accept('_TUTOR__');
  await go('town:Daggerfall/Daggerfall');
  accept('_TUTOR__');
  await waitAtInn('_TUTOR__', 's.12');
  accept('_TUTOR__');
  await waitAtInn('_TUTOR__', 's.13');
  assert.ok(!find('_TUTOR__'));
  await waitAtInn('_BRISIEN', 's.00');
  await person('_BRISIEN', 'p.00');
  assert.equal(quests().globals[31], true);

  t.diagnostic(earnLevelTen(world, client, await d.standByResident()));
  run();
  for (const [faction, n] of [[393, 2], [365, 5], [392, 6]]) {
    await audience(faction);
    accept(n, false);
  }
  await audience(394);
  accept(4);
  await audience(305);
  await audience(394);
  assert.equal(quests().globals[23], true, 'Morgiah wedding lead');
  await waitAtInn(4, 's.01');
  await go('town:Daggerfall/Gothway Garden');
  await loiter(1440);
  await kill(21, 'f.00');
  await audience(305);
  accept(21);
  await kill(21, 'f.01');
  await audience(305);
  assert.equal(quests().globals[33], true, 'Lich’s Soul');

  await audience(500);
  accept(7);
  await kill(7, 'f.00');
  await audience(500);
  await audience(366);
  accept(12);
  await person(12, 'p.02');
  await waitAtInn(12, 's.04');
  await person(12, 'p.01');
  assert.equal(q(12).items['i.02'].held, true);
  await audience(366);
  await audience(366);
  accept(20);
  await audience(357);
  await take(20, 'i.00');
  await audience(366);
  assert.equal(quests().globals[29], true, 'Emperor’s letter returned');

  await audience(382);
  accept(1);
  await take(1, 'i.00');
  await audience(382);
  assert.ok(s.reputation(p, 354) > 0, 'earned the Underking invitation');
  await audience(363);
  accept(3);
  await take(3, 'i.00');
  await audience(363);
  await waitAtInn(18, 's.06');
  waitMinutes(5);
  await audience(357);
  await kill(18, 'f.00');
  await audience(363);
  await waitAtInn(22, 's.00');
  await audience(363);
  assert.ok(q(22).items['i.00'].held);
  await mechanism(false);
  assert.equal(quests().globals[43], true, 'shrine used with dust');
  await take(15, 'i.00');
  client.must('quest.use', { uid: q(15).uid, item: 'i.00' });
  await audience(303);
  assert.equal(quests().globals[0], true, 'Lysandus avenged');
  await waitAtInn(8, 's.00');
  await person(8, 'p.00');
  accept(8);
  await take(8, 'i.01');
  waitMinutes(5);
  await go('town:Daggerfall/Daggerfall');
  await loiter(8 * 1440);
  t.diagnostic(`Waited ${waitedHours} story hours through rest.start`);
  assert.ok(q(8).items['i.04'].held);
  assert.ok(q(8).items['i.01'].held);
  for (const episode of COURT_EPISODES) assert.ok(storyNames(p.rpg).includes(episode), episode);
  t.diagnostic('reached Totem on a fresh game ' + storyNames(p.rpg).join(' '));
  // Save with the Totem activated but uncommitted. Copy only after SQLite has closed.
  const uid = q(8).uid;
  const before = structuredClone(quests().globals);
  const clock = world.clock.now();
  world.leave(client);
  assert.deepEqual(readPersisted(dbPath, client.id).rpg.quests.globals, before);
  world.close();
  closed = true;

  // [recipient, authored individual or placed resource, receipt, handover message, ending flag, movie]
  const routes = [
    ['Gothryd', 364, 1, 1053, 11, 14],
    ['King of Worms', 305, 2, 1054, 12, 6],
    ['Gortwog', 357, 3, 1052, 13, 8],
    ['Akorithi', 380, 4, 1050, 14, 9],
    ['Underking', 'p.05', 6, 1055, 16, 15],
    ['Eadwyre', 390, 7, 1051, 17, 7],
    ['Brisienna', 'p.00', 8, 1056, 18, 10],
  ];
  for (const [name, target, receipt, message, ending, movie] of routes) {
    await t.test(name, async () => {
      const file = join(temp.dir, 'branch-' + receipt + '.db');
      copyFileSync(dbPath, file);
      const branch = await createFixtureWorld({ dbPath: file, features, dataPath });
      try {
        // Resume at the save instant before the character joins the cold world.
        branch.clock.advance(clock - branch.clock.now());
        await branch.ctx.services.quests.openingReady;
        const c = branch.connect('campaign-walk', 'Aldora');
        const b = createCampaignDriver(branch, c);
        assert.equal(c.character.character.level, 10);
        assert.equal(b.requireQuest(8).uid, uid);
        assert.deepEqual(b.quests().globals, before);
        assert.equal(c.events('questVideo').length, 0);
        const flags = index => routes.map(r => r[index]).filter(i => b.quests().globals[i]);
        assert.deepEqual(flags(2), []);
        assert.deepEqual(flags(4), []);
        assert.equal(b.requireQuest(8).items['i.01'].held, true);
        if (typeof target === 'number') await b.audience(target);
        else await b.person(8, target);
        assert.equal(b.requireQuest(8).items['i.01'].held, false);
        assert.deepEqual(flags(2), [receipt]);
        assert.ok(!b.find(16), 'Nulfaga must be asked after delivery');
        await b.go('town:Daggerfall/Daggerfall');
        assert.equal(c.events('questMessage').filter(e => e.id === message && e.uid === uid).length, 1);
        await b.s.interiors.prepareQuestTransfer();
        await b.audience(303);
        await b.until(() => b.p.rpg.location === MANTELLAN.dungeon, 'Nulfaga transfer');
        const crux = b.requireQuest(16);
        assert.equal(crux.startedBy, uid);
        assert.equal(b.p.rpg.mantellan.stage, 'inside');
        assert.deepEqual(flags(4), []);
        assert.ok(!b.quests().globals[36]);
        await b.mechanism(true);
        assert.equal(b.p.rpg.location, MANTELLAN.returnDungeon);
        assert.equal(b.quests().globals[36], true);
        b.waitMinutes(5);
        assert.deepEqual(flags(4), [ending]);
        assert.deepEqual(flags(2), [receipt]);
        assert.deepEqual(c.events('questVideo').filter(e => e.uid === crux.uid).map(e => e.video), [3, movie]);
        assert.ok(!b.find(8) && !b.find(16));
        const finished = b.quests().done.map(q => q.uid);
        assert.equal(new Set(finished).size, finished.length);
        assert.ok(finished.includes(uid) && finished.includes(crux.uid));
        assert.deepEqual(Object.keys(b.quests().campaignRewards ?? {}), []);
        const inventory = JSON.stringify(b.p.rpg.inventory);
        const gold = b.p.rpg.gold;
        branch.leave(c);
        const saved = readPersisted(file, c.id).rpg;
        assert.equal(saved.quests.globals[ending], true);
        branch.restart();
        const restored = branch.connect('campaign-walk', 'Aldora');
        branch.tick(1100);
        const after = restored.character;
        assert.deepEqual(after.quests.globals, saved.quests.globals);
        assert.equal(JSON.stringify(after.inventory), inventory);
        assert.equal(after.gold, gold);
        assert.ok(!after.quests.active.some(q => q.uid === uid || q.uid === crux.uid));
        assert.equal(restored.events('questVideo').length, 0, 'no replay on restart');
        t.diagnostic(`${name}  receipt ${receipt}  ending ${ending}  video ${movie}  restart verified`);
      } finally {
        branch.close();
      }
    });
  }
});
