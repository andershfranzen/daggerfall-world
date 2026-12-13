import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGameServer, PRODUCTION_FEATURES } from '../../../server/game.js';
import { CharacterDraft } from '../../../client/gameplay/character/draft.js';

const noon = 523440;
export const scenes = [
  { id: 'hold', location: "dungeon:Daggerfall/Privateer's Hold", camera: [12.75, 1.62, -41.8, 180], pixel: [109, 158] },
  { id: 'town', location: 'town:Daggerfall/Gothway Garden', camera: [0, 1.595, 0, 0], pixel: [109, 159] },
  { id: 'shop', location: 'interior:Daggerfall/Daggerfall/4,4/4', camera: [-0.8, 1.17, -1.9, 0], pixel: [207, 213] },
];

// Same maps and entry paths, with a second pose for each location. Keep
// the original recipes unchanged so their existing fingerprints still work.
const alternateCameras = {
  hold: [12.75, 1.62, -36.8, 180],
  town: [0, 1.595, -6, 60],
  shop: [-2.15, 1.35, -1.7, 35],
};
export const alternateScenes = scenes.map(scene => ({ ...scene, camera: alternateCameras[scene.id] }));

async function joinGame(page, port) {
  await page.goto('http://127.0.0.1:' + port + '/play?guest');
  await page.evaluate(() => {
    // Keep sunny weather fixed while the world clock stays at noon.
    const emit = dfwGame.emit;
    dfwGame.emit = (name, data) => {
      if (name === 'event' && data?.kind === 'clock') data = {
        ...data, minutesPerSecond: 1e-10,
        weather: data.indoors ? 'indoors' : 'sunny', weatherLabel: data.indoors ? 'Indoors' : 'Sunny',
      };
      return emit(name, data);
    };
  });
  await page.fill('#name-input', 'Aldora');
  await page.click('#enter-btn');
  await page.waitForFunction(() => dfwGame.screen === 'creation');
  const draft = new CharacterDraft('Aldora');
  draft.race = 'Breton';
  draft.gender = 'Female';
  draft.chooseClass('Warrior');
  const act = (verb, args) => page.evaluate(([v, a]) => dfwGame.act(v, a), [verb, args]);
  const rolled = await act('character.roll', draft.rollRequest());
  if (!rolled.ok) throw new Error(rolled.error);
  await page.waitForFunction(() => dfwGame.character.character.draft);
  draft.syncRoll(await page.evaluate(() => dfwGame.character.character.draft));
  draft.autoDistribute('attributes');
  draft.autoDistribute('skills');
  for (let attempt = 0; ; attempt++) {
    const made = await act('character.create', draft.createRequest());
    if (made.ok) break;
    if (attempt > 100 || !/starting dungeon is loading/i.test(made.error)) throw new Error(made.error);
    await page.waitForTimeout(250);
  }
  await page.getByText('Skip tutorial', { exact: true }).first().click();
  await page.keyboard.press('Escape');
}

