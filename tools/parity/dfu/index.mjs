import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { cases } from './cases.mjs';
import { compiledRows } from './reference.mjs';
import { localRows } from './local.mjs';
import { checkRows, identity, referenceSummary, summary } from './check.mjs';

const { values } = parseArgs({ options: { fetch: { type: 'boolean' }, portable: { type: 'boolean' } } });
const root = fileURLToPath(new URL('../../../', import.meta.url));
const dir = values.portable ? undefined : resolve(process.env.ARENA2_DIR || join(root, 'gamedata/DaggerfallGameFiles/arena2'));
const out = join(root, 'progress/parity', dir ? 'dfu' : 'dfu-portable');
mkdirSync(out, { recursive: true });
const save = (name, value) => writeFileSync(join(out, name), JSON.stringify(value, null, 2) + '\n');
for (const name of ['candidate.json', 'report.json']) rmSync(join(out, name), { force: true });
try {
  const inputs = cases(!!dir);
  const id = identity(inputs, dir);
  const reference = compiledRows(inputs, dir, values.fetch);
  const candidate = referenceSummary(reference, id);
  save('candidate.json', candidate);
  const result = checkRows(await localRows(inputs, dir), candidate, id, reference, inputs);
  save('report.json', result);
  console.log('Standalone C# readers and formulas compared with project code');
  for (const g of result.groups) {
    console.log(g.name.padEnd(14), String(g.scored).padStart(6), 'scored rows', g.match ? 'matched' : 'DIFFERENT');
    if (g.examples) console.log(JSON.stringify(g.examples));
  }
  console.log(summary(result));
  if (result.unresolved.length) console.log('Hidden spell 79 — division by zero in the standalone reference formula.');
  console.log('Report', join(out, 'report.json'));
  if (result.failed.length) process.exitCode = 1;
} catch (error) {
  save('report.json', { error: error.message });
  console.error(error.message);
  process.exitCode = 1;
}
