// Test-only plugin for an isolated DFU 1.1.1 Linux player. Use the actual game
// scene, sky and lights. Only the viewpoint, opening UI, clock and weather are staged.
using System;
using System.Collections;
using System.IO;
using System.Security.Cryptography;
using BepInEx;
using DaggerfallConnect;
using DaggerfallConnect.Arena2;
using DaggerfallWorkshop;
using DaggerfallWorkshop.Game;
using DaggerfallWorkshop.Game.Utility;
using DaggerfallWorkshop.Utility;
using UnityEngine;
using UnityEngine.SceneManagement;

[BepInPlugin("dfw.visual.capture", "Visual Capture", "1.0")]
public class Capture : BaseUnityPlugin
{
    void Awake()
    {
        SceneManager.sceneLoaded += (scene, mode) => {
            if (scene.name == "DaggerfallUnityGame") new GameObject("Capture").AddComponent<CaptureScene>();
        };
    }
}

public class CaptureScene : MonoBehaviour
{
    readonly string id = Environment.GetEnvironmentVariable("DFW_SCENE");
    readonly string output = Environment.GetEnvironmentVariable("DFW_OUTPUT");
    string PathFor(string ext) { return Path.Combine(output, "dfu-" + id + "." + ext); }
    void Log(string text) { File.AppendAllText(PathFor("log"), text + "\n"); }

    // Hash only first-frame palette indices, before UV transforms or shading.
    void ReadTextures()
    {
        var path = DaggerfallUnity.Instance.Arena2Path;
        using (var hash = SHA256.Create())
        using (var rows = new StreamWriter(Path.Combine(output, "textures.tsv")))
        {
            var palette = new DFPalette(Path.Combine(path, "ART_PAL.COL"));
            var rgb = new byte[768];
            for (int i = 0; i < 256; i++)
            {
                rgb[3*i] = palette.GetRed(i);
                rgb[3*i+1] = palette.GetGreen(i);
                rgb[3*i+2] = palette.GetBlue(i);
            }
            rows.WriteLine(Convert.ToBase64String(hash.ComputeHash(rgb)));
            foreach (var archive in Environment.GetEnvironmentVariable("DFW_ARCHIVES").Split(new [] { ',' }))
            {
                var file = new TextureFile(Path.Combine(path, TextureFile.IndexToFileName(int.Parse(archive))), FileUsage.UseMemory, true);
                for (int r = 0; r < file.RecordCount; r++)
                {
                    var bitmap = file.GetDFBitmap(r, 0);
                    rows.WriteLine("{0}\t{1}\t{2}\t{3}\t{4}", archive, r, bitmap.Width, bitmap.Height,
                        Convert.ToBase64String(hash.ComputeHash(bitmap.Data)));
                }
            }
        }
    }

    IEnumerator Start()
    {
        // Preserve the cause in the private log even if the player suppresses Unity exceptions.
        var frames = CaptureFrames();
        while (true)
        {
            bool more;
            try { more = frames.MoveNext(); }
            catch (Exception e) { Log(e.ToString()); Application.Quit(1); yield break; }
            if (!more) yield break;
            yield return frames.Current;
        }
    }

