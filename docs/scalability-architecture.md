# Single-World Scalability Architecture

Daggerfall World hosts **one shared Iliac Bay world** — there are **no shards, realms, or isolated channels**. Every player who enters Daggerfall, Wayrest, Sentinel, a tavern interior, a dungeon, or a wilderness pixel inhabits the same continuous world with one economy, one social graph, and one live map (`/api/world-map`).

## What runs today

The game uses one authoritative Node.js simulation. The [capacity measurements](performance-validation.md) cover the complete movement and snapshot path. The historical 500-player benchmark in section 3 only exercises the spatial grid.

- `server/scale/visibility.js` groups players by presence scene once per snapshot. Movement and RPG appearance share a viewer's list. Above 64 visible occupants, a grid and a bounded heap select up to 64 peers within 128 metres by default. Party members and trade partners have priority beyond that radius. The grid expires with the frame. A crowded cell can still require scanning every candidate for every viewer.
- Geometry jobs use `server/scale/zone-router.js` to prefer a worker with the same region or wilderness sector. Idle workers take work from busy regions. The pool never owns a character, socket or live mechanism.
- The authoritative worker handoff and world bus below remain design options. Running multiple game servers against the same database would split live state.

---

## 1. Architecture Overview

Scaling a single shared world to hundreds or thousands of concurrent players requires two complementary layers:

1. **Vertical Scaling (Packed Cities) — `server/scale/spatial-grid.js`**
   - Bounds the number of ordinary peers sent to each viewer with a spatial hash grid and deterministic area-of-interest (AOI) culling. The default budget is 64.
   - Includes party members and active trade partners in the same scene even outside the radius or above the cap. Players who are still loading stay hidden.
   - In a packed plaza, each viewer may still need to examine every candidate.

2. **Proposed multi-host simulation using `server/scale/zone-router.js` and `server/scale/world-bus.js`**
   - Partitions Iliac Bay **geographically by region and wilderness/sea sector**, never by player shard.
   - Deterministic Rendezvous (Highest Random Weight) hashing ensures every worker and gateway maps any location to the **exact same authoritative worker**.
   - Entering a building, tavern, or regional dungeon stays co-located on the exterior town's worker — zero cross-worker handoffs for indoor transitions.
   - Cross-worker chat (`global`, `region`, `party`, `whisper`), signed one-time zone handoff tickets, and unified `/api/world-map` presence snapshots flow over a pluggable `WorldBus` (`createMemoryBus` for single-host/tests, `createPostgresBus` using PostgreSQL `LISTEN`/`NOTIFY` for multi-host production).

```
                    ┌────────────────────────────────────────┐
                    │   TLS Reverse Proxy / WS Gateway       │
                    │  (routes /ws via ZoneRouter + tickets) │
                    └──────┬──────────────────────────┬──────┘
                           │                          │
            ┌──────────────▼──────────────┐  ┌────────▼─────────────────────┐
            │  Zone Worker: worker-west   │  │  Zone Worker: worker-east    │
            │  Regions: Daggerfall, ...   │  │  Regions: Wayrest, Sentinel  │
            │  - SpatialGrid AOI (O(N·K)) │  │  - SpatialGrid AOI (O(N·K))  │
            │  - Authoritative RPG tick   │  │  - Authoritative RPG tick    │
            │  - Local /api/world-map     │  │  - Local /api/world-map      │
            └──────────────┬──────────────┘  └────────┬─────────────────────┘
                           │                          │
            ┌──────────────▼──────────────────────────▼──────────────┐
            │            WorldBus (PostgreSQL LISTEN/NOTIFY)         │
            │  • Chat relay (global / region / party / whisper)      │
            │  • HMAC-SHA256 one-time zone handoff tickets           │
            │  • Presence directory heartbeats (/api/world-map)      │
            └──────────────────────────┬─────────────────────────────┘
                                       │
            ┌──────────────────────────▼─────────────────────────────┐
            │         Shared PostgreSQL (Accounts + Characters)      │
            └────────────────────────────────────────────────────────┘
```

---

## 2. Core Modules

### 2.1 Spatial Grid & AOI Culling (`server/scale/spatial-grid.js`)

