// Runs the desktop test files (../test/desktop-*.test.mjs).
//   node scripts/test.mjs          unit tests + the Electron end-to-end test
//   node scripts/test.mjs --unit   unit tests only (no window is opened)
// On Linux the end-to-end test runs under xvfb-run when it is installed, so it works on a
// headless CI runner and does not flash a window on a desktop session.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const testDir = fileURLToPath(new URL('../../test/', import.meta.url));
const unitOnly = process.argv.includes('--unit');
const files = readdirSync(testDir)
  .filter((f) => /^desktop-.*\.test\.mjs$/.test(f) && !(unitOnly && f === 'desktop-e2e.test.mjs'))
  .map((f) => join(testDir, f));

const env = { ...process.env };
let command = process.execPath;
let args = ['--test', '--test-concurrency=1', ...files];
if (!unitOnly) {
  env.DFW_DESKTOP_E2E = '1';
  if (process.platform === 'linux' && spawnSync('xvfb-run', ['--help'], { stdio: 'ignore' }).status === 0) {
    delete env.WAYLAND_DISPLAY;
    args = ['-a', '-s', '-screen 0 1440x900x24', command, ...args];
    command = 'xvfb-run';
  }
}
const res = spawnSync(command, args, { stdio: 'inherit', env });
process.exit(res.status ?? 1);
