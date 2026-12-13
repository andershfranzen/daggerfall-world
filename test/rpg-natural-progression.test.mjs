// Isolate progression from the campaign's story-clock and combat fixtures.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCampaignDriver } from './support/campaign-driver.mjs';
import { createBard, earnLevelTen } from './support/natural-progression.mjs';
import { createFixtureWorld, discoverFeatures, localArena2, readPersisted, STRICT, tempDir } from './support/rpg-session.mjs';

const dataPath = localArena2();
const gate = { skip: !dataPath && !STRICT ? 'operator ARENA2 unavailable' : false, timeout: 180_000 };

test('installed Bard earns level 10 through conversation and loitering, then reloads', gate, async t => {
  assert.ok(dataPath, 'operator ARENA2 required');
  const temp = tempDir('dfw-bard-');
  const dbPath = join(temp.dir, 'world.db');
  const { features } = await discoverFeatures();
  const world = await createFixtureWorld({ dbPath, features, dataPath });
  t.after(() => { try { world.close(); } finally { temp.remove(); } });
  assert.deepEqual(world.installErrors, []);
  await world.ctx.services.quests.openingReady;
  const client = world.connect('bard', 'Aldora');
  createBard(client);
  const d = createCampaignDriver(world, client);
  // Fixture positioning only. No campaign clock advances or quest interactions required.
  await d.s.interiors.survey('town:Daggerfall/Gothway Garden');
  await d.go('interior:Daggerfall/Gothway Garden/1,2/13');
  t.diagnostic(earnLevelTen(world, client, await d.standByResident()));

  const earned = client.character.character;
  world.leave(client);
  const saved = readPersisted(dbPath, client.id).rpg.character;
  world.restart();
  const restored = world.connect('bard', 'Aldora');
  for (const key of ['level', 'skills', 'startingLevelUpSkillSum', 'currentLevelUpSkillSum', 'maxHealth', 'bonusPoints']) {
    assert.deepEqual(saved[key], earned[key], `saved ${key}`);
    assert.deepEqual(restored.character.character[key], earned[key], `restored ${key}`);
  }
  assert.equal(restored.events('levelUp').length, 0, 'no replay on restart');
});
