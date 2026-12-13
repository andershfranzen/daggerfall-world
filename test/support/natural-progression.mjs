// Earn the campaign's level gate using the installed Bard's two speech skills.
// After positioning, only player actions and elapsed runtime ticks drive advancement.
import assert from 'node:assert/strict';
import { CharacterDraft } from '../../client/gameplay/character/draft.js';
import { effectiveUses, usesForAdvancement } from '../../client/gameplay/character/rules.js';
import { DEFAULTS as atmosphere } from '../../server/rpg/atmosphere.js';
import { WEARY } from '../../server/rpg/npcs/talk.js';

export function createBard(client) {
  const draft = new CharacterDraft('Aldora');
  draft.race = 'Breton';
  draft.gender = 'Female';
  draft.chooseClass('Bard');
  draft.reflexes = 'Very High';
  client.must('character.roll', draft.rollRequest());
  draft.syncRoll(client.character.character.draft);
  draft.autoDistribute('attributes');
  draft.autoDistribute('skills');
  client.must('character.create', draft.createRequest());
  const ch = client.character.character;
  assert.equal(ch.level, 1);
  assert.equal(ch.career.source, 'cfg');
  for (const skill of ['Streetwise', 'Etiquette']) assert.ok(ch.career.primarySkills.includes(skill));
}

export function earnLevelTen(world, client, targetId) {
  const sheet = () => client.character.character;
  const before = sheet();
  assert.equal(before.level, 1);
  const gold = client.character.gold;
  const start = client.mark();
  let questions = 0, waits = 0, loiters = 0;

  function dialogue(verb, args = {}) {
    const mark = client.mark();
    client.must(verb, { targetId, ...args });
    const answer = client.since(mark, 'gameEvent').find(m => m.event.kind === 'dialogue')?.event;
    assert.equal(answer?.entityId, targetId, `missing reply to ${verb}`);
    return answer;
  }

  function practice(skill, tone) {
    const ch = sheet();
    const value = ch.skills[skill];
    const needed = usesForAdvancement(value, skill, ch.career.advancementMultiplier, ch.level);
    let session;
    const first = questions;
    // A six-hour check can also happen while waiting for an impatient resident.
    while (sheet().skills[skill] === value && effectiveUses(sheet().skillUses[skill], ch.reflexes) < needed) {
      if (!session) {
        session = dialogue('npc.talk').session;
        dialogue('npc.tone', { session, tone });
      }
      assert.ok(++questions - first <= 250, `no progress practising ${skill} at ${value}`);
      const reply = dialogue('npc.topic', { session, topic: questions % 2 ? 'rumours' : 'news' });
      if (reply.text.includes(WEARY)) {
        client.must('npc.leave');
        session = undefined;
        world.tick(301_000); // five-minute refusal cooldown, then start a new conversation
        waits++;
      }
    }
    if (session) client.must('npc.leave');
  }

  while (sheet().level < 10) {
    const mark = client.mark();
    assert.ok(++loiters <= 85, 'Bard did not reach level 10');
    practice('Streetwise', 'blunt');
    practice('Etiquette', 'polite');
    client.must('rest.start', { mode: 'loiter', hours: 6 });
    world.tick(6 * atmosphere.restSecondsPerHour * 1000);
    const wait = client.since(mark, 'gameEvent').find(m => m.event.kind === 'rest' && m.event.state === 'done');
    assert.equal(wait?.event.mode, 'loiter');
    assert.equal(wait.event.hoursDone, 6);
    // Keep game events and the final snapshot, dropping thousands of superseded views.
    const latest = client.state;
    const batch = client.messages.splice(mark);
    client.messages.push(...batch.filter(m => m.type !== 'rpg' && m.event?.kind !== 'dialogue'), latest);
  }

  const after = sheet();
  const events = client.since(start, 'gameEvent').map(m => m.event);
  const levels = events.filter(e => e.kind === 'levelUp');
  assert.deepEqual(levels.map(e => e.level), [2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(after.level, 10);
  assert.equal(after.maxHealth, before.maxHealth + levels.reduce((sum, e) => sum + e.hitPoints, 0));
  assert.equal(after.bonusPoints, before.bonusPoints + levels.reduce((sum, e) => sum + e.bonusPoints, 0));
  assert.equal(client.character.gold, gold);
  const gains = after.currentLevelUpSkillSum - before.currentLevelUpSkillSum;
  const speech = ['Streetwise', 'Etiquette'];
  for (const skill of speech) {
    const raised = events.filter(e => e.kind === 'skillRaised' && e.skill === skill);
    assert.ok(raised.length > 0);
    assert.equal(after.skills[skill], before.skills[skill] + raised.length);
  }
  assert.equal(gains, speech.reduce((sum, skill) => sum + after.skills[skill] - before.skills[skill], 0));
  assert.ok(gains >= 122, 'level 10 requires at least 122 counted skill increases');
  return `Bard 1 → 10, ${gains} speech skill gains, ${questions} questions, ${waits} cooldowns, ${loiters} six-hour loiters`;
}
