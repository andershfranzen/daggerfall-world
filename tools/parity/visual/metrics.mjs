import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const round = x => Math.round(x * 1000) / 1000;

// Input is tightly packed RGBA8 from two opaque, identically sized captures.
// Luma is display-referred Y' (0-255). Do not normalize exposure before scoring.
export function comparePixels(actual, reference, width, height, region = [0, 0, width, height]) {
  const [x0, y0, w, h] = region;
  if (actual.length !== width * height * 4 || reference.length !== actual.length ||
      !region.every(Number.isInteger) || x0 < 0 || y0 < 0 || w < 1 || h < 1 || x0 + w > width || y0 + h > height)
    throw new Error('Invalid capture size or region');
  let error = 0, changed = 0, a = 0, b = 0, a2 = 0, b2 = 0;
  const luma = (image, i) => .2126 * image[i] + .7152 * image[i + 1] + .0722 * image[i + 2];
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
    const i = 4 * (y * width + x);
    const u = luma(actual, i), v = luma(reference, i);
    a += u; b += v; a2 += u * u; b2 += v * v;
    let peak = 0;
    for (let k = i; k < i + 3; k++) {
      const diff = Math.abs(actual[k] - reference[k]);
      error += diff;
      peak = Math.max(peak, diff);
    }
    if (peak > 12) changed++;
  }
  const n = w * h;
  const std = (sum, squares) => round(Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2)));
  return { mae: round(error / (3 * n)), changedPercent: round(100 * changed / n),
    browserLuma: round(a / n), referenceLuma: round(b / n), browserContrast: std(a, a2), referenceContrast: std(b, b2) };
}

export const regions = {
  hold: { leftWall: [70, 145, 190, 170], door: [449, 244, 62, 58], floor: [345, 405, 270, 104] },
  town: { sky: [250, 15, 450, 62], facade: [18, 213, 192, 106], street: [405, 369, 150, 136] },
  shop: { counter: [700, 375, 248, 142], merchant: [407, 302, 146, 205], hearth: [184, 232, 116, 121] },
};
export const alternateRegions = {
  hold: { leftWall: [70, 145, 190, 170], door: [414, 218, 132, 108], floor: [345, 405, 270, 104] },
  town: { windows: [409, 239, 109, 49], pine: [650, 12, 215, 326], roof: [343, 186, 168, 22] },
  shop: { lamp: [528, 46, 118, 148], merchant: [390, 299, 155, 186], rightWall: [700, 5, 250, 525] },
};
// The near wall can hide a quarter of the shop while the global score passes.
// Require visible structure in the counter region relative to the reference.
export const passesShopCounter = m => m.referenceContrast > 2 && m.browserContrast >= m.referenceContrast / 2;
export const passesRegression = m => m.mae <= 1.5 && m.changedPercent <= 2 && m.browserContrast > 2;
export function checkNpc(npc, log) {
  const rows = log.split(/\r?\n/).filter(line => line.startsWith('NPC '));
  if (rows.length !== 1 || !npc?.drawn) return false;
  const [faction, archive, record, x, y, z] = rows[0].slice(4).split(' ').map(Number);
  return faction === npc.faction && archive === npc.sprite.archive && record === npc.sprite.record &&
    Math.hypot(npc.x - x, npc.y - y, npc.z - z) < .001;
}

const png = path => 'data:image/png;base64,' + readFileSync(path).toString('base64');
export async function pixels(page, path) {
  const encoded = await page.evaluate(async src => {
    const image = new Image();
    image.src = src;
    await image.decode();
    if (image.width !== 960 || image.height !== 540) throw new Error('Expected a 960 × 540 capture');
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let bytes = '';
    for (let i = 0; i < data.length; i += 32768) bytes += String.fromCharCode(...data.subarray(i, i + 32768));
    return btoa(bytes);
  }, png(path));
  return Buffer.from(encoded, 'base64');
}

export async function contactSheet(page, dir, reference, scenes, dfu, alternate = false) {
  const labels = alternate
    ? { hold: 'Privateer’s Hold  /  closer to the doorway', town: 'Gothway Garden  /  snowy pine and windows', shop: 'The Emperor’s Potions  /  across the counter' }
    : { hold: 'Privateer’s Hold  /  south from the opening', town: 'Gothway Garden  /  north along the street', shop: 'Daggerfall  /  The Emperor’s Potions' };
  const title = dfu ? 'Daggerfall Unity 1.1.1' : 'Browser baseline';
  const pairs = scenes.map(({ id }) => [png(join(dir, id + '.png')), png(join(reference, (dfu ? 'dfu-' : '') + id + '.png'))]);
  const result = await page.evaluate(async ({ title, pairs, captions }) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1488;
    canvas.height = 44 + 316 * pairs.length;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#14191f';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.font = 'bold 19px sans-serif';
    ctx.fillStyle = '#f6f1e4';
    ['Daggerfall World', title, 'Absolute RGB difference × 3'].forEach((t, i) => ctx.fillText(t, 12 + i * 492, 31));
    for (const [i, pair] of pairs.entries()) {
      const y = 81 + i * 316;
      ctx.fillStyle = '#c9baa1';
      ctx.font = '16px sans-serif';
      ctx.fillText(captions[i], 12, y - 10);
      const images = await Promise.all(pair.map(async src => {
        const image = new Image();
        image.src = src;
        await image.decode();
        return image;
      }));
      for (let j = 0; j < 2; j++) ctx.drawImage(images[j], 12 + j * 492, y, 480, 270);
      const first = ctx.getImageData(12, y, 480, 270), second = ctx.getImageData(504, y, 480, 270);
      for (let k = 0; k < first.data.length; k++)
        if (k % 4 !== 3) first.data[k] = 3 * Math.abs(first.data[k] - second.data[k]);
      ctx.putImageData(first, 996, y);
    }
    return canvas.toDataURL('image/png').split(',')[1];
  }, { title, pairs, captions: scenes.map(({ id }) => labels[id]) });
  writeFileSync(join(dir, dfu ? 'dfu-comparison.png' : 'regression.png'), Buffer.from(result, 'base64'));
}
