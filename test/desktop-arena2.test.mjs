// Desktop client: ARENA2 validation, read-only access and install detection (desktop/src/arena2.js).
// Fixture data only: synthetic files named like Daggerfall archives, never real game content.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  KEY_FILES, STEAM_APP_DIR, isGameFileName, isWithin, validateArena2Dir, createArena2Reader,
  candidateInstallDirs, steamRoots, parseSteamLibraries, detectArena2, resolveIgnoringCase,
} from '../desktop/src/arena2.js';

const bytes = (n, seed) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 7 + seed) & 0xff));
const ARCH = bytes(5000, 1);
const canSymlink = process.platform !== 'win32';
let tmp, install, arena2;

function writeArena2(dir, { skip = [] } = {}) {
  mkdirSync(dir, { recursive: true });
  const files = { 'ARCH3D.BSA': ARCH, 'BLOCKS.BSA': bytes(300, 2), 'MAPS.BSA': bytes(200, 3), 'ART_PAL.COL': bytes(776, 4), 'TEXTURE.000': bytes(64, 5), '$CUREVAM.QBN': bytes(32, 6) };
  for (const [name, data] of Object.entries(files)) if (!skip.includes(name)) writeFileSync(join(dir, name), data);
}

before(() => {
  tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'dfw-desktop-arena2-')));
  install = join(tmp, 'install');
  arena2 = join(install, 'arena2'); // lower case, as on a DOSBox or Linux copy
  writeArena2(arena2);
  writeFileSync(join(arena2, 'notes.md'), 'not a game file');
  writeFileSync(join(arena2, 'run.exe'), 'not a game file');
  mkdirSync(join(arena2, 'books'));
  writeFileSync(join(arena2, 'books', 'BOOK0000.TXT'), 'nested');
  writeFileSync(join(tmp, 'SECRET.BSA'), 'outside the folder');
  writeFileSync(join(install, 'SAVE.TXT'), 'sibling of ARENA2');
  if (canSymlink) {
    symlinkSync(join(tmp, 'SECRET.BSA'), join(arena2, 'LINK.BSA'));
    symlinkSync(tmp, join(arena2, 'UP.DAT'));
  }
});

after(() => rmSync(tmp, { recursive: true, force: true }));

test('game file names: 8.3 Daggerfall names only', () => {
  for (const n of ['ARCH3D.BSA', 'maps.bsa', 'TEXTURE.000', 'ART_PAL.COL', '$CUREVAM.QBN', 'DAGGER.SND', 'ANIM0001.VID', 'TEXT.RSC', 'FACTION.TXT']) assert.ok(isGameFileName(n), n);
  for (const n of [
    '', '.', '..', '../MAPS.BSA', 'a/MAPS.BSA', 'a\\MAPS.BSA', '/etc/passwd', 'C:\\MAPS.BSA', 'MAPS.BSA/', 'MAPS.BSA\0', 'MAPS.BSA\0.txt',
    'notes.md', 'run.exe', 'evil.js', 'config.json', '.BSA', 'MAPS', 'MAPS.', 'MAPS.BSAX', 'MA PS.BSA', '%2e%2e%2fMAPS.BSA', 'MAPS.BSA:stream',
    'AAAAAAAAAAAAAAAAAAAAAAAAA.BSA', 'CON.exe', null, undefined, 7, {}, ['MAPS.BSA'],
  ]) assert.equal(isGameFileName(n), false, String(n));
});

test('isWithin is strict containment', () => {
  assert.ok(isWithin('/a/b', '/a/b/c'));
  assert.equal(isWithin('/a/b', '/a/b'), false);
  assert.equal(isWithin('/a/b', '/a/bc'), false);
  assert.equal(isWithin('/a/b', '/a/b/../c'), false);
  assert.equal(isWithin('/a/b', '/x'), false);
});

test('validate: the ARENA2 folder itself, or an install folder above it (any letter case)', async () => {
  const direct = await validateArena2Dir(arena2);
  assert.deepEqual([direct.ok, direct.dir, direct.fileCount, direct.missing], [true, arena2, 6, []]);
  const above = await validateArena2Dir(install);
  assert.deepEqual([above.ok, above.dir], [true, arena2]);

  const dfu = join(tmp, 'unity');
  writeArena2(join(dfu, 'DaggerfallGameFiles', 'ARENA2'));
  assert.equal((await validateArena2Dir(dfu)).dir, join(dfu, 'DaggerfallGameFiles', 'ARENA2'));
  const steam = join(tmp, 'steamgame');
  writeArena2(join(steam, 'DF', 'DAGGER', 'ARENA2'));
  assert.equal((await validateArena2Dir(steam)).dir, join(steam, 'DF', 'DAGGER', 'ARENA2'));
});

