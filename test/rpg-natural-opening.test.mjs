import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localArena2, STRICT, readPersisted } from './support/rpg-session.mjs';
import { playNaturalOpening } from './support/natural-opening.mjs';

const gate = process.env.RPG_NATURAL !== '1' ? 'set RPG_NATURAL=1 for the real-time walk'
  : !localArena2() && !STRICT ? 'operator ARENA2 unavailable' : false;

test('[asset][live] level one through Privateer’s Hold and on to Lady Brisienna', {
  skip: gate, timeout: 10 * 60_000,
}, async t => {
  // The letter takes 7–14 in-game days after leaving the Hold. The long journey to
  // Anticlere gives the courier time to arrive through normal personal travel time.
  const town = 'town:Anticlere/Anticlere';
  const { world, client, act, approach, tick, travel, reconnect } = await playNaturalOpening(t, {
    town, career: 'Bard', reflexes: 'Very High',
  });
  assert.equal(client.state.character.location, town);
  const contact = () => client.state.character.quests.active.find(q => q.name === '_BRISIEN');
  assert.ok(contact().items['i.00'].held, 'invitation delivered');
  assert.ok(!client.state.character.quests.globals[31], 'meeting still pending');
  const uid = contact().uid;
  const before = client.messages.length;
  await act('quest.use', { uid, item: 'i.00' });
  assert.ok(client.messages.slice(before).some(m => m.event?.kind === 'questMessage' && m.event.uid === uid),
    'reading the invitation displays the letter');
  const place = contact().places['l.01'];
  t.diagnostic('Read the invitation to ' + place.label + ' in ' + place.location);
  await travel(place.location);

  const s = world.server.runtime.ctx.services;
  await s.interiors.survey(place.location);
  const tavern = s.portals.into(place.interior);
  assert.equal(tavern.meta.buildingType, 15);
  const { x, z } = tavern.entrances[0].exit;
  await approach({ x, z }, 1.2);
  await act('portal.use', { portalId: tavern.id });
  await client.stateWhere(m => m.character.location === tavern.to, 'tavern');
  const lady = () => client.state.entities.find(e => e.kind === 'npc' && e.faction === 352);
  for (let i = 0; i < 15 && !lady(); i++) await tick();
  assert.ok(lady(), 'Lady Brisienna present');
  await approach(lady(), 2.4);
  await act('npc.talk', { targetId: lady().id });
  await client.stateWhere(m => m.character.quests.globals[31], 'meeting recorded');
  assert.equal(readPersisted(world.dbPath, client.welcome.id).rpg.quests.globals[31], true);
  const back = await reconnect();
  assert.equal(back.state.character.location, tavern.to);
  assert.equal(back.state.character.quests.globals[31], true);
  t.diagnostic('Met Lady Brisienna at ' + place.label + ' and verified the meeting after login');
});

test('[asset][live] missing Lady Brisienna twice delivers the warning and ends the contact', {
  skip: gate, timeout: 10 * 60_000,
}, async t => {
  const away = 'town:Anticlere/Anticlere';
  const remote = 'town:Wayrest/Wayrest';
  const game = await playNaturalOpening(t, { town: away, username: 'Catrina' });
  const { act, travel, reconnect } = game;
  const journal = () => game.client.state.character.quests;
  const contact = () => journal().active.find(q => q.name === '_BRISIEN');
  const uid = contact().uid;
  const town = contact().places['l.01'].location;
  // Travel normally until the next milestone. A new clock starts on delivery,
  // so a single long journey cannot stand in for all three courier visits.
  async function journeyUntil(reached) {
    for (let i = 0; i < 6 && !reached(); i++) {
      await travel(game.client.state.character.location === away ? remote : away);
    }
    assert.ok(reached(), 'expected courier milestone');
    assert.ok(!journal().globals[31], 'no meeting');
  }
  for (const [item, id] of [['i.00', 1020], ['i.01', 1021], ['i.02', 1022]]) {
    await journeyUntil(() => contact()?.items[item].held);
    const q = contact();
    assert.equal(q.uid, uid);
    assert.equal(q.items[item].usedMessage, id);
    assert.equal(q.places['l.01'].location, town);
    const mark = game.client.messages.length;
    await act('quest.use', { uid, item });
    const text = game.client.messages.slice(mark).find(m => m.event?.kind === 'questMessage' && m.event.uid === uid);
    assert.ok(text?.event.text.length > 50, 'letter ' + id + ' is readable');
    t.diagnostic('Read courier letter ' + id);
  }
  assert.ok(contact().people['p.00'].hidden, 'the contact has left');
  await journeyUntil(() => !contact());
  assert.equal(journal().done.filter(q => q.uid === uid).length, 1);
  assert.ok(!game.client.messages.some(m => m.event?.kind === 'defeat'));
  await reconnect();
  assert.ok(!contact());
  assert.ok(!journal().globals[31]);
  assert.equal(journal().done.filter(q => q.uid === uid).length, 1);
  assert.ok(journal().active.some(q => q.name === 'S0000999'), 'main quest is still active');
  t.diagnostic('Expired invitation stayed closed on login, backbone still active');
});

