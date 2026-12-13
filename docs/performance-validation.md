# Performance validation, 13 December 2026

The server keeps one authoritative simulation. Two worker threads can prepare collision in parallel by default on a multicore host. The server still needs headroom for combat, cold travel, persistence, reconnects and ordinary traffic.

## Paired snapshot measurements

Two independent 256-player servers ran concurrently on disjoint sets of six logical CPUs on the same host. Each ran a 20-second daytime sample with ARENA2, no optional mod, movement input at 10 Hz and SQLite saves every five seconds. The earlier process loaded the saved pre-change versions of the game loop, RPG runtime, snapshot encoder, visibility code and client profiler. Both ran the same quest code. The current profiler opts into [compact snapshots](gameplay-protocol.md#compact-snapshots). It counts guest payloads without rendering or reconstructing them. Client reconstruction is checked separately.

| 256 moving guests | Simulation rate | Snapshot p95 | Movement broadcast, mean | RPG sync, mean | Outgoing payload |
| --- | ---: | ---: | ---: | ---: | ---: |
| One town, earlier | 11.53 Hz | 151.6 ms | 43.23 ms | 74.06 ms | 15.26 MiB/s |
| One town, current | 13.36 Hz | 125.1 ms | 31.50 ms | 62.55 ms | 9.83 MiB/s |
| Eight towns, earlier | 13.91 Hz | 134.3 ms | 13.60 ms | 73.97 ms | 7.99 MiB/s |
| Eight towns, current | 14.79 Hz | 113.7 ms | 13.27 ms | 65.61 ms | 7.45 MiB/s |

All clients stayed connected. **Every snapshot exceeded 40 ms** in all four samples. The single-town samples each had 35 entities. The eight-town count varied from 596 to 605. Background work and NPC populations vary on this machine. In separate unpaired 15-second trials, the one-town result fell from 12.31 to 10.95 Hz and the eight-town result fell from 16.26 to 12.25 Hz while software rendering and other tests were running. The paired samples reduce that source of variation. None establishes a safe production capacity.

- The frame-local k-d tree selects the nearest visible players with the same ID tie breaks and priority contacts. For 256 viewers the median time for the isolated visibility pass fell from 8.28 to 2.02 ms across 17 paired frames.
- The private sheet encoder compares mutable data and keeps serialized fragments for changed branches. The guest microbenchmark measured 354 to 785 microseconds for the first encoding and 61 to 86 KiB of retained heap per guest. Repeated comparisons took 41–46% less time and repeated edits took 72–82% less across the sampled sheet sizes.
- The server sends compact movement rows and reuses a returning player's public appearance only when that viewer received the same revision. Legacy clients keep their protocol. Both variants use the same visibility limit and update cadence.

### Five-account exercise

Run `npm run parity:multiplayer -- --active-accounts --players=202`. The two delivery and loot participants follow the scenario below. Three more accounts switch from registration sockets to the Play connection code in the giver's tavern. They monitor every incoming packet for the private quest marker. After the loot claims, all three change their ready state together for 12 rounds. Each round requires every account to see its own state and both peers' states. The test reopens SQLite and signs all five back in to check balances, quest ownership and the extra accounts' final stances.

| Players | Moving guests | Duration | Rate | Event loop p99 | 36 ready actions p95 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 64 | 59 | 12.69 s | 18.75 Hz | 161.0 ms | 21.60 ms |
| 202 | 197 | 18.15 s | 13.83 Hz | 225.1 ms | 85.26 ms |

Both samples had zero guest disconnects, no observed private marker outside its intended audience, a single 66-gold reward, one 17-gold loot claim and a successful cold restart. Other tests ran concurrently. These are short local trials with staged positioning and damage. Stance toggles do not simulate sustained battles.

A separate [crash test](../test/game-trade-crash.test.mjs) kills a disposable SQLite server between the two character writes or after the final trade confirmation returns. Direct reads and authenticated reconnects verify both balances and item stacks, then retry the old confirmation. This covers process death with inventory and social features loaded. It excludes power loss and other database engines.

## Earlier movement measurements

On this shared Linux host, **64 moving guests in one town came close to 25 Hz**. At 100 guests, 44 of 184 snapshot ticks took longer than 40 ms. At 256, every snapshot tick exceeded that limit. The server kept all connections through each sample. These short loopback tests establish no production player limit.

| Moving guests | Towns | Rate | Snapshot p95 | Snapshots over 40 ms | Average RPG sync | End RSS | Payload |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 32 | 1 | 24.91 Hz | 12.7 ms | 0/187 | 5.7 ms | 483 MiB | 1.09 MiB/s |
| 64 | 1 | 24.91 Hz | 20.2 ms | 3/187 | 11.6 ms | 524 MiB | 3.22 MiB/s |
| 100 | 1 | 24.41 Hz | 43.0 ms | 44/184 | 21.8 ms | 598 MiB | 6.21 MiB/s |
| 256 | 1 | 11.56 Hz | 153.6 ms | 87/87 | 74.8 ms | 760 MiB | 15.18 MiB/s |
| 256 | 8 | 15.06 Hz | 95.3 ms | 114/114 | 66.1 ms | 1,021 MiB | 8.20 MiB/s |

Node 22.24.0, installed ARENA2, optional world mod off, 15 seconds per sample after warmup. Guests connected ten at a time, moved at 10 inputs per second and saved to in-memory SQLite every five seconds. The scene was Gothway Garden or an even split across the eight towns in the profiler. The test clock kept the streets staffed at 16:00–17:00. Snapshot timing covers the first player's step through the last RPG send on every second simulation tick. The player visibility limit and snapshot frequency were unchanged.

One-minute repeats included 12 periodic saves per run and 35 active entities. The 64-player sample held 24.92 Hz with a 25.0 ms p95. Ten of 748 snapshot ticks exceeded 40 ms. At 100 players the rate was 24.47 Hz with a 42.8 ms p95, and 151 of 734 snapshot ticks exceeded budget. No player disconnected in either run. The similar average tick rates conceal a much higher risk of late updates at 100. The installed verification suite was running concurrently.

### Before and after this optimization

Both 256-player runs used the Node sampling profiler. The baseline was the working tree immediately before the collision, modifier, snapshot and roster changes below. The one-town runs had 35 active entities each. The eight-town population rose from 496 to 589, which limits the precision of that comparison.

| 256 guests | Before | After | Average movement per tick | Average RPG sync | Snapshot p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| One town | 9.08 Hz | 11.56 Hz | 23.37 → 4.88 ms | 99.91 → 74.84 ms | 187.9 → 153.6 ms |
| Eight towns | 10.82 Hz | 15.06 Hz | 21.54 → 4.23 ms | 98.09 → 66.13 ms | 141.9 → 95.3 ms |

In one town, the movement broadcast alone averaged 43.7 ms, including visibility selection and socket writes. RPG synchronization added another 74.8 ms. More frequent updates raised the total payload from 13.60 to 15.18 MiB/s in one town and from 5.93 to 8.20 MiB/s across eight. Reducing the time spent comparing private sheets and selecting and transmitting nearby appearances remains important. Test moving characters with large journals and packs before extrapolating from default guests.

The 202-player mixed exercise below also passed after the changes. Over 12.06 seconds it measured 11.94 Hz, 681 MiB RSS, 3.20 MiB/s of guest payload and 332.9 ms event-loop p99. All 200 guests stayed connected with zero observed private quest markers. The two accounts recovered the correct journals and balances after a cold restart. There was one 66-gold reward and one successful claim on the contested 17-gold drop. The longest of seven measured quest and loiter requests was 119.8 ms. The run duration and background load differed from the earlier sample.

A separate 64-player mixed run with 62 moving guests and two accounts across eight towns measured 23.81 Hz over 12.01 seconds. The event-loop p99 was 39.45 ms. The same privacy, payment, contested-loot and restart checks passed. This run used the mixed fixture and a disk database, so its tick rate is not directly comparable with the 64-guest movement run.

## Earlier measurements in one crowded town

Local measurements on a shared Linux x64 host with a Xeon E5-2695 v4 and Node 22.24.0. The baseline was commit `4c9f472`. Each scenario used a fresh server, installed ARENA2 and World of Daggerfall data, in-memory SQLite, periodic saves every five seconds, and WebSocket guests in a separate process. The clients negotiated deltas and patches and sent movement input at 10 Hz. Obstacles sometimes blocked movement. No clients disconnected in the eight-second sample windows.

| Players | Baseline Hz | Updated Hz | Baseline snapshot p95 | Updated snapshot p95 | Updated ticks over 40 ms¹ | Baseline action median | Updated action median |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 32 | 24.4 | 24.9 | 43.2 ms | 26.9 ms | 0/100 | 35.7 ms | 2.7 ms |
| 64 | 12.5 | 24.0 | 131.3 ms | 57.2 ms | 26/96 | 96.8 ms | 3.8 ms |
| 100 | 7.7 | 16.8 | 283.0 ms | 88.8 ms | 68/68 | 157.0 ms | 4.1 ms |
| 150 | 5.6 | 12.2 | 314.7 ms | 142.9 ms | 49/49 | 237.5 ms | 4.3 ms |

¹ The server targets 25 simulation ticks per second. Every second tick publishes snapshots. Only those ticks are counted in the fraction. Timing starts at the first player step and ends after RPG sync. The action probe ran after movement sampling. It timed 20 synchronous calls to `combat.ready` with `ready=false` for one actor after four warmups. This simple action often left the value unchanged. Actual combat, network latency and browser frame time require separate measurements.

Both revisions ran the same daytime workload with a 3.5-second warmup after collision and NPC readiness. Each town sample ended with 35 active entities except the 150-player baseline, which had 33. A separate daytime repeat on the updated code reached 24.1 Hz at 64 players and 16.9 Hz at 100. At 64 players, server WebSocket traffic rose from 2.30 to 3.38 MiB/s as the server delivered more snapshots per second. At 150 players the updated server sent 8.17 MiB/s.

## Earlier measurements with hundreds of connected players

On the same shared host with Node 22.24.0 and the supplied ARENA2 data, the server kept all connections through each sample. **Every snapshot tick in both 256-player runs missed the 40 ms budget.** These figures do not support operating at 200 players per process with the current 25 Hz target.

| Scenario | Time measured | Simulation Hz | Snapshot p95 | Event loop p99 | RSS at end | Outgoing payload |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 256 guests in Gothway Garden | 15.1 s | 8.74 | 187.8 ms | 213.0 ms | 742 MiB | 13.55 MiB/s |
| 256 guests across eight towns | 15.1 s | 8.69 | 209.8 ms | 227.7 ms | 1,015 MiB | 5.04 MiB/s |
| Two account players and 200 guests across eight towns | 27.7 s | 8.91 | — | 275.3 ms | 826 MiB | 2.80 MiB/s for guests |

The first two runs used the movement profiler and in-memory SQLite. The street population was active at 10:00, with 35 entities in the first case and 429 in the second. Both sampled 66 snapshot ticks. Average RPG synchronization took 103 ms in the crowd and 119 ms across towns. The profiler now checks the final population and disconnect count, reports a premature close during joining and saves each completed scenario. A previous 25-client join batch timed out in the eight-town run. The smaller ten-client batches used here test a gradual ramp. They cannot establish burst capacity.

The [mixed exercise](../tools/parity/multiplayer.mjs) starts two level-one Warriors via HTTP accounts and live WebSockets. The background clients send 10 Hz movement inputs from a separate process. They use default guest sheets. Geometry and NPCs are warmed up, the shared clock starts at the classic starting hour and the optional world mod stays off. The mixed test uses the production feature installers with a test clock epoch, temporary disk SQLite and reduced account hashing cost. The two account clients run in the server process, so its memory and event-loop measurements include them. Bandwidth counts WebSocket message payloads received by the guest process, excluding framing and TCP overhead.

- Both players visit the same Commoners giver. The quest owner draws A0C00Y14 through the full offer pool and reconnects carrying the parcel. The observer cannot accept the offer, see or address its recipient, or receive any payment. No guest receives a packet containing the quest instance prefix. The owner receives one 66-gold reward in this sample. The seven measured quest and loiter requests, including expected refusals, had a maximum round trip of 319 ms. This is too few observations for a reliable latency percentile.
- Both players see the same enemy, the damage it takes and its death. They race to search the corpse. Exactly one claim succeeds and the other fails because the corpse was searched. The test verifies the balances on disk and checks both balances and journals again after reopening the server and signing back in. It also checks sampled guest movement reached disk before shutdown.
- The fixture places the characters, spawns the opponent, supplies two damage contributions through the combat service and sets a 17-gold drop. It skips walking, door access, hit rolls and loot generation. The [level-one walks](natural-opening.md) exercise movement and quest delivery separately. The test measures short sessions on loopback. Longer sessions, sustained combat by the crowd, network delay, slow receivers and production database capacity remain unmeasured.

### Reproduce the load checks

```sh
npm run parity:multiplayer -- --active-accounts --players=202
npm run parity:multiplayer -- --players=8
npm run parity:multiplayer -- --players=64
npm run parity:multiplayer
mkdir -p progress/scale/empty
WOD_PATH="$PWD/progress/scale/empty" node tools/profile-server-capacity.mjs \
  --counts=256 --topologies=1-town,8-towns --duration=15000 --save-interval=5000 \
  --start-at=2026-12-13T14:15:39Z --json=progress/scale/crowds.json
WOD_PATH="$PWD/progress/scale/empty" node tools/profile-server-capacity.mjs \
  --counts=32,64,100 --topologies=1-town --duration=15000 --save-interval=5000 \
  --start-at=2026-12-13T14:15:39Z --json=progress/scale/steps.json
```

The optional `--start-at` sets the starting UTC clock of each disposable benchmark server. It offsets `Date.now()` in that process only. World time still advances, and elapsed durations use the monotonic clock. Omit it for live wall time. To repeat the one-minute samples, use `--counts=64,100 --duration=60000` in the one-town command. Neither profiler command enables CPU sampling. Use equivalent profiling settings when comparing runs.

The mixed run replaces `progress/parity/multiplayer/report.json`. Its assertions cover gameplay, isolation, attendance and recovery. Evaluate the printed tick rate against the target separately.

## Interpreting the earlier capacity limits

- At 64 players the baseline missed the 40 ms budget on all 50 snapshot ticks. The updated server still missed it on 26 of 96. At 100 and 150 players every snapshot tick still exceeded budget. The configured connection cap does not guarantee a playable tick rate.
- Spreading 64 players across eight towns activated many more NPCs in daylight. The rate rose from 16.9 to 22.3 Hz and p95 fell from 75.9 to 62.2 ms. Entity counts differed (512 baseline, 465 updated), so this comparison is less controlled. An earlier nighttime test had just 54 entities across the eight towns and both versions reached about 25 Hz.
- Treat these short samples on a shared host as directional. Other tests ran concurrently during some measurements. Start mixed-load validation at 32 players and require sustained 25 Hz, p95 snapshot work below 40 ms and room for bursts before increasing the cap. Include created characters, real storage, combat, joins, reconnects and cold travel. Recheck bandwidth, pending saves and retained memory over a longer session.

## What changed

- Each movement snapshot and RPG sync share the same scene membership and nearby players. Dense scenes use a bounded nearest-neighbor heap. Output per viewer is bounded, but a dense cell still takes quadratic work across viewers. Unculled viewers with identical movement history can share the encoded delta.
- The server reuses the next movement roster for removal checks. Only a delivered roster can become the next delta base. Movement patches reuse encoded bytes only when the previous and current player objects match.
- During an encoded full pass the [RPG encoder](../server/scale/snapshot-json.js) compares each owner's private sheet with a saved tree of keys and values. It omits the private town resume point and checks directly mutated nested data even after a save cleared the dirty flag. An unchanged sheet can reuse the previous JSON and the public appearance when the name, animation, form and concealment still match. Movement coordinates are recomputed. The extra tree costs memory, and rapidly changing sheets can still require rebuilding it. Partial action updates skip this cache so they need no scan of bystanders' private inventories.
- A public entity patch can be shared only against an identical delivered entity map. Private entities, differing patch support and missed frames have separate paths. [Regression tests](../test/performance-regressions.test.mjs) compare the merged wire view with a full snapshot after private membership changes, equipment edits, skipped sends, animation changes and reconnects. A malformed private sheet is isolated to the owner.
- Collision queries reject triangles outside the movement bounds before clipping and use reusable buffers. The same implementation runs in the browser. An isolated replay on Gothway Garden terrain matched all 89,600 steps and 13,407 events of the previous implementation. Movement modifiers skip redundant clock and enchantment checks and use carried weight directly to decide whether a swimmer sinks.
- [Selective rollback](gameplay-protocol.md) applies to audited handlers including ready, loot, revive, mounting, map notes and spell selection. Complex attacks, trades and unaudited actions keep the conservative snapshot path. The actor and affected players receive updates immediately. Other viewers see changes at the next snapshot.
- The browser indexes interpolated peers once per frame, reuses the appearance index until the roster changes, and deletes WebGL textures when the equipped-doll cache evicts their entries. Tests use a stub WebGL context. Actual GPU timing and residency remain unmeasured.

## Geometry and memory

Three cold classic towns requested together (Daggerfall, Wayrest and Gothway Garden) took 2.13 seconds to finish on the baseline and 1.30 seconds with two workers. Maximum delay measured by a 1 ms event-loop monitor fell from 527 to 17 ms in this standalone loader test. The three collision byte counts agreed. Regression tests compare rendered and worker triangle buffers for a town, an interior and a dungeon, including a repeat load. Placement-only jobs return after spawn calculation. Collision jobs retain texture dimensions for identical triangle cuts and skip atlas pixels, UVs and vertex colors.

Set `GEOMETRY_WORKERS=0` for inline decoding, or choose 1–8 workers. More workers consume more memory for their own archives and temporary meshes. Production servers with ARENA2 use up to two by default. Custom feature sets use inline loading so alternate data providers work. Queue capacity is 128 waiting worker jobs. `services.collision.metrics()` reports area queue and load times plus cached collision bytes. Occupied areas are exempt from the four-area eviction target. RSS includes worker heaps and can be much larger than cached collision bytes. See [geographic distribution](scalability-architecture.md#4-geographic-distribution) for the limits of splitting simulation ownership by region.

## Persistence and rankings

PostgreSQL drains one transaction at a time using batches of up to 128 rows per statement. A bounded cache compares the exact last committed name and RPG JSON. A match permits a position-only update. Failed writes and durable operations invalidate affected entries. Changes to persisted floor, travel or ability data still require full writes.

An isolated local PostgreSQL test updated 64 synthetic characters with 21,312 bytes of JSON each. Median elapsed time over seven measured commits was 140.8 ms for sequential updates, 140.0 ms for batched full writes and 33.9 ms for position-only saves. The test verified all final rows. Batching cut the number of statements, with little timing benefit for full JSON updates on loopback. The buffered store exposes `lastBatchMs`, `busyMs`, `positionWrites`, pending counts and failures through `stats()`.

The rankings service compares public score projections and skips unchanged writes. Requested boards are ranked on demand. Full profiles share ranking work and yield between boards. For synthetic records already in memory, median time for the first overall board read after invalidation fell from 69 to 8 ms at 1,000 characters and from 278 to 28 ms at 5,000. These medians cover five refreshes and exclude database reads and full profiles.

## Reproduction

Run from the checkout root with Node 22 and locked dependencies installed. The profiler waits for area readiness and warms up for 3.5 seconds. Compare runs at similar in-game hours and entity counts. Street NPCs appear at 06:00 and leave at 18:00. It labels an open-plane run when no installation is available. Set `ARENA2_DIR` explicitly when comparing hosts.

```sh
ARENA2_DIR=gamedata/DaggerfallGameFiles/arena2 node tools/profile-server-capacity.mjs \
  --counts=32,64,100,150 --topologies=1-town --duration=8000 --save-interval=5000 --json=/tmp/dfw-town.json
ARENA2_DIR=gamedata/DaggerfallGameFiles/arena2 node tools/profile-server-capacity.mjs \
  --counts=64 --topologies=8-towns,1-town --duration=8000 --save-interval=5000 --json=/tmp/dfw-spread.json
node --test test/performance-regressions.test.mjs test/perf-sync-broadcast.test.mjs
```

The opt-in PostgreSQL integration suite truncates tables. Use an isolated disposable database exclusively for that suite.