test('validate: rejects folders that are not a complete ARENA2', async () => {
  const empty = join(tmp, 'empty');
  mkdirSync(empty);
  const none = await validateArena2Dir(empty);
  assert.equal(none.ok, false);
  assert.match(none.problem, /No Daggerfall game files/);
  assert.deepEqual(none.missing, [...KEY_FILES]);

  const partial = join(tmp, 'partial', 'ARENA2');
  writeArena2(partial, { skip: ['MAPS.BSA'] });
  const res = await validateArena2Dir(join(tmp, 'partial'));
  assert.equal(res.ok, false);
  assert.deepEqual(res.missing, ['MAPS.BSA']);
  assert.match(res.problem, /missing MAPS\.BSA/);

  for (const bad of [join(tmp, 'does-not-exist'), join(arena2, 'ARCH3D.BSA'), 'relative/path', '', null, undefined, 42, `${arena2}\0`]) {
    assert.equal((await validateArena2Dir(bad)).ok, false, String(bad));
  }
});

test('validate: key archives that are symlinks or directories do not count', { skip: !canSymlink }, async () => {
  const fake = join(tmp, 'fake', 'ARENA2');
  mkdirSync(fake, { recursive: true });
  writeFileSync(join(fake, 'ARCH3D.BSA'), ARCH);
  symlinkSync(join(tmp, 'SECRET.BSA'), join(fake, 'MAPS.BSA'));
  mkdirSync(join(fake, 'BLOCKS.BSA'));
  const res = await validateArena2Dir(fake);
  assert.equal(res.ok, false);
  assert.deepEqual(res.missing.sort(), ['BLOCKS.BSA', 'MAPS.BSA']);
});

test('manifest: regular top-level game files only', async () => {
  const m = await createArena2Reader(arena2).manifest();
  assert.equal(m.name, 'arena2');
  assert.deepEqual(m.files.map((f) => f.name), ['$CUREVAM.QBN', 'ARCH3D.BSA', 'ART_PAL.COL', 'BLOCKS.BSA', 'MAPS.BSA', 'TEXTURE.000']);
  assert.deepEqual(m.missing, []);
  const arch = m.files.find((f) => f.name === 'ARCH3D.BSA');
  assert.equal(arch.size, 5000);
  assert.ok(Number.isInteger(arch.mtime) && arch.mtime > 0);
  assert.equal(JSON.stringify(m).includes(tmp), false, 'the listing never carries an absolute path');
});

test('read: exact byte ranges of listed files', async () => {
  const r = createArena2Reader(arena2);
  assert.deepEqual(Buffer.from(await r.read('ARCH3D.BSA', 0, 5000)), ARCH);
  assert.deepEqual(Buffer.from(await r.read('ARCH3D.BSA', 100, 356)), ARCH.subarray(100, 356));
  assert.deepEqual(Buffer.from(await r.read('ARCH3D.BSA', 4999, 5000)), ARCH.subarray(4999));
  assert.equal((await r.read('ARCH3D.BSA', 10, 10)).byteLength, 0);
  assert.deepEqual(Buffer.from(await r.read('$CUREVAM.QBN', 0, 32)), bytes(32, 6));
});

test('read: path traversal and anything outside the folder is refused', async () => {
  const r = createArena2Reader(arena2);
  await r.manifest();
  const outside = [
    '../SECRET.BSA', '..\\SECRET.BSA', '../../SECRET.BSA', '../SAVE.TXT', 'books/BOOK0000.TXT', 'books\\BOOK0000.TXT',
    './ARCH3D.BSA', 'arena2/ARCH3D.BSA', join(arena2, 'ARCH3D.BSA'), join(tmp, 'SECRET.BSA'), '/etc/passwd', 'C:\\Windows\\win.ini',
    '%2e%2e%2fSECRET.BSA', '..%2fSECRET.BSA', 'ARCH3D.BSA\0', 'ARCH3D.BSA\0/../../SECRET.BSA', 'ARCH3D.BSA/..', '..', '.', '',
    'notes.md', 'run.exe', 'SECRET.BSA', 'BOOK0000.TXT', 'SAVE.TXT', 'arch3d.bsa', // not in the listing (exact names only)
    null, undefined, 0, {}, ['ARCH3D.BSA'], { toString: () => 'ARCH3D.BSA' },
  ];
  for (const name of outside) {
    await assert.rejects(r.read(name, 0, 1), RangeError, `must refuse ${JSON.stringify(name)}`);
  }
});