test('[asset][live] accepted tutorial survives the Hold exit and reconnect, then finishes in Daggerfall', {
  skip: gate, timeout: 10 * 60_000,
}, async t => {
  const game = await playNaturalOpening(t, { username: 'Lenora', acceptTutorial: true, town: null });
  const { act, travel, reconnect } = game;
  const journal = () => game.client.state.character.quests;
  const active = name => journal().active.find(q => q.name === name);
  const tutor = () => active('_TUTOR__');
  const uid = tutor().uid;
  const campaign = active('S0000999').uid;
  const messages = id => game.client.messages.filter(m =>
    m.event?.kind === 'questMessage' && m.event.uid === uid && m.event.id === id);
  const answer = async id => {
    assert.equal(tutor()?.uid, uid, 'same active tutorial before answering ' + id);
    assert.equal(tutor().prompt?.id, id);
    await act('quest.answer', { uid, yes: true });
  };

  assert.equal(messages(1012).length, 1, 'movement lesson');
  assert.equal(messages(1040).length, 1, 'exit lesson');
  assert.equal(tutor().prompt.id, 1013, 'exit does not overwrite the unanswered lesson');
  const saved = readPersisted(game.world.dbPath, game.client.welcome.id).rpg;
  const pending = saved.quests.active.find(q => q.uid === uid);
  assert.equal(pending.prompt.id, 1013);
  assert.equal(saved.quests.active.find(q => q.name === 'S0000999')?.uid, campaign);
  assert.deepEqual(pending.promptQueue.map(p => p.id), [1041], 'travel lesson saved behind 1013');
  await reconnect();
  assert.equal(game.client.state.character.location, saved.location);
  assert.equal(active('S0000999').uid, campaign);
  await answer(1013);
  assert.match(tutor().prompt.text, /Travel Map/);
  await answer(1041);
  t.diagnostic('Resumed 1013 after login and accepted the queued travel prompt 1041');

  const city = 'town:Daggerfall/Daggerfall';
  await travel(city);
  assert.equal(messages(1045).length, 1, 'city lesson');
  await answer(1046);
  // Each leg takes a little over one day. Both timers must elapse before
  // the original travel deadline, which keeps running after reaching the city.
  await travel('town:Daggerfall/Whiteton');
  await answer(1050);
  await travel(city);
  assert.equal(messages(1045).length, 1, 'no repeat lesson when returning to the city');
  assert.equal(messages(1055).length, 1, 'tutorial completion');
  assert.equal(messages(1056).length, 1, 'closing message');
  await reconnect();
  assert.ok(!tutor());
  assert.equal(journal().done.filter(q => q.uid === uid).length, 1);
  assert.ok(active('S0000977'), 'follow-up started');
  assert.equal(active('S0000999').uid, campaign);
  t.diagnostic('Tutorial closed once, S0000977 and the original campaign persisted after login');
});
