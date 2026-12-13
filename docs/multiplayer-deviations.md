# Multiplayer deviations from single-player assumptions

This is a fidelity QA record. It lists the places where Daggerfall World deliberately departs from a
single-player model, because many characters share one world. For each one it records why, what a
player can see, and where the code and tests are. It summarizes the existing design and adds no new
rules. It was written from the code and the repository's own documents on 2026-12-13.

**Scope of evidence.** "Classic" and "the reference" below mean the Daggerfall Unity behaviour these
modules cite in their comments and documents. Nothing here was checked against the original DOS
executable, and this record makes no claim about DOS behaviour. Where this document says
single-player, it means the reference's model of one player and one global clock.

Regression coverage written for this audit:
[test/parity-multiplayer.test.mjs](../test/parity-multiplayer.test.mjs). It covers shared-world time,
items 1–4 below.

## 1. One shared clock that never skips

| | |
|---|---|
| Single-player assumption | Resting, loitering, training, travel and prison move the one world clock forward. Everything in the world ages at once. |
| Here | World time is a pure function of wall-clock time: 12× from a fixed epoch. One player's spent hours never move it for anybody. |
| Why | Many players share one world. If one player's 8-hour sleep jumped everyone's date, other players would have their day, their weather and the shop hours moved under them. |
| Code | [server/rpg/atmosphere.js](../server/rpg/atmosphere.js) (header, `worldClock`, `spendTime`), [server/rpg/calendar.js](../server/rpg/calendar.js) (`playerMinutes`, `playerClock`) |
| Protocol doc | [calendar-rest-protocol.md](calendar-rest-protocol.md) |

**Observable consequences**

- After a 9-hour rest, the HUD clock (`clock` event from `time.sync`) shows the same shared minute it showed before. Both the rester and an onlooker read the same value. *Test:* "A rests until A’s training cooldown expires…".
- Rest runs in accelerated real time: one rested hour per `restSecondsPerHour` real seconds (default 1.5). The shared world keeps its own 12× pace during that time. The world is not paused or frozen while a character rests.
- Waiting does not bring nightfall or the next day. To reach a shop's opening hour, a vampire's night or a holiday, a player has to wait for shared time to pass. In single-player, resting would skip to it.

## 2. Personal time ledger and per-character private timers

| | |
|---|---|
| Single-player assumption | Every timer reads the one clock. Time skipped by resting expires a quest deadline, a cooldown or an incubation just as walking time does. |
| Here | Spent time goes to `p.rpg.atmosphere.personalMinutes`. Private timers read `playerMinutes(p) = shared minutes + that character's ledger`. The ledger only grows, so each character's clock is monotonic and is always at or ahead of the shared clock. |
| Why | Private timers keep the single-player cause and effect: "I slept, so my deadline came closer". The shared world stays put. |
| Readers of `playerMinutes` (code) | Training cooldown [character.js](../server/rpg/character.js) `characterTraining`. Quest clocks [quests.js](../server/rpg/quests.js) `nowFor`. Conditions/disease [conditions.js](../server/rpg/conditions.js). Loans [property.js](../server/rpg/property.js) `loanClock`. Guild timing [guilds.js](../server/rpg/guilds.js) `playerNow`. Special-quest letters [special.js](../server/rpg/special.js). Shipyard contracts [shipyard.js](../server/rpg/shipyard.js). Conjured-item and power expiry [inventory.js](../server/rpg/inventory.js), [alchemy/powers.js](../server/rpg/alchemy/powers.js). Tavern view [townServices/tavern.js](../server/rpg/townServices/tavern.js). |
| Writers of the ledger | Rest and loiter (hourly, 60 minutes per entry). Travel (the whole journey in one entry). Training (180 minutes). Prison (`days × 1440 + 240`). Direct `spendTime(p, m, reason)` calls. |

**Observable consequences, pinned by tests**

- Player A rests 9 hours after a training session. A's 720-minute cooldown, of which 540 minutes remained, has expired. Player B trained at the same shared minute and still has exactly 540 minutes left. *Test:* "A rests until…".
- A cross-bay journey (Gothway Garden → Wayrest, cautious, camping) is charged to the traveller only, as one `timeSpent` entry. It expires A's cooldown by itself. B's cooldown and location are unchanged. *Test:* "A travels…".
- Loitering recovers nothing but still counts as personal time, so it also runs out private timers. A second training session starts a new cooldown on A's clock only. *Test:* "back-to-back training…".
- When shared time passes, every character's private timer ages together, and personal ledgers do not change. *Test:* "shared time, by contrast…".
- The ledger, and so whether a timer has expired, survives a reconnect for both the rester and the peer. *Test:* "the personal ledger … survive a reconnect".
- Two characters standing side by side can have different private dates. In the browser, the personal offset is applied only to quest-deadline countdowns (`soonestQuestDeadline` in [quickslots.js](../client/gameplay/quickslots.js), `personalClockMinutes` in [quests/journey.js](../client/gameplay/quests/journey.js)). The main HUD clock shows shared time. The [calendar protocol](calendar-rest-protocol.md) and [training code](../server/rpg/character.js) use `training` as the `timeSpent` reason. The guild service ID is `train`.

