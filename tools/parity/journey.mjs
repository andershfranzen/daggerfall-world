// The real-time routes are opt-in. Preserve their evidence separately from
// the faster deterministic fixtures, even if a run fails partway through.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
mkdirSync(new URL('../../progress/parity/journey/', import.meta.url), { recursive: true });
const out = 'progress/parity/journey/journey.tap';
const run = spawnSync(process.execPath, [
  '--test', '--test-concurrency=1',
  '--test-reporter=spec', '--test-reporter-destination=stdout',
  '--test-reporter=tap', '--test-reporter-destination=' + out,
  'test/rpg-natural-opening.test.mjs', 'test/rpg-natural-delivery.test.mjs',
], {
  cwd: root, stdio: 'inherit',
  env: { ...process.env, RPG_INTEGRATION_STRICT: '1', RPG_NATURAL: '1' },
});
if (run.error) throw run.error;
console.log('Journey log', out);
process.exitCode = run.status ?? 1;
