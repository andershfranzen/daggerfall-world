// A fresh account on the production server. The only control channel is the socket.
// Read-only scene and collision queries serve as a map. All motion comes from input frames.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CharacterDraft } from '../../client/gameplay/character/draft.js';
import { OPENING_DUNGEON } from '../../server/rpg/campaign/sites.js';
import { accountSession, LiveClient, localArena2, startLiveWorld, tempDir } from './rpg-session.mjs';
import { walkingRoute } from './walking-route.mjs';
import { dungeonRoute } from './dungeon-route.mjs';

const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const bearing = (a, b) => Math.atan2(b.x - a.x, a.z - b.z);

export async function playNaturalOpening(t, {
  username = 'Aldora', career = 'Warrior', reflexes = 'Average', acceptTutorial = false,
  town = 'town:Daggerfall/Gothway Garden', log = (line) => t.diagnostic(line),
} = {}) {
  const arena2Dir = localArena2();
  assert.ok(arena2Dir, 'installed ARENA2 required');
  const temp = tempDir('dfw-natural-');
  let world, client, jar;
  t.after(async () => {
    try { await client?.close(); } finally {
      try { await world?.close(); } finally { temp.remove(); }
    }
  });
  const wodPath = join(temp.dir, 'empty-mods');
  mkdirSync(wodPath);
  world = await startLiveWorld({ dir: temp.dir, arena2Dir, wodPath });
  const services = world.server.runtime.ctx.services;
  await services.quests.openingReady;
  // The returned getters and actions follow the latest connection after a login.
  async function reconnect() {
    await client?.close();
    jar = await accountSession(world.base, username, undefined, client ? '/api/login' : '/api/register');
    assert.ok(jar.cookie, 'account login ' + jar.status);
    const socket = new LiveClient(world.port, { cookie: jar.cookie, origin: world.base });
    client = socket;
    await client.opened;
    client.ws.on('message', () => {
      const m = socket.messages.at(-1);
      if (m?.type === 'gameEvent' && m.event.kind === 'teleport') socket.send({ type: 'arrived' });
    });
    client.send({ type: 'join', name: jar.user.username, account: true, arrival: true });
    client.welcome = await client.next(m => m.type === 'welcome', 'welcome', 20_000);
    client.send({ type: 'arrived' });
    await client.next(m => m.type === 'rpg' && !!m.character, 'first snapshot', 20_000);
    await tick();
    return client;
  }
  const location = () => client.state.character.location;
  const self = m => m.type === 'state' && m.location === location() && m.players.find(p => p.id === client.welcome.id);
  function position() {
    const m = client.messages.findLast(self);
    assert.ok(m, 'no position for ' + location());
    return self(m);
  }
  async function tick(n = 1) {
    for (let i = 0; i < n; i++) {
      client.cursor = client.messages.length;
      await client.next(self, 'player position', 20_000);
    }
  }
  async function act(verb, args = {}) {
    for (let i = 0; ; i++) {
      const r = await client.act(verb, args);
      if (r.ok) return r;
      if (i >= 80 || !/loading|moment|wait|catch your breath/i.test(r.error)) assert.fail(verb + ' rejected: ' + r.error);
      await delay(250);
    }
  }
  const input = (yaw, forward = 0, run = false) => client.send({ type: 'input', forward, strafe: 0, yaw, run });
  async function walk(path) {
    for (const wp of path) {
      let best = Infinity, stale = 0;
      for (;;) {
        const p = position();
        const d = distance(p, wp);
        assert.ok(client.state.character.character.health > 0, 'defeated at ' + JSON.stringify(p));
        // Use the ordinary starting kit, through the same inventory action as the browser.
        const { character, inventory } = client.state.character;
        if (character.health <= character.maxHealth * 0.55) {
          const potion = inventory.find(it => it.template === 'potion-of-healing');
          if (potion) {
            await act('inventory.use', { itemId: potion.id });
            log('Used a starter healing potion at ' + character.health + ' HP');
          }
        }
        if (d < 0.22 && !(p.y < wp.y - 1)) break;
        if (d < best - 0.01) { best = d; stale = 0; }
        else if (++stale > 5) {
          input(p.yaw);
          log('blocked at ' + JSON.stringify(p) + ' aiming for ' + JSON.stringify(wp));
          return false;
        }
        input(bearing(p, wp), Math.min(1, d / 0.40), d > 0.65);
        await tick();
      }
    }
    input(position().yaw);
    return true;
  }
  async function approach(target, reach = 2) {
    const loc = location();
    await services.collision.whenSettled(loc);
    await tick();
    const col = services.collision.instanceWorld(loc);
    const indoors = /^(dungeon|interior):/.test(loc);
    for (let i = 0; i < 4; i++) {
      const { x, y, z } = position();
      const from = { x, y: y ?? col.standHeight(x, z), z };
      const near = Math.max(0.1, reach - 0.25);
      const path = walkingRoute(col, from, target, near, indoors)
        ?? dungeonRoute(col, from, target, { reach: near, step: 0.25, budget: 20000 }).path;
      assert.ok(path, 'route in ' + loc + ' from ' + JSON.stringify(from) + ' to ' + JSON.stringify(target));
      if (await walk(path)) {
        input(bearing(position(), target));
        await tick();
        if (distance(position(), target) <= reach) return;
      }
    }
    assert.fail('could not walk to ' + JSON.stringify(target));
  }
  async function travel(to) {
    await act('travel.go', { to, options: { speed: 'cautious', lodging: 'camp', ship: false } });
    await client.stateWhere(m => m.character.location === to, 'arrival at ' + to);
    client.send({ type: 'arrived' });
    await tick();
    const days = client.state.character.travel.lastTrip.days;
    log('Arrived in ' + to + ' after ' + days + (days === 1 ? ' day' : ' days') + ' on the road');
  }
  await reconnect();
  const draft = new CharacterDraft(username);
  draft.race = 'Breton';
  draft.gender = 'Female';
  draft.chooseClass(career);
  draft.reflexes = reflexes;
  await act('character.roll', draft.rollRequest());
  const rolled = await client.stateWhere(m => m.character.character.draft, 'new roll');
  draft.syncRoll(rolled.character.character.draft);
  draft.autoDistribute('attributes');
  draft.autoDistribute('skills');
  await act('character.create', draft.createRequest());
  const start = await client.stateWhere(m => m.character.location === OPENING_DUNGEON, 'opening room');
  await tick();
  const portal = services.portals.into(OPENING_DUNGEON);
  assert.equal(start.character.character.level, 1);
  assert.equal(start.character.character.career.source, 'cfg');
  assert.ok(distance(position(), portal.meta.newCharacterStart) < 0.5);
  const tutor = start.character.quests.active.find(q => q.name === '_TUTOR__');
  assert.ok(start.character.quests.active.some(q => q.name === '_BRISIEN'));
  assert.equal(tutor?.prompt?.id, 1010, 'tutorial offered');
  await act('quest.answer', { uid: tutor.uid, yes: acceptTutorial });
  log('Created level 1 ' + career + ' at the starting marker with ' + start.character.character.health + ' HP');
  const scene = await services.interiors.scene(OPENING_DUNGEON);
  for (const [door, waypoints] of ROUTE) {
    for (const [x, y, z] of waypoints) {
      if (!await walk([{ x, y, z }])) await approach({ x, y, z }, 0.45);
    }
    if (!door) break;
    const d = scene.mechanisms.find(m => m.id === door);
    input(bearing(position(), d));
    // Monsters can also open a door. Using it again would close it.
    if (!services.dungeonLocks.isOpen(OPENING_DUNGEON, door)) await act('dungeon.use', { id: door });
    assert.ok(services.dungeonLocks.isOpen(OPENING_DUNGEON, door), 'door opened ' + door);
    log('Opened ' + door + ' at ' + position().y + ' m with ' + client.state.character.character.health + ' HP');
    await delay(800); // Allow the door leaf to swing clear.
  }
  // Only count the dungeon state stream, before the exit or any fast travel.
  const positions = client.messages.map(self).filter(Boolean);
  const metres = positions.slice(1).reduce((sum, p, i) => sum + distance(positions[i], p), 0);
  assert.ok(metres > 300, 'walked through the dungeon');
  log('Covered ' + Math.round(metres) + ' m in ' + positions.length + ' server snapshots');
  const journal = client.state.character.quests;
  assert.ok(!journal.active.some(q => q.name === 'S0000999'), 'campaign waits for the exit');
  if (acceptTutorial) {
    // Leave the timed question unanswered so the exit lesson has to queue behind it.
    assert.equal(journal.active.find(q => q.uid === tutor.uid)?.prompt?.id, 1013, 'second lesson during the walk');
    log('Reached the exit with tutorial prompt 1013 still open');
  }
  await act('portal.leave');
  await client.stateWhere(m => m.character.location === portal.from, 'exit to the wilderness');
  assert.ok(client.state.character.quests.active.some(q => q.name === 'S0000999'));
  assert.ok(!client.messages.some(m => m.event?.kind === 'defeat'), 'no resurrection shortcut');
  log('Left Privateer’s Hold with ' + client.state.character.character.health + ' HP and started S0000999');
  if (town) await travel(town);
  return { world, get client() { return client; }, get jar() { return jar; }, reconnect, approach, act, position, tick, travel };
}