- **Exports:** `SpatialGrid`, `createSpatialGrid`, `createSceneSpatialIndex`, `DEFAULT_CELL_SIZE` (`32` m), `DEFAULT_VIEW_RADIUS` (`128` m), `DEFAULT_MAX_VISIBLE_PEERS` (`64`).
- **Zero-allocation cell keys:** Encodes 2D integer cell coordinates `(cx, cz)` into a single safe integer key, avoiding per-lookup string allocations.
- **O(1) movement updates:** `grid.upsert(entity, x, z)` checks if the entity crossed a cell boundary; intra-cell movement updates coordinates in place without mutating cell buckets.
- **Deterministic priority ordering (`grid.query(viewer, opts)`):**
  1. **Priority tier:** Any peer in `priorityIds` (party members, active trade partners, duel/combat targets) or matched by `isPriority(peer, viewer)` is included first, sorted by `(distSq, id)` ascending — even if beyond `viewRadius` or when the crowd cap is reached.
  2. **Nearby crowd:** Scans only grid cells intersecting `[vx - viewRadius, vx + viewRadius] × [vz - viewRadius, vz + viewRadius]`, filters by `distSq <= viewRadius^2`, retains the nearest candidates in a bounded heap, then sorts the retained set by distance and ID.
  3. **Arrival privacy:** Peers with `arriving === true` are excluded automatically unless `includeArriving: true`.

### 2.2 Deterministic Zone Router (`server/scale/zone-router.js`)

- **Exports:** `canonicalZone`, `createZoneRouter`, `DEFAULT_WILDERNESS_SECTOR_SIZE` (`32` px), `DEFAULT_SEA_SECTOR_SIZE` (`64` px).
- **Canonical co-location rules:**
  - `town:Daggerfall/Gothway Garden`, `town:17/197`, `interior:Daggerfall/Gothway Garden/1,2/3`, `building:Daggerfall/Gothway Garden/b:1,2:3`, and `dungeon:Daggerfall/Privateer's Hold` all resolve to `region:daggerfall`.
  - `wilderness:<px>,<py>` groups into `wilderness:<sx>,<sy>` sectors (`Math.floor(px / 32)`).
  - `sea:<px>,<py>` groups into `sea:<sx>,<sy>` sectors (`Math.floor(px / 64)`).
- **Worker assignment:** Supports explicit region pinning (`overrides` or `worker.regions`) for high-population hubs (e.g., dedicating a worker to `Daggerfall` or `Wayrest`) and weighted Rendezvous (HRW) hashing for all other zones so scaling from $K$ to $K+1$ workers remaps only $\sim 1/(K+1)$ of zones.

### 2.3 Cross-Worker Event Bus (`server/scale/world-bus.js`)

- **Exports:** `createMemoryHub`, `createMemoryBus`, `createPostgresBus`, `createWorldBus`, `DEFAULT_TICKET_TTL_MS` (`15_000` ms), `DEFAULT_PRESENCE_TTL_MS` (`30_000` ms), `DEFAULT_PG_CHANNEL` (`'dfw_world_bus'`), `PG_NOTIFY_MAX_BYTES` (`7800`).
- **Chat relay:** `publishChat({ channel, fromId, fromName, text, region?, partyId?, targetId?, targetName? })` and `onChat(fn)` relay `global`, `region`, `party`, and `whisper` messages across workers without self-echo.
- **One-time zone handoff tickets:**
  1. Origin worker persists the player's character state and calls `bus.issueHandoff({ playerId, accountId, name, toWorkerId, targetLocation, state })`.
  2. Returns a signed `base64url(payload).hmacSha256` token with a 128-bit random nonce and short TTL (`15 s`), and announces the nonce on the bus.
  3. Client reconnects to the target worker's WebSocket URL and presents the handoff token.
  4. Target worker calls `bus.redeemHandoff(token)`: verifies HMAC with `timingSafeEqual`, validates expiry and `toWorkerId`, burns the nonce locally, and broadcasts `handoff.consumed` so replay attempts fail everywhere.
- **Unified presence directory:** `publishPresence(snapshot)`, `getClusterPresence()`, `getRemoteSnapshots()`, and `startHeartbeat(getSnapshot, intervalMs)` keep every worker's `/api/world-map` synchronized within seconds and automatically expire stale workers after `presenceTtlMs`.

