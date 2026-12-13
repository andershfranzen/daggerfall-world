// Test adapter only. The runner compiles the pinned upstream readers and method
// bodies in a temporary directory. No Unity runtime, save files, or plugins.
using System;
using System.IO;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using DaggerfallConnect;
using DaggerfallConnect.Arena2;
using DaggerfallConnect.Save;
using DaggerfallWorkshop.Utility;
using UnityEngine;
using DaggerfallConnect.Utility;
using DaggerfallWorkshop.Game.Utility;

// The tested paths use only integer math, arrays, and the fields supplied here.
namespace UnityEngine {
    class TextAsset { public byte[] bytes { get { throw new NotSupportedException(); } } }
    static class Resources { public static T Load<T>(string name) where T : class { return null; } }
    static class Debug { public static void LogError(object msg) { throw new Exception(msg.ToString()); } }
    static class Mathf {
        public static int Abs(int x) { return Math.Abs(x); }
        public static float Floor(float x) { return (float)Math.Floor(x); }
        public static int Max(int a, int b) { return Math.Max(a, b); }
        public static int Clamp(int x, int lo, int hi) { return Math.Max(lo, Math.Min(x, hi)); }
    }
}
namespace DaggerfallWorkshop.Game {
    public enum LunarPhases { Full,HalfWane,HalfWax,New,None,OneWane,OneWax,ThreeWane,ThreeWax }
    class TextManager {
        public static readonly TextManager Instance = new TextManager();
        public string GetLocalizedText(string key) { throw new NotSupportedException(key); }
        public string[] GetLocalizedTextList(string key) {
            if (key != "dayNames") throw new NotSupportedException(key);
            return new [] {"0","1","2","3","4","5","6"};
        }
    }
}
namespace DaggerfallConnect {
    public class DFBitmap { public int Width, Height; public byte[] Data; }
}
namespace DaggerfallConnect.FallExe {
    public enum MagicItemTypes {}
    public enum EnchantmentTypes {}
    public struct DaggerfallEnchantment { public EnchantmentTypes type; public int param; }
    public class MagicItemTemplate {
        public long index;
        public string name;
        public MagicItemTypes type;
        public int group, groupIndex, uses, value, material;
        public DaggerfallEnchantment[] enchantments;
    }
}

namespace DaggerfallConnect.Utility {
    public struct DFPosition { public int X, Y; }
}
partial class MapsFile : Reference {
    public static DFPosition WorldCoordToMapPixel(int x, int z) { throw new NotSupportedException(); }
}
class TransportManager {
    public bool IsOnShip() { return false; }
    public struct ShipPosition { public int worldPosX, worldPosZ; }
    public ShipPosition BoardShipPosition { get { throw new NotSupportedException(); } }
}
public class FactionFile { public enum FactionRaces {} public enum GuildGroups { KnightlyOrder } }
class GuildManager {
    public bool FreeRooms;
    public GuildManager GetGuild(FactionFile.GuildGroups group) { return this; }
    public bool FreeTavernRooms() { return FreeRooms; }
}
class PlayerGPS {
    public DFPosition CurrentMapPixel;
    public static implicit operator bool(PlayerGPS gps) { return gps != null; }
    public int CurrentRegionIndex = 0;
    public bool HasCurrentLocation = true;
    public T GetComponent<T>() where T : new() { return new T(); }
}
class PlayerEnterExit { public bool IsPlayerInside = false; }
class DaggerfallUnity {
    public static DaggerfallUnity Instance = new DaggerfallUnity();
    public DaggerfallUnity ContentReader { get { return this; } }
    public MapsFile MapFileReader = new MapsFile();
    public string Arena2Path { get { throw new NotSupportedException(); } }
    public DaggerfallUnity WorldTime { get { return this; } }
    public DaggerfallDateTime DaggerfallDateTime = new DaggerfallDateTime();
    public static void LogMessage(string text, bool error) { throw new Exception(text); }
}
class PlayerEntity {
    public int LivePersonality, LiveEndurance, MaxHealth, MaxMagicka, Level;
    public int PriceAdjustment = 1000;
    public int Skill;
    public PlayerEntity Skills { get { return this; } }
    public PlayerEntity Stats { get { return this; } }
    public DFCareer Career = new DFCareer();
    public PlayerEntity[] RegionData { get { return new [] { this }; } }
    public short GetLiveSkillValue(DFCareer.Skills skill) {
        return (short)(Skill == -1 ? (int)skill * 3 : Skill);
    }
}
class EnemyEntity { public int Level; }
// Only the classic integer fields copied by ClassicEffectRecordToEffectSettings.
struct EffectSettings {
    public int DurationBase, DurationPlus, DurationPerLevel, ChanceBase, ChancePlus, ChancePerLevel;
    public int MagnitudeBaseMin, MagnitudeBaseMax, MagnitudePlusMin, MagnitudePlusMax, MagnitudePerLevel;
}
static class BaseEntityEffect { public static EffectSettings DefaultEffectSettings() { return new EffectSettings(); } }
class GameManager {
    public static GameManager Instance = new GameManager();
    public PlayerEntity PlayerEntity = new PlayerEntity();
    public GuildManager GuildManager = new GuildManager();
    public TransportManager TransportManager = new TransportManager();
    public PlayerGPS PlayerGPS = new PlayerGPS();
}

