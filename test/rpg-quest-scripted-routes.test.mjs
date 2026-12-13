// Fixed routes for installed objectives that depend on order, resources, or time.
// Uses the same synthetic region and interaction stand-ins as the offer routes.
// The fixture also supplies purse, spellCast events and elapsed minutes. It never
// writes a quest flag, grants a quest item, or changes the chosen offer.
import { SCRIPTED as routes, NO_AWARD } from './support/quest-route-data.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installedArena2, installedCatalog } from './support/quest-offers.mjs';
import { openRoute, replayAfterEnd, MIN_MS } from './support/quest-objective-routes.mjs';

const dataPath = installedArena2();
const gate = { skip: !dataPath && process.env.RPG_INTEGRATION_STRICT !== '1' && 'ARENA2 unavailable' };
const catalog = dataPath && installedCatalog(dataPath);
const expenses = { A0C00Y11: 20, A0C01Y09: 20, C0C00Y10: 20, Q0C20Y02: 1000 };

async function play(id, steps, playerId = 'p1') {
  const run = openRoute({ catalog, dataPath, entry: catalog.quests.get(id), playerId });
  assert.ifError(run.error);
  const { w, uid, ended } = run;
  const { p, rt } = w;
  const q = p.rpg.quests.active.find(i => i.uid === uid);
  assert.ok(q, 'accepted quest in journal');
  const budget = expenses[id] ?? 0;
  p.rpg.gold += budget;
  const settle = async (minutes = 0) => {
    w.advance(minutes * MIN_MS);
    await new Promise(resolve => setImmediate(resolve));
    w.advance(0);
  };
  const act = (verb, args) => {
    const result = w.act(verb, args);
    assert.ok(result.ok, verb + ' ' + result.error);
  };
  const go = async location => {
    assert.ok(location);
    if (p.rpg.location !== location) {
      act('test.walk', { to: location });
      await settle();
    }
  };
  const entity = (field, key) => [...rt.entities.values()].find(e => e._quest?.uid === uid && e._quest[field] === key && !e.dead);
  const interact = async (verb, target) => {
    assert.ok(target, 'missing ' + verb + ' target');
    await go(target.location);
    p.x = target.x; p.z = target.z + 1;
    act(verb, { targetId: target.id });
  };
  const status = () => Object.keys(q.tasks).filter(k => q.tasks[k].t).join(' ') + ' ' + q.status + ' ' + (q.prompt?.id ?? '');
  await settle();
  for (const step of steps.split(' ')) {
    const [, op, n] = /^([a-z]+)(\d*)$/.exec(step);
    const key = '.' + n.padStart(2, '0');
    try {
      assert.equal(q.status, 'active');
      if (op === 'wait') await settle(+n);
      else if (op === 'yes' || op === 'no') act('quest.answer', { uid, yes: op === 'yes' });
      else if (op === 'cast') rt.ctx.emit('spellCast', { player: p, spell: { id: 'std:' + n } });
      else if (op === 'audience') {
        // The small region has no royal court. Supply an individual of the
        // declared faction, using the same home-NPC talk event as npcs.js.
        const faction = q.people['p.00'].individual;
        assert.equal(faction, 380);
        const ruler = { id: 'npc:fixture:ruler', kind: 'npc', faction, individual: true, location: 'interior:palace', x: 1, z: 1 };
        rt.entities.set(ruler.id, ruler);
        await interact('test.talk', ruler);
      }
      else if (op === 'giver') await interact('test.talk', w.giver);
      else if (op === 'visit') {
        const pl = q.places['l' + key];
        await go(pl.interior ?? pl.location);
      } else if (op === 'hunt') {
        for (let i = 0; i < 180 && q.foes['f.00'].kills < +n && q.status === 'active'; i++) {
          const e = entity('foe', 'f.00');
          if (e) await interact('test.slay', e);
          else await settle(10);
        }
        assert.ok(q.foes['f.00'].kills >= +n, 'only ' + q.foes['f.00'].kills + ' kills');
      } else if (op === 'talk') await interact('test.talk', entity('person', 'p' + key));
      else if (op === 'take') await interact('quest.click', entity('item', 'i' + key));
      else if (op === 'kill' || op === 'wound') await interact(op === 'kill' ? 'test.slay' : 'test.wound', entity('foe', 'f' + key));
      else if (op === 'use' || op === 'drop') act('quest.' + op, { uid, item: 'i' + key });
      else assert.fail(step);
      await settle();
    } catch (e) { throw new Error(step + ' ' + status() + ' ' + e.message, { cause: e }); }
  }
  // These three scripts have no give-pc opcode, even after the objective.
  // Quest.cs records failure in that case. Prove the actual branch fired,
  // and do not manufacture a win or faction bonus in the fixture.
  const finalTask = NO_AWARD[id];
  if (finalTask) {
    assert.ok(q.tasks[finalTask].t);
    assert.ok(!catalog.quests.get(id).def.tasks.some(t => t.actions.some(a => ['givePc', 'givePcNothing'].includes(a.name))));
  }
  assert.equal(q.status, finalTask ? 'failed' : 'success', status());
  assert.deepEqual(ended.map(e => e.kind), [finalTask ? 'questFailed' : 'questComplete']);
  const paid = w.events('questReward').filter(e => e.uid === uid).reduce((sum, e) => sum + e.gold, 0);
  assert.equal(p.rpg.gold, paid);
  const replay = await replayAfterEnd({ ...run, catalog, dataPath });
  assert.deepEqual(replay.errors, []);
  for (const key of ['goldDelta', 'extraRewards', 'extraEnds', 'reloadedGoldDelta', 'reloadedRewards']) assert.equal(replay[key], 0, key);
  assert.equal(replay.doneEntries, 1);
  assert.equal(replay.reloadedDoneEntries, 1);
  assert.ok(!replay.activeAgain && !replay.reloadedActive && replay.answerRefused);
}
for (const [id, steps] of Object.entries(routes)) test(id + ' scripted route and restart', gate, () => play(id, steps, id === 'K0C00Y03' ? 'p3' : 'p1'));
