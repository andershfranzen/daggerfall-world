// Combat feedback (client/gameplay/combatFeedback.js) against the event shapes server/rpg/combat.js emits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { install, popupFor, plateFor, bearingFrom, weightOf } from '../client/gameplay/combatFeedback.js';
import { createGameplayApi } from '../client/gameplay/api.js';
import { clipsForEvent, CLIP } from '../client/gameplay/atmosphere/playlists.js';

const ME = 'p1';
const hit = { kind: 'hit', playerId: ME, entityId: 'monster-3', damage: 4, hp: 6, maxHp: 10, source: 'weapon' };

test('own hits show the server amount over the struck monster; kills, backstabs and spells read differently', () => {
  assert.deepEqual(popupFor(hit, ME), { at: 'monster-3', text: '4', cls: 'hit', label: null, scale: weightOf(4, 10), mark: 'hit' });
  assert.deepEqual([popupFor({ ...hit, hp: 0 }, ME).cls, popupFor({ ...hit, hp: 0 }, ME).label, popupFor({ ...hit, hp: 0 }, ME).mark], ['kill', 'Slain', 'kill']);
  assert.deepEqual([popupFor({ ...hit, backstab: true }, ME).cls, popupFor({ ...hit, backstab: true }, ME).label], ['backstab', 'Backstab']);
  assert.equal(popupFor({ ...hit, backstab: true, hp: -2 }, ME).cls, 'kill', 'a killing backstab reads as a kill');
  assert.equal(popupFor({ ...hit, source: 'magic' }, ME).cls, 'magic');
  assert.equal(popupFor({ ...hit, damage: 0 }, ME), null);
});

test('number size follows the blow against the monster health, and works without maxHp', () => {
  assert.ok(weightOf(1, 40) < weightOf(10, 40) && weightOf(10, 40) < weightOf(40, 40));
  assert.equal(weightOf(40, 40), 1.9);
  assert.equal(weightOf(400, 40), 1.9);
  assert.ok(weightOf(3, undefined) > 1);
});

test('own misses, ineffective strikes and absorbed blows read as words, not numbers', () => {
  assert.deepEqual(popupFor({ kind: 'miss', playerId: ME, entityId: 'monster-3' }, ME), { at: 'monster-3', text: 'Miss', cls: 'miss' });
  assert.equal(popupFor({ kind: 'ineffective', entityId: 'monster-3', text: 'x' }, ME).cls, 'noeffect');
  const absorbed = popupFor({ kind: 'monsterAttack', entityId: 'monster-3', targetId: ME, hit: true, damage: 0, absorbed: true }, ME);
  assert.deepEqual([absorbed.text, absorbed.cls, absorbed.from], ['Absorbed', 'absorbed', 'monster-3']);
});

test('damage taken floats on the viewer and remembers the attacker for the side marker', () => {
  assert.deepEqual(popupFor({ kind: 'monsterAttack', entityId: 'monster-3', targetId: ME, hit: true, damage: 2 }, ME),
    { at: null, text: '-2', cls: 'hurt', from: 'monster-3' });
  assert.equal(popupFor({ kind: 'monsterAttack', entityId: 'monster-3', targetId: ME, hit: false, damage: 0 }, ME).cls, 'evade');
  assert.deepEqual(popupFor({ kind: 'hurt', damage: 5, cause: 'fall' }, ME), { at: null, text: '-5', cls: 'hurt', label: 'Fall' });
  assert.equal(popupFor({ kind: 'hurt', damage: 5, cause: 'other' }, ME).label, null);
  assert.equal(popupFor({ kind: 'hurt', damage: 0, cause: 'spell' }, ME), null);
  assert.deepEqual(popupFor({ kind: 'heal', amount: 7 }, ME), { at: null, text: '+7', cls: 'heal' });
  assert.equal(popupFor({ kind: 'heal', amount: 0 }, ME), null);
});