## 3. Public schedules stay on the shared clock

| | |
|---|---|
| Single-player assumption | A shop's opening hours, a Sun's Rest closure, holiday prices and the daily restock follow the same clock the player just skipped forward. |
| Here | `buildingAccess.publicOpen`, the shop ledger's price/holiday context and restock day, NPC schedules, gates, weather and holiday notices all read `services.worldClock()`. None of them read a customer's personal clock. |
| Why | A shop, a gate or a holiday is shared world state. It cannot be open for one customer and closed for another standing at the same counter. |
| Code | [townServices/access.js](../server/rpg/townServices/access.js) `publicOpen`, [economy/ledger.js](../server/rpg/economy/ledger.js) `minutes`/`context`/`stockIfDue`, [npcs/places.js](../server/rpg/npcs/places.js), [economy.js](../server/rpg/economy.js) (basket return on closing) |

**Observable consequences, pinned by tests**

- A rests from 13:00 to 01:00 on A's own clock, but at 13:00 shared time a general store (06:00–23:00) is still open for A. The same call given A's personal minute would report it shut. *Test:* "A rests until…".
- A loiters from 22:00 on 19 Sun's Height into A's private Sun's Rest (day 200). The shop price context reports no holiday and the store is open, for both A and B. Once the shared clock reaches Sun's Rest, both get the holiday and the closure at once. *Test:* "shop holiday and opening follow the shared date…".
- Consequence for fidelity: unlike single-player, a player cannot rest past a shop's closing time or into a holiday price by sleeping.

## 4. Rest legality, encounters and inns in a shared world

- **Rest encounters** are rolled once for each rested personal minute through `services.restEncounter(p, minute)`, starting from the rest's shared start minute. **Awake** spawns use package 8's shared per-scene `spawnTick` (once per occupied scene and shared minute), so everyone in a scene sees the same monster population. Why: one player's accelerated rest must not spawn monsters into a scene that other players share at normal speed. Coverage: [test/rpg-calendar.test.mjs](../test/rpg-calendar.test.mjs) "encounters while resting".
- **Inn beds** are a shared reservation ledger (`tavern:` world rows) with a shared `releaseAt`. A holder's personal rest and travel are subtracted from the shared release minute ("rebased"), so the comparison never mixes two personal clocks. Code: [townServices/tavern.js](../server/rpg/townServices/tavern.js). Coverage: [test/rpg-inn-rental.test.mjs](../test/rpg-inn-rental.test.mjs), which needs installed game data.
- **Travel** does not move the shared clock. The traveller's personal clock advances by the classic journey duration. A journey breaks a rest or loiter in progress. Coverage: test/rpg-calendar.test.mjs "journey interruptions" and this audit's travel test.

## 5. Other shared-world adaptations (not time-related)

These are recorded for completeness. They have their own documents and tests, and this audit added no new coverage for them.

- **Shop stock is shared**, with a per-building ledger row. A basket holds goods off the shelf for everyone, and it returns on leaving, when the shop closes, after 15 minutes idle or 2 minutes after a disconnect. Basket contents and prices are private to their owner. [shops-and-economy.md](shops-and-economy.md).
- **Dungeon instances**: public, personal or party. Personal and party instances isolate mechanisms, defeated enemies, loot and quest markers. In single-player there is only one dungeon state. [server/rpg/interiors/instances.js](../server/rpg/interiors/instances.js), [dungeon-access.md](dungeon-access.md).
- **Ships**: two owners of the same ship type share one deck and cabin scene, while holds stay per character. House deeds are per character, so two characters can own the same building. [property.md](property.md).
- **Forced doors and admiralty quarries** are shared world rows that end once for everybody. [law.md](law.md), [server/rpg/admiralty.js](../server/rpg/admiralty.js).

## Unknowns and open items

- **Real time while resting.** The shared clock keeps running during an accelerated rest. Whether players perceive this as a lost or stretched day has not been checked in Play.
- **Holiday and weather on the private date.** A character whose personal date is a holiday gets no holiday effect until the shared date matches. This is by design (item 3), but no player-facing message explains it.
- **Unbounded drift.** Personal ledgers only grow. A long-lived character's private date can be months or years ahead of the shared one. How far ahead it can go before something becomes confusing (for example, journal dates in [quests/journey.js](../client/gameplay/quests/journey.js)) has not been measured.
- **Disease, quest, loan and letter timers.** These read `playerMinutes` (code references above). This audit tested only the training cooldown end to end. The others share the same clock function but were not driven through rest or travel to expiry here.
- **DOS behaviour.** No comparison with the original executable was made. All "single-player" statements rest on the reference Daggerfall Unity behaviour cited by the modules.
