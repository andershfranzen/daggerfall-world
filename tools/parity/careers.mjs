// Independently read the fixed offsets for two class scalars. A successfully
// parsed career alone would not reveal a shifted record or a silent fallback.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CLASSES } from '../../client/gameplay/character/rules.js';
import { careerView, loadCareers } from '../../server/rpg/character.js';

export function checkCareers(dir) {
  const careers = loadCareers(dir, { warn() {} });
  const files = readdirSync(dir);
  const differences = [];
  for (const [i, fallback] of CLASSES.entries()) {
    const name = 'CLASS' + String(i).padStart(2, '0') + '.CFG';
    const matches = files.filter(f => f.toUpperCase() === name);
    if (matches.length !== 1) throw new Error('Expected exactly one ' + name);
    const bytes = readFileSync(join(dir, matches[0]));
    const view = careerView(careers[fallback.name]);
    if (view.source !== 'cfg') throw new Error('Server fell back to built-in rules for ' + name);
    const hp = bytes.readUInt16LE(52);
    const multiplier = [3, 2, 1.75, 1.5, 1, 0.5][(bytes.readUInt16LE(4) >> 10) & 7];
    if (view.hitPointsPerLevel !== hp || view.spellPointMultiplier !== multiplier) {
      throw new Error('Published class values disagree with ' + name);
    }
    for (const key of ['hitPointsPerLevel', 'spellPointMultiplier']) {
      if (view[key] !== fallback[key]) differences.push({ career: view.name, key, fallback: fallback[key], installed: view[key] });
    }
  }
  return { careers, summary: { checked: CLASSES.length, differences } };
}