partial class Reference {
    static bool TryGetOverride<T>(string name, out T value) { value = default(T); return false; }
    PakFile climatePak = new PakFile(), politicPak = new PakFile();
    static PlayerEntity player = GameManager.Instance.PlayerEntity;

    // One row per input. The JavaScript runner supplies the input grid only.
    static void Emit(string group, params object[] fields) {
        Console.WriteLine(group + "|" + String.Join(",", fields));
    }
    static void Formula(string group, int[] a) {
        int n = a[0];
        switch (group) {
            case "attributes":
                Emit(group, MaxEncumbrance(n), MagicResist(n), HitPointsModifier(n), ToHitModifier(n),
                    DamageModifier(n), CalculateHandToHandMinDamage(n), CalculateHandToHandMaxDamage(n));
                break;
            case "magicka": Emit(group, SpellPoints(n, a[1] / 100f)); break;
            case "skills":
                var skill = (DFCareer.Skills)n;
                Emit(group, skill.ToString(), GetPrimaryStat(skill), GetAdvancementMultiplier(skill));
                break;
            case "advancement":
                Emit(group, CalculateSkillUsesForAdvancement(n, GetAdvancementMultiplier((DFCareer.Skills)a[1]), a[2] / 100f, a[3]));
                break;
            case "level": Emit(group, CalculatePlayerLevel(100, 100 + n)); break;
            case "recovery":
                player.MaxHealth = player.MaxMagicka = n;
                player.LiveEndurance = a[1];
                player.Skill = a[2];
                player.Career.RapidHealing = a[3] == 1 ? DFCareer.RapidHealingFlags.Always : 0;
                player.Career.NoRegenSpellPoints = a[4] == 1;
                Emit(group, CalculateHealthRecoveryRate(player), CalculateFatigueRecoveryRate(n), CalculateSpellPointRecoveryRate(player));
                break;
            case "calendar":
                var d = new DaggerfallDateTime();
                d.FromClassicDaggerfallTime((uint)n);
                Emit(group, d.Year, d.Month, d.DayOfMonth, d.Hour, d.Minute, d.DayName, d.DayOfYear, d.SeasonValue, d.IsNight ? 1 : 0);
                break;
            case "prices":
                player.PriceAdjustment = a[2];
                Emit(group, ApplyRegionalPriceAdjustment(n), CalculateCost(n, a[1]));
                break;
            case "trade":
                player.Skill = a[2]; player.LivePersonality = a[3];
                Emit(group, CalculateTradePrice(n, a[1], false), CalculateTradePrice(n, a[1], true));
                break;
            case "repairs": Emit(group, (int)Math.Ceiling(CalculateItemRepairTime(a[1], n) / 60.0)); break;
            case "law":
                player.Skill = n; player.Level = a[1];
                Emit(group, CalculateExteriorLockpickingChance(a[2], n), CalculatePickpocketingChance(player, null),
                    CalculatePickpocketingChance(player, new EnemyEntity { Level = a[2] }), CalculateShopliftingChance(player, a[1], a[2]));
                break;
            case "travel":
                GameManager.Instance.PlayerGPS.CurrentMapPixel = new DFPosition { X = n, Y = a[1] };
                GameManager.Instance.GuildManager.FreeRooms = a[9] == 1;
                var travel = new TravelTimeCalculator();
                var end = new DFPosition { X = a[2], Y = a[3] };
                int minutes = travel.CalculateTravelTime(end, a[4] == 1, a[5] == 1, a[6] == 1, a[7] == 1, a[7] == 2);
                travel.CalculateTripCost(minutes, a[5] == 1, a[8] == 1, a[6] == 1);
                Emit(group, minutes, travel.OceanPixels, travel.PiecesCost, travel.TotalCost);
                break;
            default: throw new Exception("Unknown case " + group);
        }
    }

