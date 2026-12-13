# Comparing game views with Daggerfall Unity

The optional visual test runs the real browser client against an in-memory game server on a random loopback port. Its independent reference is the **Linux x86-64 Daggerfall Unity 1.1.1 player**, running under Xvfb. Both load the operator's own classic game files. Screenshots, logs, downloaded releases and browser baselines stay in ignored directories. Keep them out of source, deployment images and public sites.

## Running it

Use Node 22.13 or later, `npm ci`, and the same ARENA2 directory as the [installed checks](fidelity.md). For Unity, use an installation with a directory named `arena2` or `ARENA2` under the game root. The default here is `gamedata/DaggerfallGameFiles/arena2`. Set `ARENA2_DIR` to an absolute path for another installation.

The optional browser tool lives outside the application dependency tree. Chromium needs its normal Linux runtime libraries. The Unity run additionally needs Mono with `mcs`, `unzip`, `timeout`, `xvfb-run`, `xauth`, OpenGL and `curl` for the first download. This checkout also supports Mono installed under `.ref/mono/root/usr`.

```sh
npm install --prefix .ref/visual --no-save playwright-core@1.65.2
node .ref/visual/node_modules/playwright-core/cli.js install chromium --only-shell

# Just the browser, including separate HUD and WebGL captures
npm run parity:visual

# Render both games. Downloads the pinned releases if absent.
npm run parity:visual -- --dfu --fetch

# After reviewing, record a private browser baseline, then test another run.
npm run parity:visual -- --cached --record
npm run parity:visual -- --cached --check

# Capture three additional viewpoints, review the comparison, then record and check.
npm run parity:visual -- --alternate --dfu
npm run parity:visual -- --alternate --cached --record
npm run parity:visual -- --alternate --cached --check
```

Each run covers three views. Run both sets for six matched viewpoints. The `--alternate` flag selects the second camera in each location and uses `visual-alternate-current/`, `visual-alternate-reference/` and `visual-alternate-baseline/` under `progress/screenshots/agents/`. It leaves the original captures and fingerprints intact. Include the flag again on every replay of the second set.

For browser-only regression testing, omit `--cached` on both commands. Use `--dfu` again to start fresh Unity processes from the verified ZIPs without a network request. `--cached` reuses a complete set of local captures from that run. It checks the reference PNGs, placement logs, texture table, plugin code, releases, scene recipes and a subset of data files. Hashes detect changes to these inputs. They cannot authenticate the source of a manually altered cache or identify changes to unsampled data.

Read `progress/screenshots/agents/visual-current/report.json` for the last run's modes, failures, cameras, material counts, lighting, texture and NPC results. The `hold`, `town` and `shop` PNGs show the WebGL framebuffer. The corresponding `-hud.png` screenshots include the live interface and can show different chat, timers or inventory. Only the framebuffer images are scored. A DFU comparison writes `dfu-comparison.png`, and a browser regression check writes `regression.png`. Both show the two views and an amplified difference at half resolution. Scores use all 960 × 540 pixels.

Unity captures and logs are in the sibling `visual-reference/` directory. Browser baselines live separately under `visual-baseline/`. A check requires an existing baseline and matching data fingerprint and Chromium version. Recording refuses to overwrite a baseline. To accept an intentional change, inspect the difference sheet and report, rename the old baseline directory, then record and check again. A new capture overwrites the corresponding current results. Preserve evidence you want to compare later.

## How the scenes are staged

The [browser driver](../tools/parity/visual/browser.mjs) creates a disposable character through the game's character actions. It starts at the real opening and uses the server's portal transfer service for the other locations. It pins the disposable server’s atmosphere feature to noon so the shop follows its normal opening hours even during overnight runs. It fixes the weather in the client clock event before the scene loads and supplies a fixed camera through the client’s view transform. It waits for the correct location, scenery, season and shopkeeper sprite before reading the frame. The camera, clock and transfers are test fixtures. The route says nothing about a player's ability to walk to each spot.

