# Checking Daggerfall fidelity

**The standard checks run without a DOS executable.** They establish whether Daggerfall World reads the supplied game files consistently with Daggerfall Unity (DFU), agrees on selected rules and still passes the project's own gameplay tests. The original DOS runtime remains unmeasured. DFU is a separate implementation and some project code was translated from it, so both can share the same mistakes.

## Reproduce the checks

Use Node 22.13 or later and run `npm ci`. Keep the installation, saves, captures and generated reports private. Git and the Docker build exclude `gamedata/`, `.ref/` and `progress/`.

| Command | What it checks | Local output under `progress/parity/` |
| --- | --- | --- |
| `npm run parity` | Offline comparison of 13 rule and table groups with [reviewed DFU hashes](../tools/parity/dfu/checksums.json), plus the [project's own regression snapshot](../tools/parity/local-baseline.json) and test citations. CI also runs `npm test`. | `portable/` |
| `npm run parity:installed` | Adds 12 groups using original game files, a classic world audit, a quest census and [selected tests](../tools/parity/register.mjs). A difference or incomplete test run fails this check. | `classic/` |
| `npm run parity:journey` | Runs the four real-time [level-one journeys](natural-opening.md) on local WebSocket servers. | `journey/journey.tap` |
| `npm run parity:multiplayer` | Tests a private delivery and contested loot with two accounts, 200 moving guests and a cold restart. Add `-- --active-accounts` to replace three guests with signed-in characters. See [measurements and limitations](performance-validation.md#five-account-exercise). | `multiplayer/report.json` |
| `npm run parity:visual -- --dfu` | Captures three fixed camera views using both renderers (add `--alternate` for the other three), then compares local texture decoding, palette and shopkeeper placement. See [setup and browser baselines](visual-parity.md). | Separate private output under `progress/screenshots/agents/visual-current/` |
| `npm run parity:dfu -- --fetch` | Downloads missing pinned upstream sources and tables, verifies their hashes, compiles the reference and compares rows directly. Omit `--fetch` to use the verified cache. Add `--portable` to omit the installed files. | `dfu/` or `dfu-portable/` |

Set `ARENA2_DIR` to an absolute directory to override `gamedata/DaggerfallGameFiles/arena2`. Each mode replaces its own latest results. Archive reports before repeating a run you need to preserve. For the portable and installed checks, read `report.md` for coverage and next checks and `report.json` for values, changes and errors. Installed runs also produce `world.log`, `world/classic/summary.json`, `quests.json` and `foundation.log`. Direct C# runs write JSON and print their results to the console.

## Independent comparison without DOS

The reference is [Daggerfall Unity 1.1.1 at 3d85a283](https://github.com/Interkarma/daggerfall-unity/tree/3d85a283672a4955e32992097ea7719e896dbadb), the revision already cited in this project. The installed `VERSTR.DAT` identifies build 213. That is a data marker and cannot establish the version of an executable.

The [reference runner](../tools/parity/dfu/compile.mjs) verifies the [SHA-256 manifest](../tools/parity/dfu/sources.json) before compiling complete readers and selected unmodified method bodies. [Daggerfall Workshop's MIT licence](https://github.com/Interkarma/daggerfall-unity/blob/3d85a283672a4955e32992097ea7719e896dbadb/LICENSE) is cached with the source under `.ref/dfu/`. The [C# adapter](../tools/parity/dfu/Bridge.cs) supplies fixed actor data, simple Unity math operations and access to the files. It runs without a Unity scene, mods or a saved character. The reference receives the [input grid](../tools/parity/dfu/cases.mjs) and reads its own data. The [project adapter](../tools/parity/dfu/local.mjs) calls production JavaScript functions separately.

| Scope on the reviewed data | Compared fields and limits |
| --- | --- |
| 21,787 portable cases | Attribute modifiers, magicka, skills, advancement, levels, recovery, calendar, prices, trade, repairs and law. Integer grids include boundary values. Repair time is rounded up to project minutes. |
| 24 weather rows and 7 starting spell lists | Seasonal weights and ordered spell IDs. Normalizes spelling differences such as Jungle and Rainforest. Weather transitions over time remain untested here. |
| 11,794 archive entries | Directory type, record identifier, position and length in MAPS, BLOCKS and ARCH3D. No claim about decoded mesh shape or rendering. |
| 15,251 locations and exterior layouts | Names, slots, IDs, types, discovery flags, coordinates, map pixels, dimensions, port flags and ordered exterior block names. |
| 4,232 associated dungeons | Exterior and dungeon IDs, ordered blocks, coordinates and starting flags. Both readers apply the Orsinium border correction. Collision and reachability require separate checks. |
| 1,000,000 map lookups | Every pixel on two 1,000 × 500 grids, climate and politics. Each digest covers 500 ordered rows of 1,000 bytes. |
| 960 journey quotes | Ten coordinate pairs with every combination of speed, lodging, ship use, transport, free passage and free rooms. Checks minutes, ocean pixels, inn charges and total fare. Guild time discounts and actual travel are outside this comparison. |
| 18 classes, 59 magic items and 89 spells | Class attributes, skills, progression and magicka fields, item stats and enchantments, spell IDs, numeric effects and hidden flags. |
| 712 casting cost calls | Item mode, six fixed skills and one mixed-school case per spell. 704 comparable results matched. Eight calls for hidden spell 79 throw in the raw DFU formula. |

Spell 79 has a zero magnitude divisor in its Fortify Luck effect. The reference reports all eight raw exceptions separately. The [normalized comparison](magic-coverage.md) uses the pinned DFU effect converter to raise per-level divisors below one to one, then evaluates the cost formula. All 32 cases across four spells match. For spell 79 the check also requires the production fallback to equal the normalized cost in each mode. A different raw error or a finite but incorrect fallback fails the check. This combination of reference methods is a test convention. It does not establish a DOS result.

### Reviewing a discrepancy

The two standard commands need neither a compiler nor a network connection. The direct comparison needs Mono with `mcs` supporting C# 7.2 and `mono`, plus `curl` for the initial fetch. It compiles into a temporary directory and removes it after the run. Only upstream source requests leave the machine. Game files stay local.

The offline check binds ordered outputs to the source revision, adapter, exact requests and hashes of the 25 installed inputs. A different installation fails that check until reviewed. Run the direct comparison on that installation to inspect differences, including example inputs or map coordinates. It writes `candidate.json` from the external reference alone and never overwrites the reviewed hashes. Before adopting a candidate, review the source pins, input changes and all group differences. Keep alternate releases separate and never use the project's own readings as reference data.

## What the evidence supports

- **Reference-backed** means a narrow fact can be read from the supplied data, such as a placement record. DOS execution, Daggerfall Unity and this project are separate sources of evidence.
- **Implemented** means there is project code and a cited local test. Check the run log to see whether it passed. **Approximate** identifies a known simplification or correction.
- **Divergent** records a deliberate shared-world choice. For example, resting advances a character's private timers while the public shop calendar continues at its usual rate. See [multiplayer deviations](multiplayer-deviations.md).
- **Unknown** marks an unresolved comparison, even when some local tests pass. No category is promoted to full equivalence by a passing run.

The [local probes](../tools/parity/probes.mjs) use fixed inputs, synthetic records and controlled rolls. Some probe details, such as internal stack identifiers and the server epoch, have no directly comparable DOS reading. A separate [probability probe](../tools/parity/distribution.mjs) enumerates a single percentile draw. Neither exercises the complete client and server.

Portable character probes use the built-in fallback careers. Installed and reference runs use the corresponding CLASS files. The [class check](../tools/parity/careers.mjs) independently reads hit points per level and spell multipliers from all 18 standard records and compares them with the values the server publishes to the client. A missing or malformed class fails the check. The local report lists differences from the fallbacks separately. Those differences are expected when game files are available.

The installed suite points `WOD_PATH` at an empty temporary directory so the local World of Daggerfall mod cannot silently replace classic records. The installed world audit reconciles archive identities and builds sample routes. Its entrance counts describe structural door pairings. A player has not walked every route. The [live opening test](../test/rpg-real-daggerfall-loop.test.mjs) uses two account connections, real movement and a restart. The [exit fixture](../test/rpg-campaign-opening-route.test.mjs) moves the character to planned positions. The [connected campaign](campaign-verification.md) follows one character to the Totem, then verifies each ending and restart from that save with [earned Bard levels](natural-progression.md) and player loiter actions. Travel and damage are staged and the runtime simulates elapsed time. An optional longer route is `node --test test/rpg-quest-rare-book-walk.test.mjs`, which uses fixture health.

Run `npm run parity:journey` for the four opt-in [level-one walks](natural-opening.md). They use separate accounts and disposable worlds, normal WebSocket movement, the shared calendar and installed game data. They check the accepted tutorial through two logins, the Lady Brisienna meeting, the missed invitation and a town delivery. The installed suite runs the reproducible fixtures separately.

The [quest census](quest-census.md) records unreadable files, offer eligibility, approximations, ignored instructions and test citations separately. Run `node tools/quest-eligibility.mjs --audit` for the individual gaps. A citation identifies a test to review. The [objective suites](quest-objective-routes.md) cover every accepted file with staged interactions. Three reach a scripted failure result after the objective. The installed check reconciles passing test IDs against the accepted set separately for offers and objectives. See `questResults` in the generated JSON report for omissions. A failed quest outcome is a passing test only when the test expects and checks that specific failure.

### Visual and gameplay checks

The [visual check](visual-parity.md) measures two angles each of the winter street in Gothway Garden, the opening passage in Privateer’s Hold and a Daggerfall shop. The browser now shades underground surfaces independently of the outdoor sun, keeps surrounding masonry visible past the player light and reduces the flat daylight contribution on exteriors. The shader coefficients are estimates fitted to these examples. The browser still uses separate light sources for equipment and spells. Eye alignment, time, weather and room placement are controlled, and these six views cannot establish the fidelity of other dungeons, seasons or NPCs.

For a breakdown of the 286 quests with flagged actions, run `node tools/quest-eligibility.mjs --behaviors`. Inspect the [quest evidence](quest-census.md#engine-behavior-behind-the-flags) for partial behavior even where the file count has not changed. The [combat cues](classic-combat-coverage.md) describe which server outcomes trigger numbers, blocks and parries. The [shared encounter check](../tools/parity/multiplayer.mjs) stages damage to test multiplayer ownership and persistence separately from attack resolution.

## Optional DOS observations

This separate workflow accepts measured DOS 1.07.213 observations. It is independent of the DFU and installed checks above. Use `npm run parity:reference` for a recorded subset or `npm run parity:installed -- --reference` to also require a matching ARENA2 fingerprint. Results go to `progress/parity/reference/`. Missing evidence, differences and inconclusive samples fail the run.

1. Keep a private DOS installation in `.ref/dos/` or set `DFW_DOS_DIR` to the directory containing `FALL.EXE` and `ARENA2/`. Run a separate working copy in an isolated DOSBox environment. Disable mods and cheats. Preserve the starting save, version screen, emulator build, CPU cycles, input settings and exact actions. Confirm the working copy uses the same files as the reference.
2. Run `npm run parity -- --worksheet`. This creates `.ref/observations/worksheet.json` once, with blank answers. The tool checks the EXE header and hashes the executable and [selected ARENA2 inputs](../tools/parity/comparison.mjs). It cannot authenticate the release or infer the version. The version is an operator attestation. Save files and general configuration are outside the fingerprint.
3. Copy the worksheet to `.ref/observations/observations.json`. Fill in `emulator` with the build and timing settings. Work from the blank form without reading local results. Keep each procedure, identifier and digest intact. Use a matching save for each setup. If a condition cannot be established, leave its values out.
4. For each measured row, fill `capturedAt` with a UTC timestamp, `evidence` with a plain filename next to the sheet, and `sha256` with that file's SHA-256 digest. Use `sha256sum` on the capture or an archive containing the raw evidence and notes. Under `values`, enter only measured fields, preserving numbers, booleans and strings. One row can cover several readings. Leave untouched rows at `{}`. A hash detects subsequent file changes. A reviewer still needs to check what the capture shows.
5. Run the reference check. An empty sheet fails. **A passing partial sheet covers only the fields listed in the result.** Inspect the count of unmeasured readings, confirm that required scenarios have evidence, and retain mismatches. Re-record measurements if the setup, action, field list, executable or data changes.

For a first deterministic check, use `character.derived-maxima.knight-vs-mage` with the specified attributes and unmodified careers. Capture the class and attributes as well as the character sheet. If only the Mage's maximum spell points are visible and comparable, record only `mageMaxMagicka`. Exact comparisons use the same units and precision as the procedure. Avoid rounding ambiguous measurements to force agreement.

For `magic.fire.full-resistance-rate`, set `values.fullResistance` to an object with integer `successes` and `trials`. Keep a complete trial log. Select a sample size before starting, vary the random state, and count only eligible deliveries in the denominator. The test compares the 95% Wilson interval to a working equivalence margin of five percentage points either side of the local probability. An interval wholly inside passes, a disjoint interval differs, and overlap with a boundary is inconclusive. The margin is a review choice. This one test cannot validate the random generator or other effects.

## Review order

1. Start with observable character maxima, clock boundaries, rest recovery and movement. For timing, use a measured route and record the real elapsed time, frame rate and game clock. Add a procedure with agreed units and tolerance before scoring noisy readings.
2. Exercise the later indoor tutorial lessons and measure exact letter deadlines alongside the meeting and expiry routes. Check ambiguous marker conflicts when restoring legacy quests. Look for independent evidence of what the four 0x11 instructions do. Compare the inferred 0x3c sound against an original recording.
3. Repeat the connected campaign with other classes, normal movement and combat. Verify optional court branches, each reward, Crux puzzles and movie playback. Preserve matched camera, journal and audio captures.
4. Repeat relevant paths with two players and a restart. Review differences against the shared-world decisions. Keep [performance validation](performance-validation.md) separate so a faster run cannot mask a gameplay regression.

For an intentional local change, review each changed value and procedure in `report.json`, add a focused test, and explain the evidence in the change review. Update only the affected entries of the local snapshot using `localSnapshot` from the comparison module. Never copy those values into a DOS observation. Track unresolved gameplay work in the [classic feature backlog](classic-feature-backlog.md).
