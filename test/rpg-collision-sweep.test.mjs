import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CollisionWorld, openPlaneWorld } from '../client/gameplay/collision/world.js';
import { createCollision } from '../server/rpg/collision.js';

test('a sloping triangle clipped at both slab planes retains all five footprint edges', () => {
  // y = (x + 2z) / 4. The standing slab cuts off two corners of the triangle,
  // leaving the pentagon (3,0), (4,0), (0.8,3.2), (0,3.6), (0,1.5).
  const world = new CollisionWorld({ positions: new Float32Array([0, 0, 0, 4, 1, 0, 0, 2, 4]) });
  const radius = 0.1;
  for (const [x, z] of [[3.5, 0], [2, 2], [0.4, 3.4], [0, 2], [1, 1]]) {
    assert.ok(Math.abs(world.penetration(x, z, 0, radius) - radius) < 1e-12, `edge at ${x},${z}`);
  }
  assert.equal(world.penetration(1, 0.5, 0, radius), 0, 'below the lower cut');
  assert.equal(world.penetration(0.1, 3.8, 0, radius), 0, 'above the upper cut');
  assert.equal(world.fits(2, 1, 0, { height: 0.8, step: 0.2, r: radius }), true, 'low stance clears the slope');
  assert.equal(world.fits(2, 1, 0, { r: radius }), false, 'the next standing query still hits it');
});

test('server mount overrides do not change shared walking modifiers or repeat area notices', async () => {
  const location = 'town:Test/Test';
  const modifiers = Object.freeze({ baseSpeed: 4, encumbrance: 0.5 });
  const notices = [];
  const ctx = {
    players: new Map(), services: { locomotionMods: () => modifiers },
    location: () => location, notify: (p, event) => notices.push(event),
    onJoin() {}, onLeave() {}, onTick() {},
  };
  const { stepPlayer, service } = createCollision(ctx, { fixtures: { [location]: openPlaneWorld() } });
  await service.whenSettled(location);
  const player = { x: 0, z: 0, rpg: {} };
  const input = { forward: 1, crouch: true };
  assert.equal(stepPlayer(player, input, 0.25, 8).z, -1, 'mounted speed with encumbrance, no crouching');
  assert.equal(stepPlayer(player, input, 0.25).z, -0.25, 'walking speed with encumbrance and crouching');
  assert.deepEqual(notices.map(e => e.status), ['ready']);
});