The [reference launcher](../tools/parity/visual/dfu.mjs) verifies SHA-256 for the [DFU release](https://github.com/Interkarma/daggerfall-unity/releases/tag/v1.1.1) and the [BepInEx 5.4.23.6 loader](https://github.com/BepInEx/BepInEx/releases/tag/v5.4.23.6) before extracting them into a temporary directory. The [capture plugin](../tools/parity/visual/Capture.cs) starts a new character in an isolated profile for each scene, dismisses the opening UI, sets the camera and reads the final Unity frame. It marks the shop open and uses the DFU door transition. The plugin uses the game's own scene, materials, lights, NPCs and texture readers. There are no World of Daggerfall replacements. This comparison measures a scripted DFU session and does not establish how the original DOS game renders.

Both views use winter noon on 4 Morning Star, clear weather, a vertical field of view of 70° and a level camera. Coordinates below are metres in browser scene space. DFU mirrors Z, adds the town's terrain tile origin and street spawn offset, and transforms the shop view through the building's rotated local frame. The shop cameras are lowered to show the seated merchant. A DFU camera position error over 1 mm fails the run.

| Scene | Map pixel | Camera (x, y, z) | Direction |
| --- | --- | --- | --- |
| Privateer's Hold, opening tunnel | 109, 158 | 12.75, 1.62, −41.8 | South |
| Gothway Garden, winter street | 109, 159 | 0, 1.595, 0 | North |
| Daggerfall, The Emperor's Potions, block 4,4 record 4 | 207, 213 | −0.8, 1.17, −1.9 | North in the room |

The alternate set uses the same locations, with yaw measured clockwise from north. The second shop view looks diagonally toward the merchant and the display shelves.

| Alternate viewpoint | Camera (x, y, z) | Yaw | Measured regions |
| --- | --- | ---: | --- |
| Hold, five metres farther down the tunnel | 12.75, 1.62, −36.8 | 180° | Left wall, enlarged doorway, floor |
| Gothway Garden, looking across the street | 0, 1.595, −6 | 60° | Windows, pine, roof |
| The Emperor’s Potions, oblique view | −2.15, 1.35, −1.7 | 35° | Lamp, merchant, right side of the room |

## Reading the results

The [metrics](../tools/parity/visual/metrics.mjs) use mean absolute RGB channel error on a 0–255 scale. A pixel counts as changed if any channel differs by more than 12. Luma uses the display-referred Rec. 709 coefficients. Contrast is the standard deviation of luma in the specified region. The comparison does no brightness normalization or automatic image alignment.

- **Browser regression** fails above 1.5 mean absolute error or 2% changed pixels. A low-contrast or blank full frame also fails. Small changes from animated lights, foliage and moving NPCs can occur.
- **DFU comparison** enforces broader review limits of 8, 24 and 17 mean absolute error for the Hold, street and shop respectively. Both sets use the same limits. The Hold also needs visible contrast in the doorway and a brighter left wall than floor. The alternate shop’s counter region must retain at least half the reference contrast. These are engineering limits for these particular views. Passing them allows visible differences.
- **Texture decoding** checks the 256 RGB palette entries and first-frame width, height and SHA-256 of palette indices for every record in 22 selected texture archives. This excludes later animation frames, UV layout, material choice, texture filtering and lighting.
- **NPC placement** compares the active shopkeeper's faction, archive, record and local foot position within 1 mm. Unity positions the billboard by its centre, so the check subtracts half its height. The browser must have submitted the sprite for drawing. The comparison excludes moving crowds and quest substitutions.

In the reviewed local run, the same Unity images were used for both measurements of each lighting change.

| Scene | RGB error before | RGB error after | Remaining visible difference |
| --- | ---: | ---: | --- |
| Privateer's Hold | 15.025 | 4.247 | The distant doorway has less contrast and the floor looks smoother. |
| Gothway Garden | 34.035 | 16.321 | Sky projection, daylight windows and some roof and tree details still differ. |
| The Emperor's Potions | — | 10.159 | The browser has a cooler tint and different lamp and fireplace shading. |

The Hold's left-wall luma rose from 16.13 to 32.30 against DFU's 33.19. Floor luma fell from 31.53 to 16.08 against 14.90. Doorway contrast rose from 0 to 2.14 against 6.49. Gothway Garden's facade went from 67.16 to 37.91 against 37.63. All 309 first frames and the palette matched. The merchant was faction 510 with sprite 182:16 at approximately (−0.8, 0, −3.8) in both games. A second browser run changed 0.002% of the town pixels above threshold and none in the other two views.

In the reviewed alternate run, full-frame RGB errors were 4.457 for the Hold, 17.787 for the street and 13.469 for the shop. The closer doorway had contrast 5.37 against Unity’s 8.25. The street view shows darker windows and a brighter pine in the browser. The oblique shop view revealed the back of an adjoining wall covering the right end of the counter. This passed the full-frame limit. The renderer now culls back faces on the primary mesh of building interiors with counterclockwise winding. Later passes, including billboards, remain two-sided. The shop error dropped from 13.469 to 11.410. Contrast in the `rightWall` region rose from 5.68 to 12.78 against Unity’s 20.31. The original shop view stayed pixel-identical. Eight additional angles in the same room showed at most six changed pixels above threshold per image. Other interiors have not been compared from those angles.

The pre-fix alternate baseline was archived separately before recording the corrected view. The alternate replay showed 0% of pixels over the change threshold in all three views. The original camera set kept its previous baseline.

Run `node --test test/parity-visual.test.mjs` for the portable metric and malformed-data tests. Those tests use synthetic pixels and tiny fixture archives. They do not launch either game.