async function capture(page, scene, dir) {
  await page.waitForFunction(loc => {
    const a = dfwGame;
    return a.screen === 'game' && a.location === loc && a.frame?.location === loc &&
      (a.town?.location ?? a.town?.source?.townId) === loc;
  }, scene.location);
  // Use the ordinary clock event and the game's own view-transform extension.
  // Keep the eye fixed while the world, actors and renderer continue to run.
  await page.evaluate(({ location, camera: [x, y, z, degrees] }) => {
    const a = dfwGame;
    a.viewTransforms.push(c => a.location === location ? { x, y, z, yaw: degrees * Math.PI / 180, pitch: 0 } : c);
  }, scene);

  await page.waitForFunction(id => {
    const a = dfwGame;
    return (id === 'hold' || a.scenery.status === 'ready') &&
      (id !== 'town' || a.town.look.winter && a.renderer.skyTone) &&
      (id !== 'shop' || a.state.entities.some(e => e.role === 'shopkeeper' && a.actors.hasSprite(e.id)));
  }, scene.id);
  const { png, ...evidence } = await page.evaluate(() => new Promise((resolve, reject) => {
    const a = dfwGame;
    let frames = 0;
    const timeout = setTimeout(() => reject(new Error('No completed WebGL frame')), 30000);
    const off = a.on('frame', f => {
      if (++frames < 12) return;
      off();
      clearTimeout(timeout);
      const npc = a.state.entities.find(e => e.role === 'shopkeeper');
      const { season, weather, date } = a.atmosphere.now();
      resolve({
        png: f.gl.canvas.toDataURL('image/png').split(',')[1],
        camera: f.camera, fov: f.renderer.fov * 180 / Math.PI, stats: f.town.stats,
        season, weather, hour: date.hour, shade: f.renderer.shade, fog: f.renderer.fogOverride,
        spawn: f.town.source?.spawnLocal,
        npc: npc && { x: npc.x, y: npc.y, z: npc.z, faction: npc.faction, sprite: npc.sprite, drawn: a.actors.hasSprite(npc.id) },
      });
    });
  }));
  const { x, y, z, yaw, pitch } = evidence.camera;
  const pose = [x, y, z, yaw * 180 / Math.PI];
  if (!pose.every((v, i) => Math.abs(v - scene.camera[i]) < .001) || pitch !== 0 ||
      (scene.id === 'town' && (evidence.weather !== 'sunny' ||
        !(Math.hypot(evidence.spawn?.x - 257.6, evidence.spawn?.z - 180.8) < .001))) ||
      evidence.hour !== 12 || evidence.season !== 'Winter' || Math.abs(evidence.fov - 70) > .001 ||
      !evidence.stats.textures || evidence.stats.droppedPlanes || scene.id === 'shop' && !evidence.npc?.drawn)
    throw new Error('Unready or unexpected scene ' + JSON.stringify(evidence));
  writeFileSync(join(dir, scene.id + '.png'), Buffer.from(png, 'base64'));
  await page.screenshot({ path: join(dir, scene.id + '-hud.png') });
  console.log(scene.location, evidence.stats.triangles, 'triangles,', evidence.stats.textures, 'textures');
  return evidence;
}

export async function browserFrames(browser, arena2Dir, dir, selected = scenes) {
  mkdirSync(dir, { recursive: true });
  const clean = mkdtempSync(join(tmpdir(), 'dfw-visual-'));
  let game, page;
  mkdirSync(join(clean, 'site'));
  mkdirSync(join(clean, 'empty'));
  try {
    // NPC schedules use the server clock. A client-only time override leaves
    // the shop empty whenever the live calendar happens to be after hours.
    const features = PRODUCTION_FEATURES.map(f => f.name === 'atmosphere'
      ? { ...f, install: ctx => f.install(ctx, { startMinutes: noon, timeScale: 0 }) } : f);
    game = createGameServer({ features, host: '127.0.0.1', port: 0, dbPath: ':memory:', accounts: null,
      allowGuests: true, localAssets: { dev: true }, arena2Dir, siteDir: join(clean, 'site'), wodPath: join(clean, 'empty') });
    if (!game.localAssets.enabled) throw new Error('Loopback asset discovery unavailable: ' + game.localAssets.reason);
    const { port } = await game.start();
    page = await browser.newPage({ viewport: { width: 960, height: 540 } });
    page.setDefaultTimeout(90000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('response', r => {
      const path = new URL(r.url()).pathname;
      if (!r.ok() && path.startsWith('/local-assets/')) errors.push(path + ' HTTP ' + r.status());
    });
    await joinGame(page, port);
    const { players, services } = game.runtime.ctx;
    const player = [...players.values()][0];
    const frames = {};
    for (const scene of selected) {
      const { location, id } = scene;
      if (id !== 'hold') {
        if (id === 'shop') await services.interiors.survey(location);
        const portal = id === 'shop' ? services.portals.into(location) : null;
        const at = portal?.entrances[0]?.enter ?? { x: 0, z: 0 };
        services.portals.transfer(player, { location, x: at.x, y: at.y ?? 0, z: at.z, yaw: at.yaw ?? 0 }, { portal });
      }
      frames[id] = await capture(page, scene, dir);
    }
    if (errors.length) throw new Error(errors.join('\n'));
    return frames;
  } finally {
    await page?.close();
    await game?.close();
    rmSync(clean, { recursive: true, force: true });
  }
}
