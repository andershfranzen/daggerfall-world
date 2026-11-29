// Regression: the character creator must not redraw on unrelated private-record ticks.
// Windows desktop players saw the creator reset every few seconds while building a custom class:
// survival.lastMinutes advances every 5 s for an uncreated character, and the shell redrew any panel
// whose whole state.character JSON changed (client/gameplay/api.js watchKey), which scrolled the
// step back to the top and closed open controls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { watchKey } from '../client/gameplay/api.js';
import { install } from '../client/gameplay/character.js';
import { createFixtureWorld, discoverFeatures, tempDir } from './support/rpg-session.mjs';

function installPanel(state) {
  const panels = new Map();
  const api = {
    state,
    panel: null,
    files: null,
    registerPanel: (id, title, render, opts = {}) => panels.set(id, { id, title, render, watch: opts.watch ?? 'character' }),
    on() {},
    emit() {},
    openPanel() {},
    act: () => true,
  };
  install(api);
  return panels.get('character');
}

test('the character panel ignores survival ticks but follows the creation record', () => {
  const rpg = (over = {}) => ({
    location: 'town:Daggerfall/Gothway Garden',
    survival: { lastMinutes: 1 },
    character: { name: 'Guest', created: false, draft: null, ...over },
  });
  const panel = installPanel({ character: rpg() });
  assert.ok(panel, 'character panel registered');

  const before = watchKey(panel, { character: rpg() });
  const tick = { character: { ...rpg(), survival: { lastMinutes: 2 } } };
  assert.equal(watchKey(panel, tick), before, 'a survival tick does not redraw the creator');

  const rolled = { character: rpg({ draft: { className: 'Spellsword', rolls: 1 } }) };
  assert.notEqual(watchKey(panel, rolled), before, 'a new server roll still redraws');
  const made = { character: rpg({ created: true }) };
  assert.notEqual(watchKey(panel, made), before, 'finishing creation still redraws');
});

test('a real uncreated character produces no creator redraws across server ticks', async () => {
  const t = tempDir('dfw-cc-redraw-');
  const { features } = await discoverFeatures();
  const world = await createFixtureWorld({ dbPath: join(t.dir, 'world.db'), features });
  try {
    const client = world.connect(1, 'creator');
    assert.equal(client.character?.character?.created, false);
    const panel = installPanel({ character: client.character });
    const shellDefault = { watch: 'character' };
    const first = watchKey(panel, { character: client.character });
    const firstWhole = watchKey(shellDefault, { character: client.character });
    let wholeChanged = false;
    for (let i = 0; i < 48; i++) { // 12 s of server time
      world.tick(250);
      assert.equal(watchKey(panel, { character: client.character }), first, `redraw at t=${(i + 1) / 4}s`);
      wholeChanged ||= watchKey(shellDefault, { character: client.character }) !== firstWhole;
    }
    // Guards the premise: the whole record does tick, so the narrower watch is what prevents redraws.
    assert.ok(wholeChanged, 'the private record ticks during creation');
  } finally {
    world.close();
    t.remove();
  }
});