// Steering landmarks in the installed Privateer's Hold, grouped by the next door to open.
// [x, floor, z] are turns along the stair route identified by DungeonExplorer.between().
// No coordinates are sent to the server. An obstructed leg is replanned from the last snapshot.
const ROUTE = [
  ['0,0:11579', [[13.75, 0, -25.3], [14.25, 0, -20.8], [21.25, 0, -19.3]]],
  ['0,0:23911', [[23.25, 0, -18.8], [25.75, 0, -18.3], [26.25, 0, -17.8], [26.25, 0, -16.3],
    [17.25, 6.4, -15.8], [17.25, 6.4, -11.8], [18.75, 6.4, -10.8], [46.75, 6.4, -10.8],
    [46.75, 6.4, -40.3], [43.75, 6.4, -40.8], [25.75, 6.4, -40.8], [23.75, 6.4, -39.3],
    [23.25, 6.4, -35.3], [21.25, 6.4, -24.8], [16.25, 6.4, -21.3], [5.75, 6.4, -21.3], [4.25, 6.4, -19.8],
    [4.25, 12.8, -3.8], [5.25, 12.8, -3.3]]],
  ['0,0:11903', [[6.75, 12.8, -3.3], [9.75, 12.8, -11.3]]],
  ['0,0:19449', [[9.75, 12.8, -13.3], [22.25, 12.8, -35.3], [23.25, 12.8, -35.8], [25.75, 12.8, -35.8], [36.75, 12.8, -35.3]]],
  ['1,0:11147', [[44.75, 12.8, -35.3], [49.75, 12.8, -35.3]]],
  ['1,0:9715', [[52.25, 12.8, -35.3], [53.25, 12.8, -34.8], [56.25, 12.8, -30.3], [58.75, 12.8, -29.8],
    [64.75, 12.8, -29.8], [65.75, 12.8, -30.8], [66.25, 12.8, -32.3], [65.25, 12.8, -33.8],
    [61.25, 15.29, -34.3], [57.25, 19.2, -34.3], [55.25, 19.2, -32.8], [53.25, 32, -16.3], [52.75, 32, -16.3]]],
  ['0,0:18576', [[49.75, 32, -15.8], [46.75, 33.25, -10.3], [46.75, 35.2, -4.8], [35.75, 38.4, -4.3],
    [32.25, 38.4, -4.3], [17.25, 38.4, -19.3], [24.75, 38.4, -26.8]]],
  [null, [[26.25, 38.4, -25.3], [27.25, 38.4, -12.3]]],
];