test("other fights stay private: another player's hits, misses and monster attacks show nothing", () => {
  assert.equal(popupFor({ kind: 'hit', playerId: 'p2', entityId: 'monster-3', damage: 9, hp: 1 }, ME), null);
  assert.equal(popupFor({ kind: 'hit', playerId: null, attackerId: 'monster-4', entityId: 'monster-3', damage: 9, hp: 1 }, ME), null);
  assert.equal(popupFor({ kind: 'miss', playerId: 'p2', entityId: 'monster-3' }, ME), null);
  assert.equal(popupFor({ kind: 'monsterAttack', entityId: 'monster-3', targetId: 'p2', hit: true, damage: 5 }, ME), null);
  assert.equal(popupFor({ kind: 'swing', playerId: ME }, ME), null);
  assert.equal(popupFor({ kind: 'hit', playerId: ME, damage: 3 }, null), null);
});

test('the plate follows the monster you fight, drains from server hp, and ignores fights that are not yours', () => {
  let plate = plateFor(null, hit, ME);
  assert.deepEqual(plate, { id: 'monster-3', hp: 6, maxHp: 10, before: 10, slain: false }, 'before: the bar drains from the health it had');
  assert.equal(plateFor(plate, { kind: 'hit', playerId: 'p2', entityId: 'monster-9', damage: 3, hp: 2, maxHp: 9 }, ME), plate, 'someone else\'s fight');
  plate = plateFor(plate, { kind: 'hit', playerId: 'p2', entityId: 'monster-3', damage: 3, hp: 3, maxHp: 10 }, ME);
  assert.equal(plate.hp, 3, 'help from another player still drains the bar');
  plate = plateFor(plate, { ...hit, damage: 5, hp: -2 }, ME);
  assert.deepEqual([plate.hp, plate.slain], [0, true]);
  const bitten = plateFor(null, { kind: 'monsterAttack', entityId: 'monster-7', targetId: ME, hit: true, damage: 2 }, ME);
  assert.deepEqual(bitten, { id: 'monster-7', hp: null, maxHp: null });
  assert.equal(plateFor(null, { kind: 'monsterAttack', entityId: 'monster-7', targetId: 'p2', hit: true, damage: 2 }, ME), null);
  assert.equal(plateFor(null, { kind: 'miss', playerId: 'p2', entityId: 'monster-7' }, ME), null);
  const held = plateFor(null, hit, ME);
  assert.equal(plateFor(held, { kind: 'monsterAttack', entityId: 'monster-7', targetId: ME, hit: true, damage: 2 }, ME).id, 'monster-3',
    'a second monster biting you does not steal the plate from the one you are hitting');
  assert.equal(plateFor(held, { kind: 'miss', playerId: ME, entityId: 'monster-7' }, ME).id, 'monster-7', 'swinging at another does');
});

test('bearing: ahead is 0, right is positive, behind is ±π (yaw 0 looks toward -z)', () => {
  const cam = { x: 0, z: 0, yaw: 0 };
  assert.equal(bearingFrom(cam, 0, -3), 0);
  assert.ok(Math.abs(bearingFrom(cam, 3, 0) - Math.PI / 2) < 1e-9);
  assert.ok(Math.abs(Math.abs(bearingFrom(cam, 0, 3)) - Math.PI) < 1e-9);
  assert.ok(Math.abs(bearingFrom({ ...cam, yaw: Math.PI / 2 }, 3, 0)) < 1e-9);
  assert.equal(bearingFrom(cam, undefined, 0), null);
});

test('shield and parry labels and classic clips follow the outcome, never the gear of the viewer', () => {
  const miss = { kind: 'miss', playerId: 7, entityId: 'monster-1', defense: 'parry' };
  const attack = { kind: 'monsterAttack', targetId: 7, entityId: 'monster-1', hit: false, damage: 0, defense: 'block' };
  assert.deepEqual(popupFor(miss, '7'), { at: 'monster-1', text: 'Parried', cls: 'parry' });
  assert.deepEqual(popupFor(attack, '7'), { at: null, text: 'Blocked', cls: 'block' });
  for (const event of [miss, attack]) {
    assert.equal(popupFor(event, 8), null);
    assert.deepEqual(clipsForEvent(event, { selfId: 7, rand: () => 0 }), [{ clip: CLIP.Parry1, self: true }]);
    assert.deepEqual(clipsForEvent(event, { selfId: 8 }), []);
  }
  assert.equal(popupFor({ ...attack, defense: undefined }, 7).text, 'Missed you');
  assert.equal(popupFor({ ...attack, defense: undefined, negated: true }, 7), null);
  assert.equal(popupFor({ ...attack, hit: true, damage: 3 }, 7).text, '-3');
});