    static void Cast(SpellRecord.SpellRecordData s, string mode, bool item) {
        try { Emit("casting", s.index, mode, CalculateCastingCost(s, item)); }
        catch (DivideByZeroException) { Emit("casting", s.index, mode, "DIV0"); }
    }

    // A separate probe, not an upstream call path. Records whose active effects have a zero
    // per-level divisor are passed through the pinned settings conversion with every component
    // enabled, then the unmodified casting formula runs on the converted values.
    static bool ZeroDivisor(SpellRecord.SpellRecordData s) {
        return s.effects.Any(e => e.type != -1 && (e.durationPerLevel < 1 || e.chancePerLevel < 1 || e.magnitudePerLevel < 1));
    }
    static void Normalized(SpellRecord.SpellRecordData s, string mode, bool item) {
        var copy = new SpellRecord.SpellRecordData { index = s.index, rangeType = s.rangeType, effects = (SpellRecord.EffectRecordData[])s.effects.Clone() };
        for (int i = 0; i < copy.effects.Length; i++) {
            if (copy.effects[i].type == -1) continue;
            var x = new Reference().ClassicEffectRecordToEffectSettings(copy.effects[i], true, true, true);
            copy.effects[i].durationBase = x.DurationBase; copy.effects[i].durationMod = x.DurationPlus;
            copy.effects[i].durationPerLevel = x.DurationPerLevel; copy.effects[i].chanceBase = x.ChanceBase;
            copy.effects[i].chanceMod = x.ChancePlus; copy.effects[i].chancePerLevel = x.ChancePerLevel;
            copy.effects[i].magnitudeBaseLow = x.MagnitudeBaseMin; copy.effects[i].magnitudeBaseHigh = x.MagnitudeBaseMax;
            copy.effects[i].magnitudeLevelBase = x.MagnitudePlusMin; copy.effects[i].magnitudeLevelHigh = x.MagnitudePlusMax;
            copy.effects[i].magnitudePerLevel = x.MagnitudePerLevel;
        }
        try { Emit("normalized", s.index, mode, CalculateCastingCost(copy, item)); }
        catch (DivideByZeroException) { Emit("normalized", s.index, mode, "DIV0"); }
    }