test('read: symlinks inside the folder are neither listed nor followed', { skip: !canSymlink }, async () => {
  const r = createArena2Reader(arena2);
  const m = await r.manifest();
  assert.equal(m.files.some((f) => f.name === 'LINK.BSA' || f.name === 'UP.DAT'), false);
  await assert.rejects(r.read('LINK.BSA', 0, 4), RangeError);
  await assert.rejects(r.read('UP.DAT', 0, 4), RangeError);

  // A listed file swapped for a symlink after the listing (time-of-check/time-of-use) is refused too.
  const dir = join(tmp, 'swap', 'ARENA2');
  writeArena2(dir);
  const swap = createArena2Reader(dir);
  await swap.manifest();
  renameSync(join(dir, 'MAPS.BSA'), join(dir, 'MAPS.OLD'));
  symlinkSync(join(tmp, 'SECRET.BSA'), join(dir, 'MAPS.BSA'));
  await assert.rejects(swap.read('MAPS.BSA', 0, 4));
});

test('read: a folder that is itself a symlink still confines reads to its real location', { skip: !canSymlink }, async () => {
  const link = join(tmp, 'linked-arena2');
  symlinkSync(arena2, link);
  const res = await validateArena2Dir(link);
  assert.deepEqual([res.ok, res.dir], [true, arena2]);
  const r = createArena2Reader(link);
  assert.deepEqual(Buffer.from(await r.read('ARCH3D.BSA', 0, 16)), ARCH.subarray(0, 16));
  await assert.rejects(r.read('../SECRET.BSA', 0, 1), RangeError);
});

test('read: invalid ranges are refused', async () => {
  const r = createArena2Reader(arena2);
  for (const [a, b] of [[-1, 4], [4, 2], [0, 5001], [4999, 5002], [0.5, 4], [0, NaN], [0, Infinity], ['0', 4], [0, '4'], [null, 4], [undefined, undefined], [0, 2 ** 53]]) {
    await assert.rejects(r.read('ARCH3D.BSA', a, b), RangeError, `${a}-${b}`);
  }
  assert.throws(() => createArena2Reader('relative'), TypeError);
});

test('steam library file parsing', () => {
  const vdf = `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"C:\\\\Program Files (x86)\\\\Steam"\n\t\t"label"\t\t""\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"D:\\\\SteamLibrary"\n\t}\n\t"2"\n\t{\n\t\t"path"\t\t"/mnt/games/SteamLibrary"\n\t}\n}`;
  assert.deepEqual(parseSteamLibraries(vdf), ['C:\\Program Files (x86)\\Steam', 'D:\\SteamLibrary', '/mnt/games/SteamLibrary']);
  assert.deepEqual(parseSteamLibraries(''), []);
  assert.deepEqual(parseSteamLibraries(null), []);
  assert.deepEqual(parseSteamLibraries('"path" "/a"\n"path" "/a"'), ['/a']);
});

