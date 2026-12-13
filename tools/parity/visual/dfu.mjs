import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scenes } from './browser.mjs';
import { TextureArchive, parsePalette, textureFileName } from '../../../client/world/textures.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const cache = join(root, '.ref/visual');
export const releases = [
  ['dfu.zip', 'be3c476ae92972f42448757719266ad82c04868eb7b6f3a3c90fcfcf1490849a',
    'https://github.com/Interkarma/daggerfall-unity/releases/download/v1.1.1/dfu_linux_64bit-v1.1.1.zip'],
  ['loader.zip', 'f8ac87a97fb1ef85451c04ace1fddb7dd7eb0b079c179b989d6bc462c98bd365',
    'https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.6/BepInEx_linux_x64_5.4.23.6.zip'],
];
export const archives = [67, 71, 90, 92, 95, 120, 121, 122, 124, 141, 146, 147, 168, 182, 302, 303, 321, 341, 366, 374, 449, 450];
const digest = (data, format = 'base64') => createHash('sha256').update(data).digest(format);

function install(dir, fetch) {
  for (const [file, hash, url] of releases) {
    const path = join(cache, file);
    if (!existsSync(path) && !fetch) throw new Error('Missing ' + file + '. Use --dfu --fetch once to download both pinned releases.');
    const bytes = existsSync(path) ? readFileSync(path) :
      execFileSync('curl', ['-fsSL', '--retry', '2', '--max-time', '180', url], { maxBuffer: 80 << 20 });
    if (digest(bytes, 'hex') !== hash) throw new Error('Unexpected SHA-256 for ' + file);
    if (!existsSync(path)) writeFileSync(path, bytes, { flag: 'wx' });
    execFileSync('unzip', ['-q', path, '-d', dir]);
  }
  mkdirSync(join(dir, 'BepInEx/plugins'), { recursive: true });
  const units = ['mscorlib', 'System', 'System.Core', 'Assembly-CSharp', 'UnityEngine',
    'UnityEngine.CoreModule', 'UnityEngine.ImageConversionModule', 'UnityEngine.PhysicsModule'];
  const args = ['-nostdlib', '-target:library', '-out:BepInEx/plugins/Visual.dll', '-r:BepInEx/core/BepInEx.dll',
    ...units.map(file => '-r:DaggerfallUnity_Data/Managed/' + file + '.dll'), fileURLToPath(new URL('Capture.cs', import.meta.url))];
  const local = join(root, '.ref/mono/root/usr');
  const lib = join(local, 'lib/mono/4.5');
  const mono = join(local, 'bin/mono-sgen');
  if (existsSync(mono)) execFileSync(mono, [join(lib, 'mcs.exe'), ...args], { cwd: dir, stdio: 'inherit',
    env: { ...process.env, MONO_PATH: lib, MONO_CFG_DIR: join(local, '../etc'), LD_LIBRARY_PATH: join(local, 'lib') } });
  else execFileSync('mcs', args, { cwd: dir, stdio: 'inherit' });
}

export function dfuFrames(arena, out, fetch, selected = scenes) {
  const dir = mkdtempSync(join(tmpdir(), 'dfw-unity-'));
  try {
    install(dir, fetch);
    for (const { id, camera, pixel: [x, y] } of selected) {
      const home = join(dir, 'profile-' + id);
      const settings = join(home, '.config/unity3d/Daggerfall Workshop/Daggerfall Unity/settings.ini');
      mkdirSync(dirname(settings), { recursive: true });
      writeFileSync(settings, `[Daggerfall]
MyDaggerfallPath = ${dirname(arena)}
[Video]
ResolutionWidth = 960
ResolutionHeight = 540
Fullscreen = False
FieldOfView = 70
[GUI]
ShowOptionsAtStart = False
[Startup]
StartCellX = ${x}
StartCellY = ${y}
StartInDungeon = ${id === 'hold' ? 'True' : 'False'}
[Experimental]
TerrainDistance = 1
`);
      console.log('Rendering DFU 1.1.1', id);
      execFileSync('timeout', ['--kill-after=5', '150', 'xvfb-run', '-a', '-s', '-screen 0 960x540x24',
        'sh', 'run_bepinex.sh', './DaggerfallUnity.x86_64', '-force-glcore', '-screen-width', '960', '-screen-height', '540',
        '-screen-fullscreen', '0', '-logFile', join(out, 'unity-' + id + '.log')], {
        cwd: dir, env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'),
          LP_NUM_THREADS: '4', DFW_SCENE: id, DFW_POSE: camera.join(','), DFW_OUTPUT: out, DFW_ARCHIVES: archives.join(',') },
      });
      const log = readFileSync(join(out, 'dfu-' + id + '.log'), 'utf8');
      if (!log.includes('Eye error') || !existsSync(join(out, 'dfu-' + id + '.png'))) throw new Error('Incomplete DFU capture ' + id);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkTextures(arena, rows) {
  const [palette, ...reference] = rows.trim().split(/\r?\n/);
  const local = [];
  for (const archive of archives) {
    const file = new TextureArchive(readFileSync(join(arena, textureFileName(archive))), archive);
    for (let record = 0; record < file.recordCount; record++) {
      const { width, height, data } = file.decode(record);
      local.push([archive, record, width, height, digest(data)].join('\t'));
    }
  }
  const differing = local.filter((row, i) => row !== reference[i]).map(row => row.split('\t').slice(0, 2).join(':'));
  return { archives, expected: reference.length, actual: local.length, differing,
    palette: digest(parsePalette(readFileSync(join(arena, 'ART_PAL.COL')))) === palette };
}