    struct RegionRecord { public DFRegion DFRegion; public FileProxy MapNames; }
    RegionRecord[] regions;
    void Archives(string dir) {
        foreach (var name in new [] { "MAPS.BSA", "BLOCKS.BSA", "ARCH3D.BSA" }) {
            var archive = new BsaFile();
            if (!archive.Load(Path.Combine(dir, name), FileUsage.UseDisk, true))
                throw new Exception("Cannot read " + name);
            for (int i = 0; i < archive.Count; i++) {
                string key = archive.DirectoryType == BsaFile.DirectoryTypes.NameRecord
                    ? archive.GetRecordName(i).ToUpperInvariant() : archive.GetRecordId(i).ToString();
                Emit("archives", name, i, (int)archive.DirectoryType, key, archive.GetRecordPosition(i), archive.GetRecordLength(i));
            }
            if (name != "MAPS.BSA") continue;
            regions = new RegionRecord[archive.Count / 4];
            for (int r = 0; r < regions.Length; r++) {
                var table = archive.GetRecordProxy(r * 4 + 2);
                var names = archive.GetRecordProxy(r * 4 + 3);
                if (table.Length == 0 || names.Length == 0) continue;
                regions[r].MapNames = names;
                var exterior = archive.GetRecordProxy(r * 4).GetReader();
                var dungeon = archive.GetRecordProxy(r * 4 + 1).GetReader();
                var reader = names.GetReader();
                ReadMapNames(ref reader, r);
                reader = table.GetReader();
                ReadMapTable(ref reader, r);
                var region = regions[r].DFRegion;
                for (int i = 0; i < region.LocationCount; i++) {
                    var entry = region.MapTable[i];
                    var pixel = LongitudeLatitudeToMapPixel(entry.Longitude, entry.Latitude);
                    Emit("locations", r, i, entry.MapId, (int)entry.LocationType, (int)entry.DungeonType,
                        entry.Discovered ? 1 : 0, entry.Longitude, entry.Latitude, pixel.X, pixel.Y,
                        Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(region.MapNames[i])));
                    var location = new DFLocation();
                    ReadMapPItem(ref exterior, r, i, ref location);
                    var layout = location.Exterior.ExteriorData;
                    Emit("exteriors", r, i, layout.Width, layout.Height, layout.PortTownAndUnknown, String.Join(",", layout.BlockNames));
                    dungeon.BaseStream.Position = 0;
                    ReadMapDItem(ref dungeon, r, ref location);
                    if (location.HasDungeon) {
                        var blocks = location.Dungeon.Blocks.Select(b =>
                            String.Join(",", b.X, b.Z, b.IsStartingBlock ? 1 : 0, b.BlockName));
                        Emit("dungeons", r, i, location.Exterior.RecordElement.Header.LocationId,
                            location.Dungeon.RecordElement.Header.LocationId, String.Join(",", blocks));
                    }
                }
            }
        }
    }

    void Installed(string dir) {
        Archives(dir);
        for (int i = 0; i < 18; i++) {
            var c = new ClassFile(Path.Combine(dir, "CLASS" + i.ToString("D2") + ".CFG")).Career;
            Emit("careers", c.HitPointsPerLevel, c.SpellPointMultiplierValue, c.AdvancementMultiplier, c.NoRegenSpellPoints ? 1 : 0,
                c.Strength, c.Intelligence, c.Willpower, c.Agility, c.Endurance, c.Personality, c.Speed, c.Luck,
                c.PrimarySkill1, c.PrimarySkill2, c.PrimarySkill3, c.MajorSkill1, c.MajorSkill2, c.MajorSkill3,
                c.MinorSkill1, c.MinorSkill2, c.MinorSkill3, c.MinorSkill4, c.MinorSkill5, c.MinorSkill6);
        }
        foreach (var m in new MagicItemsFile(Path.Combine(dir, "MAGIC.DEF")).MagicItemsList) {
            var fields = new List<int> { (int)m.type, m.group, m.groupIndex, m.uses, m.value, m.material };
            foreach (var e in m.enchantments) if ((int)e.type >= 0) { fields.Add((int)e.type); fields.Add(e.param); }
            Emit("items", String.Join(",", fields));
        }
        foreach (var s in DaggerfallSpellReader.ReadSpellsFile(Path.Combine(dir, "SPELLS.STD"))) {
            var fields = new List<int> { s.index, s.element, s.rangeType, s.cost, s.icon, s.spellName.StartsWith("!") ? 1 : 0 };
            foreach (var e in s.effects) fields.AddRange(new int[] {
                e.type, e.subType, e.durationBase, e.durationMod, e.durationPerLevel, e.chanceBase, e.chanceMod,
                e.chancePerLevel, e.magnitudeBaseLow, e.magnitudeBaseHigh, e.magnitudeLevelBase, e.magnitudeLevelHigh, e.magnitudePerLevel
            });
            Emit("spells", String.Join(",", fields));
            Cast(s, "item", true);
            foreach (int value in new [] {0, 25, 50, 75, 100, 110, -1}) {
                player.Skill = value;
                Cast(s, value.ToString(), false);
            }
            if (!ZeroDivisor(s)) continue;
            Normalized(s, "item", true);
            foreach (int value in new [] {0, 25, 50, 75, 100, 110, -1}) {
                player.Skill = value;
                Normalized(s, value.ToString(), false);
            }
        }
        if (!climatePak.Load(Path.Combine(dir, "CLIMATE.PAK")) || !politicPak.Load(Path.Combine(dir, "POLITIC.PAK")))
            throw new Exception("Missing PAK input");
        for (int y = 0; y < 500; y++) {
            byte[] c = new byte[1000], p = new byte[1000];
            for (int x = 0; x < 1000; x++) {
                c[x] = checked((byte)GetClimateIndex(x, y));
                p[x] = checked((byte)GetPoliticIndex(x, y));
            }
            Emit("climate", Convert.ToBase64String(c));
            Emit("politics", Convert.ToBase64String(p));
        }
    }

    static void Main(string[] args) {
        CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;
        if (args.Length != 0) DaggerfallUnity.Instance.MapFileReader.Installed(args[0]);
        string line;
        while ((line = Console.ReadLine()) != null) {
            var fields = line.Split(' ');
            Formula(fields[0], fields.Skip(1).Select(Int32.Parse).ToArray());
        }
    }
}
