// An opt-in real-time walk, including character creation and the opening dungeon.
// We read the job board, building hours and proposed destination to plan the trip.
// All character actions go through the account's WebSocket.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { playNaturalOpening } from './support/natural-opening.mjs';
import { localArena2, STRICT } from './support/rpg-session.mjs';

const gate = process.env.RPG_NATURAL !== '1' ? 'set RPG_NATURAL=1 for the real-time walk'
  : !localArena2() && !STRICT ? 'operator ARENA2 unavailable' : false;

test('[asset][live] A0C00Y14 from level one to delivery, payment and re-login', {
  skip: gate, timeout: 10 * 60_000,
}, async t => {
  const game = await playNaturalOpening(t, { log: console.log });
  const { world, act, approach, position, tick, reconnect } = game;
  const { services, players } = world.server.runtime.ctx;
  const current = () => game.client.state.character;
  const town = current().location;
  const doorFor = dest => services.portals.at(town).find(d => d.to === dest);
  const open = door => door && !services.buildingAccess.lockedReason(players.get(game.client.welcome.id), door);
  const events = (kind, uid) => game.client.messages.filter(m => m.event?.kind === kind &&
    (uid === undefined || m.event.uid === uid)).map(m => m.event);
  async function loginAgain() {
    assert.equal(events('defeat').length, 0, 'survived without resurrection');
    await reconnect();
  }
  async function enter(door) {
    console.log('Walking to ' + door.label + ' in ' + town);
    const { x, z } = door.entrances[0].exit;
    await approach({ x, z }, 1.2);
    await act('portal.use', { portalId: door.id });
    await game.client.stateWhere(m => m.character.location === door.to, 'enter ' + door.label);
    await tick();
  }
  async function leave(door) {
    const { inner, enter } = door.entrances[0];
    await approach({ ...inner, y: enter.y }, 2);
    await act('portal.leave');
    await game.client.stateWhere(m => m.character.location === town, 'back outside');
    await tick();
  }

  await services.interiors.survey(town);
  const arrival = position();
  const dist = door => Math.hypot(door.entrances[0].exit.x - arrival.x, door.entrances[0].exit.z - arrival.z);
  const jobs = await services.npcs.workAt(town, game.client.welcome.id);
  const [tavern] = jobs.filter(j => j.group === 'Commoners').map(j => doorFor(j.interior))
    .filter(d => open(d) && d.meta.buildingType === 15).sort((a, b) => dist(a) - dist(b));
  assert.ok(tavern, 'open tavern with Commoners work in ' + town);
  await enter(tavern);
  const findGiver = m => m.entities.find(e => e.questGiver && e.questGroup === 'Commoners');
  const giver = findGiver(await game.client.stateWhere(findGiver, 'commoner'));
  await approach(giver, 3.5);
  await act('npc.talk', { targetId: giver.id });

  // Keep the whole offer pool. A residence unlocks for its quest owner
  // on acceptance, so check the real door policy after the job starts.
  let dest, uid;
  for (let n = 1; n <= 500; n++) {
    const c = game.client;
    c.cursor = c.messages.length;
    await act('quest.request', { targetId: giver.id });
    const { offerId } = (await c.next(m => m.event?.kind === 'questOffer', 'job offer')).event;
    if (offerId.startsWith('A0C00Y14-')) {
      const offer = players.get(c.welcome.id).rpg.quests.offer;
      assert.equal(offer.id, offerId);
      const { places, people } = offer.inst;
      dest = doorFor(places[people['p.01'].place]?.interior);
      if (dest && dest.to !== tavern.to) {
        uid = offerId;
        console.log('Accepted A0C00Y14 from ' + giver.name + ' on draw ' + n);
        await act('quest.accept', { offerId });
        break;
      }
    }
    await act('quest.refuse', { offerId });
    await delay(240); // two actions per draw, below the normal ten actions per second
  }
  assert.ok(uid, 'no cross-town delivery in 500 draws');
  const quest = m => m.character.quests.active.find(q => q.uid === uid);
  const q = quest(await game.client.stateWhere(quest, 'accepted delivery'));
  assert.ok([17, 18, 19, 20].includes(dest.meta.buildingType), 'a marked residence for the recipient');
  assert.equal(dest.meta.hasQuestMarker, true);
  assert.ok(open(dest), 'the accepted quest allows entry to its residence');
  const carried = Object.keys(q.items).filter(k => q.items[k].held);
  assert.equal(carried.length, 1, 'received one parcel');
  const [parcel] = carried;
  const gold = current().gold;
  const paid = q.items['i.08'].gold;
  assert.ok(paid >= 30 && paid <= 75, 'delivery reward in the QBN range');
  await loginAgain();
  const restored = quest(game.client.state);
  assert.ok(restored.items[parcel].held);
  assert.equal(restored.places[restored.people['p.01'].place].interior, dest.to);
  assert.equal(current().gold, gold);
  console.log('Reconnected carrying ' + q.items[parcel].name + ' and ' + gold + ' gold');
  await leave(tavern);
  await enter(dest);
  const recipient = m => m.entities.find(e => e.quest && e.kind === 'npc' && e.name === q.people['p.01'].name);
  const npc = recipient(await game.client.stateWhere(recipient, 'delivery recipient'));
  await approach(npc, 3.5);
  assert.equal(current().gold, gold, 'entering the room did not pay');
  await act('npc.talk', { targetId: npc.id });
  await game.client.stateWhere(m => quest(m)?.items[parcel].handedOver, 'parcel handover');
  assert.equal(quest(game.client.state).items[parcel].held, false);
  assert.equal(current().gold, gold + paid);
  console.log('Delivered to ' + npc.name + ' for ' + paid + ' gold');
  if (recipient(game.client.state)) await act('npc.talk', { targetId: npc.id });
  await act('rest.start', { mode: 'loiter', hours: 1 });
  const done = m => m.character.quests.done.filter(i => i.uid === uid);
  await game.client.stateWhere(m => done(m).length, 'delivery journal');
  await tick();
  assert.deepEqual(events('questReward', uid).map(e => e.gold).filter(Boolean), [paid]);
  assert.deepEqual(events('questEnd', uid).map(e => e.result), ['success']);
  assert.equal(current().gold, gold + paid);
  await loginAgain();
  assert.deepEqual(done(game.client.state).map(i => i.result), ['success']);
  assert.ok(!quest(game.client.state));
  assert.equal(current().gold, gold + paid);
  assert.equal(events('questReward', uid).length, 0);
  assert.equal(events('questEnd', uid).length, 0);
  console.log('A0C00Y14 success, one payment and one journal entry after re-login');
});
