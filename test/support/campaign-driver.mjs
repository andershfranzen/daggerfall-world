// Installed campaign fixture. Stand at authored actors, markers and mechanisms on their
// own floors. No quest state, story starts, kill credit, or inventory is supplied.
import assert from 'node:assert/strict';
import { DEFAULTS as atmosphere } from '../../server/rpg/atmosphere.js';
import { LYSANDUS_TOMB } from '../../server/rpg/campaign/sites.js';
import { MANTELLAN } from '../../client/world/interiors/dungeonAccess.js';

export const castle = 'dungeon:Daggerfall/Daggerfall';
const courts = new Map([
  [castle, [364, 365, 366, 500]],
  ['dungeon:Wayrest/Wayrest', [390, 392, 393, 394]],
  ['dungeon:Sentinel/Sentinel', [380, 382]],
  ['dungeon:Isle of Balfiera/Direnni Tower', [363]],
  ['dungeon:Dragontail Mountains/Scourg Barrow', [305]],
  ['dungeon:Orsinium Area/Orsinium', [357]],
  [MANTELLAN.returnDungeon, [303]],
]);
export const storyId = n => typeof n === 'number' ? 'S' + String(n).padStart(7, '0') : n;

export function createCampaignDriver(world, client) {
  const { ctx } = world;
  const s = ctx.services;
  const p = world.players.get(client.id);
  const trace = (...args) => { if (process.env.CAMPAIGN_TRACE) console.log(...args); };
  const quests = () => p.rpg.quests;
  const find = n => quests().active.find(q => q.name === storyId(n));
  const requireQuest = n => {
    const q = find(n);
    assert.ok(q, `Expected ${storyId(n)}. Active ${quests().active.map(q => q.name)}. Globals ${JSON.stringify(quests().globals)}`);
    return q;
  };
  const run = () => s.quests.run(p);
  const waitMinutes = minutes => {
    trace('wait', minutes, 'minutes');
    const start = s.worldClock().minutes;
    world.tick(minutes * 60_000 / atmosphere.timeScale);
    assert.equal(s.worldClock().minutes, start + minutes);
    run();
  };
  const waitClock = (n, key) => {
    const c = requireQuest(n).clocks[key];
    assert.ok(c?.running, `${n} ${key} should be running`);
    waitMinutes(Math.max(1, c.endAt - s.playerMinutes(p) + 1));
  };
  const until = async (fn, description) => {
    const deadline = Date.now() + 45000;
    for (;;) {
      const result = fn();
      if (result) return result;
      if (Date.now() > deadline) assert.fail(`Waiting for ${description} in ${p.rpg.location}`);
      await new Promise(resolve => setTimeout(resolve, 40));
      world.tick(100);
      run();
    }
  };
  async function go(location) {
    if (p.rpg.location === location) return;
    trace('visit', location);
    const inside = /^(dungeon|interior):/.test(location);
    if (inside) await s.interiors.survey(location);
    const portal = inside ? s.portals.into(location) : null;
    const at = portal?.entrances[0]?.enter ?? portal?.entrances[0]?.inner ?? { x: 0, z: 0 };
    s.portals.transfer(p, { location, x: at.x, y: at.y ?? 0, z: at.z, yaw: 0 }, { portal });
    run();
  }
  async function visitSite(q, key) {
    const pl = q.places[key];
    assert.ok(pl?.location, `${q.name} missing site ${key}`);
    if (!pl.interior && pl.building && !pl.noBuilding) {
      await s.interiors.survey(pl.location);
      run();
    }
    await go(pl.interior ?? pl.location);
  }
  const stand = at => {
    p.x = at.x;
    p.z = at.z + 0.6;
    if (p.rpg.portal && Number.isFinite(at.y)) p.rpg.portal.footY = at.y - (at.anchor === 'centre' ? 1 : 0);
  };
  async function standByResident() {
    await s.npcs.ready(p.rpg.location);
    const resident = await until(() => [...ctx.entities.values()].find(e =>
      e.location === p.rpg.location && e.sourced && e.role === 'resident'), 'local resident');
    stand(resident);
    return resident.id;
  }
  const talk = e => {
    trace('speak', e.faction, e.name);
    stand(e);
    client.must('npc.talk', { targetId: e.id });
    run();
  };
  async function audience(faction) {
    const [location] = [...courts].find(([, members]) => members.includes(faction)) ?? [];
    assert.ok(location, `No court for ${faction}`);
    await go(location);
    await s.npcs.ready(location);
    const npc = await until(() => [...ctx.entities.values()].find(e => e.location === location && e.individual && e.faction === faction && !e._quest), `individual ${faction}`);
    talk(npc);
  }
  async function resource(n, type, key) {
    const q = requireQuest(n);
    const r = q[{ person: 'people', item: 'items', foe: 'foes' }[type]][key];
    if (r.place) await visitSite(q, r.place);
    else await go(r.location);
    return until(() => [...ctx.entities.values()].find(e => e._quest?.owner === p.id && e._quest.uid === q.uid &&
      e._quest[type] === key && e.location === p.rpg.location && !e.dead), `${q.name} ${type} ${key}`);
  }
  const person = async (n, key) => talk(await resource(n, 'person', key));
  const accept = (n, yes = true) => {
    const q = requireQuest(n);
    assert.ok(q.prompt, `Expected prompt in ${q.name}`);
    trace('answer', q.name, q.prompt.id, yes);
    client.must('quest.answer', { uid: q.uid, yes });
    run();
  };
  const take = async (n, key) => {
    const e = await resource(n, 'item', key);
    trace('pick up', n, key);
    stand(e);
    client.must('quest.click', { targetId: e.id });
    assert.ok(requireQuest(n).items[key].held);
  };
  const kill = async (n, key) => {
    const e = await resource(n, 'foe', key);
    trace('defeat', n, key, e.name);
    stand(e);
    assert.equal(s.damageEntity(p, e, e.hp, { source: 'fixture' }).killed, true);
    assert.equal(requireQuest(n).foes[key].kills, 1);
    if (Object.values(requireQuest(n).items).some(it => it.corpse === e.id)) client.must('combat.loot', { targetId: e.id });
  };
  async function mechanism(mantella) {
    const location = mantella ? MANTELLAN.dungeon : LYSANDUS_TOMB;
    if (!mantella) await go(location);
    assert.equal(p.rpg.location, location);
    await s.collision.whenSettled(location);
    const scene = await s.interiors.scene(location);
    const m = scene.mechanisms.find(x => mantella ? x.mantella : x.modelId === 74069 && x.action?.axis === 43);
    assert.ok(m, 'authored mechanism');
    await until(() => {
      const x = m.x + (mantella ? 0 : 0.4), y = m.y - (mantella ? 1.6 : 0), z = m.z + (mantella ? 0.9 : -1.5);
      const spot = s.collision.nearestClear(location, x, z, 3, y) ?? { x, z };
      Object.assign(p, { x: spot.x, z: spot.z });
      p.rpg.portal.footY = s.collision.groundAt(location, p.x, p.z, y) ?? y;
      const r = client.act('dungeon.use', { id: m.id });
      if (!r.ok && !/loading|reach/i.test(r.error)) assert.fail(r.error);
      return r.ok;
    }, 'dungeon.use');
    run();
  }
  return { p, s, quests, find, requireQuest, go, run, accept, audience, person, waitMinutes, waitClock, take, kill, mechanism, until, standByResident };
}