    IEnumerator CaptureFrames()
    {
        StartGameBehaviour start;
        while (!(start = FindObjectOfType<StartGameBehaviour>()) || start.LastStartMethod != StartGameBehaviour.StartMethods.TitleMenu)
            yield return null;
        Log("Title menu");
        start.GodMode = true;
        start.StartMethod = StartGameBehaviour.StartMethods.NewCharacter;
        while (start.LastStartMethod != StartGameBehaviour.StartMethods.NewCharacter) yield return null;
        var g = GameManager.Instance;
        for (int i = 0; i < 24; i++)
        {
            yield return null;
            DaggerfallUI.Instance.PopToHUD();
            g.PauseGame(false);
        }

        g.WeatherManager.UpdateWeatherFromClimateArray = false;
        g.WeatherManager.SetWeather(0); // Sunny
        var clock = DaggerfallUnity.Instance.WorldTime.Now;
        clock.FromClassicDaggerfallTime(523440);
        var pe = g.PlayerEnterExit;
        var pose = Array.ConvertAll(Environment.GetEnvironmentVariable("DFW_POSE").Split(new [] { ',' }), float.Parse);
        Vector3 eye = new Vector3(pose[0], pose[1], -pose[2]);
        Transform origin;
        if (id == "hold")
        {
            origin = pe.Dungeon.transform;
            Log("Enter marker " + origin.InverseTransformPoint(pe.Dungeon.EnterMarker.transform.position).ToString("F4"));
            ReadTextures();
        }
        else
        {
            DaggerfallLocation loc;
            while (!(loc = g.StreamingWorld.CurrentPlayerLocationObject)) yield return null;
            Log("Location " + loc.Summary.LocationName);
            // StreamingWorld.UpdateLocation yields once for every placed RMB.
            for (int i = 0; i < loc.Summary.BlockWidth * loc.Summary.BlockHeight + 3; i++) yield return null;
            origin = loc.transform;
            if (id == "town")
            {
                var tile = TerrainHelper.GetLocationTerrainTileOrigin(loc.Summary.LegacyLocation);
                eye += new Vector3(tile.X * 6.4f + 257.6f, .05f, tile.Y * 6.4f + 180.8f);
            }
            else
            {
                foreach (var doors in loc.GetComponentsInChildren<DaggerfallStaticDoors>())
                {
                    foreach (var door in doors.Doors)
                    {
                        if (door.buildingKey != 263172) continue; // MARKAA00.RMB, 4,4, record 4
                        pe.IsPlayerInsideOpenShop = true;
                        pe.TransitionInterior(doors.transform, door);
                        break;
                    }
                    if (pe.Interior) break;
                }
                if (!pe.Interior) { Log("Shop missing"); Application.Quit(1); yield break; }
                origin = pe.Interior.transform;
                foreach (var npc in pe.Interior.GetComponentsInChildren<StaticNPC>())
                {
                    var feet = origin.InverseTransformPoint(npc.transform.position);
                    feet.y -= npc.GetComponent<Billboard>().Summary.Size.y / 2;
                    Log(string.Join(" ", "NPC", npc.Data.factionID, npc.Data.billboardArchiveIndex,
                        npc.Data.billboardRecordIndex, feet.x, feet.y, -feet.z));
                }
            }
        }
        var cam = g.MainCamera;
        g.PlayerMotor.enabled = false;
        g.PlayerObject.transform.position = origin.TransformPoint(eye - Vector3.up * .9f);
        g.PlayerMouseLook.SetFacing(origin.TransformDirection(Quaternion.Euler(0, pose[3], 0) * Vector3.forward));
        yield return new WaitForSecondsRealtime(2);
        DaggerfallUI.Instance.PopToHUD();
        g.PauseGame(false);
        DaggerfallUI.Instance.enabled = false;
        g.PlayerMouseLook.enabled = false;
        Camera.onPreCull += c => {
            if (c != cam) return;
            cam.transform.position = origin.TransformPoint(eye);
            cam.transform.rotation = origin.rotation * Quaternion.Euler(0, pose[3], 0);
            cam.fieldOfView = 70;
        };
        for (int i = 0; i < 8; i++) yield return new WaitForEndOfFrame();
        float error = Vector3.Distance(origin.InverseTransformPoint(cam.transform.position), eye);
        Log("Eye error (metres) " + error + " FOV " + cam.fieldOfView + " hour " + clock.Hour +
            " season " + clock.SeasonValue + " weather " + g.WeatherManager.PlayerWeather.WeatherType);
        if (error > .001f || clock.Hour != 12 || cam.fieldOfView != 70 || g.WeatherManager.PlayerWeather.WeatherType != 0) { Application.Quit(1); yield break; }
        var tex = new Texture2D(Screen.width, Screen.height, TextureFormat.RGB24, false);
        tex.ReadPixels(new Rect(0, 0, tex.width, tex.height), 0, 0);
        tex.Apply();
        File.WriteAllBytes(PathFor("png"), tex.EncodeToPNG());
        Application.Quit();
    }
}
