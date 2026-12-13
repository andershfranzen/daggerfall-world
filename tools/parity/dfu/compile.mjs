// Download only reviewed MIT sources when explicitly requested. Never compile
// an unpinned file, and never run an executable from the game directory.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const sources = JSON.parse(readFileSync(new URL('sources.json', import.meta.url)));
const root = new URL('../../../', import.meta.url);
const cache = new URL('.ref/dfu/', root);

function verifiedFiles(fetch) {
  const files = {};
  if (fetch) mkdirSync(cache, { recursive: true });
  for (const [path, hash] of Object.entries(sources.files)) {
    const name = basename(path);
    const file = new URL(name, cache);
    if (!existsSync(file) && !fetch) throw new Error('Missing ' + name + '. Run npm run parity:dfu -- --fetch');
    const bytes = existsSync(file) ? readFileSync(file) : execFileSync('curl', [
      '-fsSL', '--max-time', '45', '--retry', '2',
      'https://raw.githubusercontent.com/Interkarma/daggerfall-unity/' + sources.revision + '/' + path,
    ]);
    if (createHash('sha256').update(bytes).digest('hex') !== hash) throw new Error('Unexpected reference source digest for ' + name);
    if (!existsSync(file)) writeFileSync(file, bytes, { flag: 'wx' });
    files[name] = bytes.toString('utf8');
  }
  return files;
}

// Only the pinned files are supported. Each selected member ends at the next
// closing brace with matching indentation. Copy its complete body verbatim.
function member(text, name, signature = '') {
  const methods = text.match(new RegExp('^        (?:public|private) (?:static )?[\\w.]+ ' + name + '\\([^\\n]*\\n[\\s\\S]*?^        }', 'gm'))?.filter(method => method.split('\n', 1)[0].includes(signature));
  if (methods?.length !== 1) throw new Error('Missing or ambiguous reference method ' + name);
  return methods[0];
}

function compile(files, dir) {
  const methods = [
    'MaxEncumbrance', 'MagicResist', 'HitPointsModifier', 'ToHitModifier', 'DamageModifier', 'SpellPoints',
    'CalculateHandToHandMinDamage', 'CalculateHandToHandMaxDamage', 'CalculatePlayerLevel', 'CalculateSkillUsesForAdvancement',
    'CalculateHealthRecoveryRate', 'HealingRateModifier', 'CalculateFatigueRecoveryRate', 'CalculateSpellPointRecoveryRate',
    'CalculateExteriorLockpickingChance', 'CalculatePickpocketingChance', 'CalculateShopliftingChance',
    'ApplyRegionalPriceAdjustment', 'CalculateCost', 'CalculateTradePrice', 'CalculateItemRepairTime',
    'CalculateCastingCost', 'getCostFromSettings',
  ].map(name => member(files['FormulaHelper.cs'], name));
  methods.push(member(files['DaggerfallSkills.cs'], 'GetPrimaryStat', 'DFCareer.Skills'));
  methods.push(member(files['DaggerfallSkills.cs'], 'GetAdvancementMultiplier'));
  // Upstream conversion of classic records to live effect settings clamps each per-level divisor.
  methods.push(member(files['EntityEffectBroker.cs'], 'ClassicEffectRecordToEffectSettings'));
  const maps = files['MapsFile.cs'];
  for (const name of ['GetClimateIndex', 'GetPoliticIndex', 'LongitudeLatitudeToMapPixel', 'ReadMapNames', 'ReadMapTable',
    'ReadLocationCount', 'ReadMapPItem', 'ReadMapDItem', 'ReadLocationRecordElement']) methods.push(member(maps, name));
  methods.push(member(maps, 'ResolveRmbBlockName', 'byte blockIndex'));
  methods.push(maps.match(/^        private readonly string\[\] rmbBlockPrefixes[\s\S]*?^        private readonly string\[\] rdbBlockLetters.*;/m)[0]);
  methods.push(maps.match(/^        private struct DungeonOffset[\s\S]*?^        }/m)[0]);
  const units = ['DFLocation', 'DFRegion', 'BsaFile', 'PatchList', 'TravelTimeCalculator', 'FileProxy', 'DFCareer', 'ClassFile', 'MagicItemsFile', 'PakFile', 'DaggerfallDateTime'].map(name => {
    const file = name + '.cs';
    writeFileSync(join(dir, file), files[file]);
    return join(dir, file);
  });
  // Exclude the unrelated save-tree wrapper and JSON serializer.
  const spell = files['SpellRecord.cs'];
  const types = spell.slice(spell.indexOf('        [Serializable]'));
  const spellReader = files['DaggerfallSpellReader.cs'].split('#region json')[0].replace('using FullSerializer;', '');
  const source = [
    readFileSync(new URL('Bridge.cs', import.meta.url), 'utf8'),
    'partial class Reference {', ...methods, '}',
    'partial class MapsFile {', files['MapsFile.cs'].match(/^        public enum Climates[\s\S]*?^        }/m)[0], '}',
    'namespace DaggerfallConnect.Save { public class SpellRecord {', types,
  ].join('\n');
  writeFileSync(join(dir, 'Reference.cs'), source);
  writeFileSync(join(dir, 'Reader.cs'), spellReader + '\n} }\n');
  const exe = join(dir, 'Reference.exe');
  const args = ['-langversion:7.2', '-out:' + exe, ...units, join(dir, 'Reader.cs'), join(dir, 'Reference.cs')];
  const local = new URL('.ref/mono/root/usr/', root);
  const localMono = new URL('bin/mono-sgen', local);
  if (!existsSync(localMono)) {
    execFileSync('mcs', args, { stdio: 'inherit' });
    return { command: 'mono', exe, env: process.env };
  }
  const lib = fileURLToPath(new URL('lib/mono/4.5/', local));
  const env = { ...process.env, MONO_PATH: lib, MONO_CFG_DIR: fileURLToPath(new URL('../etc', local)), LD_LIBRARY_PATH: fileURLToPath(new URL('lib', local)) };
  execFileSync(fileURLToPath(localMono), [join(lib, 'mcs.exe'), ...args], { env, stdio: 'inherit' });
  return { command: fileURLToPath(localMono), exe, env };
}

export function referenceRows(input, arena2, fetch = false) {
  const files = verifiedFiles(fetch);
  const temp = mkdtempSync(join(tmpdir(), 'dfw-dfu-'));
  try {
    const { command, exe, env } = compile(files, temp);
    const output = execFileSync(command, [exe, ...(arena2 ? [arena2] : [])], { env, input, encoding: 'utf8', maxBuffer: 16 << 20 });
    return { output, weather: JSON.parse(files['WeatherTable.json']), starting: JSON.parse(files['StartingSpells.txt']) };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