test('PvP shows one number per participant, never a monster plate or a second hit for the victim', () => {
  const pvp = { ...hit, pvp: true, targetPlayerId: 2, entityId: 'player:2' };
  assert.equal(popupFor(pvp, ME).at, 'player:2');
  assert.equal(popupFor(pvp, 2), null);
  assert.equal(popupFor({ kind: 'hurt', cause: 'weapon', damage: 4 }, 2).text, '-4');
  const current = plateFor(null, hit, ME);
  assert.equal(plateFor(current, pvp, ME), current);
  const absorbed = { ...pvp, damage: 0, absorbed: true };
  const blocked = { ...pvp, kind: 'miss', defense: 'block', damage: 0 };
  for (const event of [absorbed, blocked]) {
    assert.equal(popupFor(event, ME).at, 'player:2');
    assert.equal(popupFor(event, '2').at, null);
    assert.equal(popupFor(event, 3), null);
    assert.deepEqual(clipsForEvent(event, { selfId: 3 }), []);
  }
  assert.equal(popupFor({ kind: 'absorbed', entityId: 'monster-1' }, ME).at, 'monster-1');
  assert.equal(popupFor({ kind: 'absorbed' }, ME).at, null);
  assert.equal(popupFor({ ...hit, damage: Infinity }, ME), null);
});

function setupHud(t) {
  const node = () => ({
    children: [], style: { setProperty() {} }, classList: { add() {} }, dataset: {},
    clientWidth: 1024, clientHeight: 768, setAttribute() {},
    append(child) { this.children.push(child); child.remove = () => this.children.splice(this.children.indexOf(child), 1); },
  });
  const hud = node();
  const previous = globalThis.document;
  t.after(() => { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; });
  globalThis.document = { createElement: node, head: node(), getElementById: () => hud, querySelector: () => null };
  const api = createGameplayApi();
  api.selfId = ME;
  api.camera = { x: 0, y: 1.62, z: 0, yaw: 0 };
  api.peers = [{ id: '2', x: 1, y: 2, z: -5 }];
  const projections = [];
  api.renderer = { project(...pos) { projections.push(pos); return { x: 600, y: 200 }; } };
  install(api);
  const anchors = () => hud.children[0].children.filter((n) => n.className === 'cf-anchor');
  const layer = hud.children[0];
  const plate = layer.children.find((n) => n.className === 'cf-plate');
  const sides = layer.children.filter((n) => n.className === 'cf-side');
  return { api, anchors, projections, layer, plate, sides };
}

test('installed HUD projects peers, keeps rapid impacts separate and clears between scenes', (t) => {
  const { api, anchors, projections } = setupHud(t);
  const outgoing = { ...hit, pvp: true, targetPlayerId: 2, entityId: 'player:2' };
  api.emit('event', outgoing);
  assert.deepEqual(projections, [[1, 3.1, -5]]);
  api.emit('event', outgoing);
  assert.equal(anchors().length, 2);
  assert.notEqual(anchors()[0].style.transform, anchors()[1].style.transform);
  api.emit('location', { location: 'town:1/1' });
  assert.equal(anchors().length, 0);
  api.emit('event', { kind: 'monsterAttack', entityId: 'orc', hit: true, damage: 11, targetId: ME });
  assert.deepEqual(anchors().map((n) => n.children[0].textContent), ['-11']);
  api.emit('connection', 'lost');
  assert.equal(anchors().length, 0);
  api.peers = [];
  api.emit('event', outgoing);
  assert.equal(anchors().length, 1, 'a peer who left the view still gets an impact marker');
  api._reset();
  assert.equal(anchors().length, 0);
});

