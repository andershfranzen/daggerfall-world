import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { browserFrames, scenes as originalScenes, alternateScenes } from './browser.mjs';
import { archives, checkTextures, dfuFrames, releases } from './dfu.mjs';
import { checkNpc, comparePixels, passesShopCounter, contactSheet, passesRegression, pixels, regions, alternateRegions } from './metrics.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const arena = resolve(process.env.ARENA2_DIR || join(root, 'gamedata/DaggerfallGameFiles/arena2'));
const agents = join(root, 'progress/screenshots/agents');
const save = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
const read = path => readFileSync(path, 'utf8');
const hash = data => createHash('sha256').update(data).digest('hex');
const choices = ['record', 'check', 'dfu', 'fetch', 'cached', 'alternate'];
const { values } = parseArgs({ options: Object.fromEntries(choices.map(k => [k, { type: 'boolean' }])) });
const scenes = values.alternate ? alternateScenes : originalScenes;
const measurements = values.alternate ? alternateRegions : regions;
const prefix = values.alternate ? 'visual-alternate-' : 'visual-';
const out = join(agents, prefix + 'current');
const baseline = join(agents, prefix + 'baseline');
const dfu = join(agents, prefix + 'reference');
const report = { scenes, failed: [] };
let browser;

function fingerprint() {
  const files = ['MAPS.BSA', 'BLOCKS.BSA', 'ARCH3D.BSA', 'CLIMATE.PAK', 'ART_PAL.COL',
    ...archives.map(n => 'TEXTURE.' + String(n).padStart(3, '0'))];
  return hash(JSON.stringify([scenes, files.map(file => hash(readFileSync(join(arena, file))))]));
}

function referenceIdentity() {
  const files = ['textures.tsv', ...scenes.flatMap(({ id }) => ['dfu-' + id + '.png', 'dfu-' + id + '.log'])];
  return hash(JSON.stringify([report.data, releases, hash(read(new URL('Capture.cs', import.meta.url))),
    files.map(file => hash(readFileSync(join(dfu, file))))]));
}

async function compare(page, dir, unity, current) {
  const result = {};
  for (const { id } of scenes) {
    const expected = await pixels(page, join(dir, (unity ? 'dfu-' : '') + id + '.png'));
    const measure = rect => comparePixels(current[id], expected, 960, 540, rect);
    const frame = measure();
    const areas = Object.fromEntries(Object.entries(measurements[id]).map(([key, rect]) => [key, measure(rect)]));
    result[id] = { frame, areas };
    console.log(unity ? 'DFU' : 'Regression', id, 'RGB mean absolute error', frame.mae, 'changed', frame.changedPercent + '%');
    // Same-client checks are strict. Cross-engine checks guard large regressions
    // and loss of the distant doorway. They do not establish visual equivalence.
    if (unity) {
      if (frame.mae > { hold: 8, town: 24, shop: 17 }[id] || frame.referenceContrast < 2 ||
          id === 'hold' && (areas.door.browserContrast < 1 || areas.leftWall.browserLuma <= areas.floor.browserLuma))
        report.failed.push('DFU visual limits exceeded in ' + id);
      if (id === 'shop' && values.alternate && !passesShopCounter(areas.rightWall))
        report.failed.push('Obscured counter in the alternate shop view');
    } else if (!passesRegression(frame)) report.failed.push('Browser regression in ' + id);
  }
  await contactSheet(page, out, dir, scenes, unity, values.alternate);
  return result;
}

mkdirSync(out, { recursive: true });
try {
  if (values.check && values.record || values.fetch && !values.dfu || values.cached && values.dfu)
    throw new Error('Choose at most one of --check/--record and one of --dfu/--cached. --fetch requires --dfu.');
  if (values.record && existsSync(baseline)) throw new Error('Preserve the existing baseline by renaming ' + baseline + ' before recording.');
  const playwright = new URL('.ref/visual/node_modules/playwright-core/index.mjs', new URL('../../../', import.meta.url));
  if (!existsSync(playwright)) throw new Error('Install the optional browser tool as described in docs/visual-parity.md');
  const { chromium } = await import(playwright);
  report.data = fingerprint();
  const identity = join(dfu, 'identity.txt');
  if (values.dfu) {
    mkdirSync(dfu, { recursive: true });
    rmSync(identity, { force: true });
    for (const { id } of scenes) for (const ext of ['log', 'png']) rmSync(join(dfu, 'dfu-' + id + '.' + ext), { force: true });
    rmSync(join(dfu, 'textures.tsv'), { force: true });
    dfuFrames(arena, dfu, values.fetch, scenes);
    writeFileSync(identity, referenceIdentity());
  }
  if (values.cached && (!existsSync(identity) || read(identity) !== referenceIdentity()))
    throw new Error('Missing or changed DFU reference. Rebuild with --dfu.');
  browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
  report.browser = browser.version();
  report.frames = await browserFrames(browser, arena, out, scenes);
  const page = await browser.newPage();
  const current = {};
  for (const { id } of scenes) {
    current[id] = await pixels(page, join(out, id + '.png'));
    if (comparePixels(current[id], current[id], 960, 540).browserContrast <= 2) report.failed.push('Blank capture ' + id);
  }
  if (values.dfu || values.cached) {
    const textures = checkTextures(arena, read(join(dfu, 'textures.tsv')));
    const npc = checkNpc(report.frames.shop.npc, read(join(dfu, 'dfu-shop.log')));
    report.dfu = { source: values.dfu ? 'fresh' : 'cached', releases, identity: read(identity), textures, npc,
      comparison: await compare(page, dfu, true, current) };
    if (!npc) report.failed.push('DFU shopkeeper mismatch');
    if (!textures.palette || textures.expected !== textures.actual || textures.differing.length) report.failed.push('DFU texture mismatch');
    console.log('DFU first frames', textures.actual, 'differences', textures.differing.length, 'palette', textures.palette, 'shopkeeper', npc);
  }
  if (values.check) {
    const recorded = JSON.parse(read(join(baseline, 'manifest.json')));
    if (recorded.data !== report.data || recorded.browser !== report.browser) throw new Error('Baseline data, scene or Chromium version changed.');
    report.regression = await compare(page, baseline, false, current);
  }
  if (values.record && !report.failed.length) {
    mkdirSync(baseline);
    for (const { id } of scenes) copyFileSync(join(out, id + '.png'), join(baseline, id + '.png'));
    save(join(baseline, 'manifest.json'), { browser: report.browser, data: report.data });
    console.log('Saved private browser baseline', baseline);
  }
} catch (error) {
  report.failed.push(error.message);
} finally {
  await browser?.close();
  save(join(out, 'report.json'), report);
  console.log('Browser captures and report', out);
  if (report.failed.length) {
    console.error(report.failed.join('\n'));
    process.exitCode = 1;
  }
}