test('candidate install folders: Windows (Steam, GOG, Bethesda.net, Daggerfall Unity, DOS)', () => {
  const env = { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files', SystemDrive: 'C:' };
  const list = candidateInstallDirs({ platform: 'win32', env, home: 'C:\\Users\\Player', steamLibraries: ['E:\\Games\\SteamLibrary'] });
  const paths = list.map((c) => c.path);
  for (const want of [
    `C:\\Program Files (x86)\\Steam\\steamapps\\common\\${STEAM_APP_DIR}`,
    `E:\\Games\\SteamLibrary\\steamapps\\common\\${STEAM_APP_DIR}`,
    `D:\\SteamLibrary\\steamapps\\common\\${STEAM_APP_DIR}`,
    'C:\\GOG Games\\Daggerfall',
    'C:\\Program Files (x86)\\GOG Galaxy\\Games\\Daggerfall',
    `C:\\Program Files (x86)\\Bethesda.net Launcher\\games\\${STEAM_APP_DIR}`,
    'C:\\DAGGER',
    'C:\\Users\\Player\\Documents\\DaggerfallGameFiles',
    'D:\\Games\\Daggerfall',
  ]) assert.ok(paths.includes(want), `missing ${want}`);
  assert.equal(list.find((c) => c.path === 'C:\\GOG Games\\Daggerfall').source, 'GOG');
  assert.ok(list[0].source === 'Steam', 'Steam is tried first');
});

test('candidate install folders: macOS', () => {
  const paths = candidateInstallDirs({ platform: 'darwin', env: {}, home: '/Users/player' }).map((c) => c.path);
  for (const want of [
    `/Users/player/Library/Application Support/Steam/steamapps/common/${STEAM_APP_DIR}`,
    '/Users/player/Documents/DaggerfallGameFiles',
    '/Users/player/Games/Daggerfall',
    '/Applications/Daggerfall',
    '/Users/player/Library/Application Support/Daggerfall Unity/DaggerfallGameFiles',
    '/Users/player/.wine/drive_c/DAGGER',
  ]) assert.ok(paths.includes(want), `missing ${want}`);
});

test('candidate install folders: Linux (Steam, Flatpak, Proton, GOG, Heroic, Lutris, Wine, home)', () => {
  const list = candidateInstallDirs({ platform: 'linux', env: { XDG_DATA_HOME: '/home/p/.local/share' }, home: '/home/p', steamLibraries: ['/mnt/ssd/SteamLibrary'] });
  const paths = list.map((c) => c.path);
  for (const want of [
    `/home/p/.local/share/Steam/steamapps/common/${STEAM_APP_DIR}`,
    `/home/p/.steam/steam/steamapps/common/${STEAM_APP_DIR}`,
    `/home/p/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/common/${STEAM_APP_DIR}`,
    `/mnt/ssd/SteamLibrary/steamapps/common/${STEAM_APP_DIR}`,
    '/home/p/.local/share/Steam/steamapps/compatdata/1812390/pfx/drive_c/DAGGER',
    '/home/p/GOG Games/Daggerfall',
    '/home/p/Games/Heroic/Daggerfall',
    '/home/p/Games/DaggerfallGameFiles',
    '/home/p/DAGGER',
    '/home/p/.wine/drive_c/DAGGER',
    '/usr/share/games/daggerfall',
  ]) assert.ok(paths.includes(want), `missing ${want}`);
  assert.equal(new Set(paths).size, paths.length, 'no duplicates');
  assert.ok(paths.every((p) => p.startsWith('/')), 'absolute paths only');
});

test('candidates are pure, tolerate a missing home, and steam roots follow the platform', () => {
  assert.doesNotThrow(() => candidateInstallDirs({ platform: 'linux', env: {}, home: '' }));
  assert.doesNotThrow(() => candidateInstallDirs({ platform: 'win32', env: {}, home: '' }));
  assert.ok(candidateInstallDirs({ platform: 'win32', env: {}, home: '' }).every((c) => /^[A-Z]:\\/.test(c.path)));
  assert.deepEqual(steamRoots({ platform: 'darwin', env: {}, home: '/Users/p' }), ['/Users/p/Library/Application Support/Steam']);
  assert.ok(steamRoots({ platform: 'win32', env: {}, home: '' }).includes('C:\\Program Files (x86)\\Steam'));
});

test('detect: finds installs in a fake home, via Steam libraries too, and reports each once', { skip: process.platform === 'win32' }, async () => {
  const home = join(tmp, 'home');
  // GOG-style install, a loose lower-case copy, and a Steam library on "another disk".
  writeArena2(join(home, 'GOG Games', 'Daggerfall', 'ARENA2'));
  writeArena2(join(home, 'games', 'daggerfall', 'arena2'));
  const lib = join(tmp, 'disk2', 'SteamLibrary');
  writeArena2(join(lib, 'steamapps', 'common', STEAM_APP_DIR, 'DF', 'DAGGER', 'ARENA2'));
  const steam = join(home, '.local', 'share', 'Steam');
  mkdirSync(join(steam, 'steamapps'), { recursive: true });
  writeFileSync(join(steam, 'steamapps', 'libraryfolders.vdf'), `"libraryfolders"\n{\n"0"\n{\n"path"\t"${lib}"\n}\n}`);
  mkdirSync(join(home, 'Documents', 'Daggerfall'), { recursive: true }); // present but empty: not reported

  const found = await detectArena2({ platform: 'linux', env: {}, home });
  const dirs = found.map((f) => f.dir);
  assert.deepEqual(dirs, [
    join(lib, 'steamapps', 'common', STEAM_APP_DIR, 'DF', 'DAGGER', 'ARENA2'),
    join(home, 'GOG Games', 'Daggerfall', 'ARENA2'),
    join(home, 'games', 'daggerfall', 'arena2'),
  ]);
  assert.deepEqual(found.map((f) => f.source), ['Steam', 'GOG', 'Home folder']);
  assert.ok(found.every((f) => f.fileCount === 6));
  assert.deepEqual(await detectArena2({ platform: 'linux', env: {}, home: join(tmp, 'empty-home') }), []);
  assert.equal((await detectArena2({ platform: 'linux', env: {}, home, limit: 1 })).length, 1);
});

test('resolveIgnoringCase follows names in any letter case and stops at missing ones', async () => {
  assert.equal(await resolveIgnoringCase(tmp, ['INSTALL', 'ARENA2']), arena2);
  assert.equal(await resolveIgnoringCase(tmp, ['install', 'nope']), null);
  assert.equal(await resolveIgnoringCase(join(tmp, 'missing'), ['x']), null);
});