### 2.4 Unified Public World Map (`server/public-world-map.js`)

- `publicWorldMap(players, lookup, now, sailing, extra)` and `handlePublicWorldMap(req, res, players, travel, sailing, extra)` accept an optional `extra` parameter (`worldBus`, an array of remote snapshots, or `{ worldBus, remoteSnapshots }`).
- Also exports `mergeWorldMapSnapshots(snapshots, now)` and `projectOnlineWorldMap({ players, lookup, now, sailing, worldBus, remoteSnapshots })`.
- Merges pixel counts with the exact same precedence as single-process mode (`town` > `sea` > `wilderness`), sums `online`, `count`, and `inside`, recomputes `unplaced`, and remains 100% backwards-compatible when `extra` is omitted.

### 2.5 World Capacity & Chat Rate Limits (`server/main.js`, `server/rpg/social/chat.js`)

- **`server/main.js`:**
  - Removes the low `1000` clamp on `MAX_PLAYERS` and raises the default cap from `32` to `2000`.
  - Supports `MAX_PLAYERS=0` (translated to `Number.POSITIVE_INFINITY` for uncapped single-world capacity) and any positive integer up to `1,000,000`.
  - Passes comfortable local chat defaults (`CHAT_RATE_PER_SEC`, `CHAT_BURST`) from `CHAT_LIMITS.local` to `createGameServer()`.
- **`server/rpg/social/chat.js`:**
  - Adds per-channel human-conversation budgets (`CHAT_LIMITS`) and `createChatLimiter(now, overrides)` with independent token buckets per channel:
    | Channel | Sustained Rate | Burst | Purpose |
    | --- | --- | --- | --- |
    | `local` | 4 lines / sec | 12 | Natural town/tavern conversation |
    | `party` | 5 lines / sec | 15 | Fast tactical callouts in dungeons/combat |
    | `whisper` | 5 lines / sec | 15 | Private 1-on-1 conversation |
    | `region` | 3 lines / sec | 10 | Regional trade and LFG |
    | `global` | 2 lines / sec | 5 | World-wide shout (anti-spam protection) |

---

## 3. Measured 500-Player Single-City AOI Benchmark

Measured via `node --test test/scalability-single-world.test.mjs` (Node.js on Apple Silicon macOS, 500 concurrent players scattered across a 600 m × 600 m city plaza, 5-player parties exercising the priority tier, `cellSize = 32 m`, `viewRadius = 128 m`, `maxVisiblePeers = 64`):

| Metric | Measured Result | Budget / Target |
| --- | --- | --- |
| Players in single city | **500** | 500+ |
| Move & re-index all 500 players (`grid.upsert`) | **0.07 ms** | < 2 ms |
| Priority-ordered AOI query for all 500 viewers (`grid.query`) | **7.40 ms** | < 20 ms |
| **Total AOI pass (update + 500 queries)** | **7.47 ms** | **80 ms snapshot interval (< 10% budget)** |
| Average visible peers per viewer | **57.4** | ≤ 64 (`maxVisiblePeers`) |
| Max visible peers returned | **64** | 64 (party members guaranteed) |
| Active spatial grid cells | **263** | 32 m × 32 m cells |

The grid returned about 28,700 viewer–peer pairs in this sample, down from 249,500 for a complete roster. This measures the reduction in output size. The test excluded serialization, sockets, NPCs, persistence and simulation work.

---

## 4. Geographic distribution

Using the profiler's eight towns and eight players per town, the default router assigned 56 and 8 players across two worker IDs. Four IDs received 32, 8, 0 and 24 players. With eight IDs the four added workers received none in this sample. The two Daggerfall locations share a region key. A single crowded town always maps to one owner. These are deterministic assignments for string IDs starting at `0`, not measurements of worker throughput.

Keep the one simulation until a distributed prototype proves exclusive ownership during transfers, atomic cross-region trades, reconnect and crash recovery, and consistent nearby presence across map boundaries. Measure load by active players and tick cost per region before choosing boundaries. Region affinity with spillover is already safe for stateless geometry work.