test('late monster and peer snapshots resolve the first impact once, retaining the server hit and its location', (t) => {
  const { api, anchors, projections, plate, sides } = setupHud(t);
  api.emit('event', hit);
  api.emit('event', { kind: 'monsterAttack', entityId: hit.entityId, hit: true, damage: 2, targetId: ME });
  assert.equal(plate.hidden, true);
  assert.equal(projections.length, 0);
  const foe = { kind: 'monster', id: hit.entityId, name: 'Orc', x: 2, y: 1, z: 0, hp: 10, maxHp: 10 };
  api.state = { entities: [foe] };
  api.emit('state', api.state);
  api.emit('frame', {});
  assert.equal(plate.hidden, false);
  assert.equal(plate.children[0].textContent, 'Orc');
  assert.equal(plate.children[2].textContent, '6 / 10');
  assert.deepEqual(projections, [[2, 2.1, 0]]);
  assert.equal(sides[0].style.rotate, '1.571rad');
  foe.x = 8;
  api.emit('frame', {});
  assert.deepEqual(projections.at(-1), [2, 2.1, 0]);
  assert.equal(sides[1].style.rotate, undefined, 'late direction marker only plays once');
  api.emit('location', {});
  api.peers = [];
  api.emit('event', { ...hit, pvp: true, entityId: 'player:2', targetPlayerId: 2 });
  api.peers = [{ id: '2', x: -3, z: -4 }];
  api.emit('frame', {});
  assert.deepEqual(projections.at(-1), [-3, 1.1, -4]);
  assert.equal(anchors().length, 1);
  assert.equal(plate.hidden, true);
});

test('overlapping blows and guards use the measured label widths, even at a screen edge', (t) => {
  const { api, anchors, layer } = setupHud(t);
  api.state = { entities: [{ id: hit.entityId, x: 0, z: -2 }] };
  api.renderer.project = () => ({ x: -200, y: 0 });
  for (let i = 0; i < 8; i++) api.emit('event', hit);
  for (const defense of ['block', 'parry']) {
    api.emit('event', { kind: 'monsterAttack', targetId: ME, entityId: hit.entityId, defense, damage: 0 });
  }
  for (let i = 0; i < 6; i++) api.emit('event', { kind: 'hurt', damage: 3, cause: 'spell' });
  for (const a of anchors()) a.offsetWidth = a.children[0].className.includes('cf-block') ? 140 : 72;
  api.emit('frame', {});
  const checkSpacing = (row) => {
    const spans = row.filter(a => a.style.visibility !== 'hidden').map(a => {
      const x = Number(a.style.transform.match(/translate\((-?\d+)px/)[1]);
      return [x - a.offsetWidth * .575, x + a.offsetWidth * .575];
    }).sort((a, b) => a[0] - b[0]);
    assert.ok(spans.length > 1);
    assert.ok(spans[0][0] >= 0 && spans.at(-1)[1] <= layer.clientWidth);
    for (let i = 1; i < spans.length; i++) assert.ok(spans[i][0] > spans[i - 1][1]);
    return spans.length;
  };
  assert.equal(checkSpacing(anchors().slice(0, 8)), 8);
  assert.equal(checkSpacing(anchors().slice(8)), 8);
  layer.clientWidth = 360;
  api.emit('frame', {});
  checkSpacing(anchors().slice(0, 8));
  checkSpacing(anchors().slice(8));
  assert.equal(anchors().at(-1).style.visibility, '');
  layer.clientWidth = 1024;
  api.emit('frame', {});
  assert.equal(checkSpacing(anchors().slice(8)), 8);
});

test('stalled rendering cannot let an expired impact or plate steal the next attacker’s feedback', (t) => {
  const { api, anchors, plate } = setupHud(t);
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  api.emit('event', hit);
  now = 8100;
  api.state = { entities: [{ id: 'other', kind: 'monster', name: 'Wolf', hp: 8, maxHp: 9 }] };
  const attack = { kind: 'monsterAttack', entityId: 'other', targetId: ME, hit: true, damage: 2 };
  api.emit('event', { ...attack, negated: true, damage: 0 });
  assert.equal(plate.hidden, true);
  api.emit('event', attack);
  assert.deepEqual(anchors().map(a => a.children[0].textContent), ['-2']);
  assert.equal(plate.children[0].textContent, 'Wolf');
  now += 1250;
  api.emit('event', { kind: 'heal', amount: 3 });
  assert.deepEqual(anchors().map(a => a.children[0].textContent), ['+3']);
  assert.equal(plate.hidden, false);
});
