# Quest objective routes

The installed-data fixtures exercise all **233 ordinary offers**. Of these, 230 reach success and three reach a failure result after the objective. The [general driver](../test/support/quest-objective-routes.mjs) covers 202 files. [Explicit routes](../test/rpg-quest-scripted-routes.test.mjs) cover 37, including six also covered by the general driver. Both use the [same route tables](../test/support/quest-route-data.mjs) as the [census](quest-census.md). These are server-side fixtures with staged movement and combat.

The [clan test](../test/rpg-quest-clan-routes.test.mjs) separately exercises all 11 vampire jobs. It installs the combat and inventory features, supplies damage and uses `combat.loot` for quest evidence. Ten are accepted by the offer analyser and the other starts only through the special trigger. In total, **240 of 243 accepted files reach success** in the fixtures. Every accepted file also has a separate [offer and reload check](quest-census.md#offer-sweep).

```sh
RPG_INTEGRATION_STRICT=1 node --test test/rpg-quest-{objective,scripted,clan}-routes.test.mjs
QUEST_ROUTES_DISCOVER=1 node --test test/rpg-quest-objective-routes.test.mjs
```

The first command requires local ARENA2 data. Without strict mode, a missing installation skips the tests. The second command also tries the general strategies on the 31 files covered only by explicit routes.

## Explicit routes and exceptions

Each entry in `SCRIPTED` specifies ordered actions on numbered quest resources. The runner checks each action, the final event, the gold balance, and the absence of a second payout after revisiting and reloading. The fixture supplies elapsed minutes, spell-cast events and just enough money for the expected expenses. A0C00Y11, A0C01Y09 and C0C00Y10 spend 20 gold each. Q0C20Y02 spends 1,000. K0C00Y03 uses the player seed `p3`. M0B11Y18 uses a stand-in individual of faction 380 for an audience.

- A0C00Y06, A0C0XY04 and A0C41Y18 reach tasks S.03, S.07 and S.05 respectively. Their installed scripts lack a `give pc` instruction. The runner checks the actual final task and one failure event. This follows the [DFU success rule](https://github.com/Interkarma/daggerfall-unity/blob/3d85a283672a4955e32992097ea7719e896dbadb/Assets/Scripts/Game/Questing/Quest.cs#L381-L384). It leaves the original DOS results unknown.
- M0B40Y30 uses `get item` for the gold and gem on the successful rescue branch. The installed messages 1060 and 1063 describe saving the guest and receiving both rewards. The [local correction](../server/rpg/quests/corrections.js) marks that ending successful without paying again or showing the separate guard-duty completion text. The tests reach the hospital after nine minutes and miss the deadline at ten minutes. This is a documented interpretation of the quest text. The original executable's journal result is unknown.
- N0B41Y24 can succeed on time alone. Its registered route takes an item and waits. The offer sweep independently demonstrates the clock-only outcome.
- The explicit routes cover ordered conversations, attacks, paid choices, spell casts, midnight vigils and hunts requiring repeated waves. Only the general strategies below run a separate idle character for each quest.

## What each general route checks

The character, giver, pool draw and acceptance are those of the [offer sweep](../test/support/quest-offers.mjs). Each file gets a fresh character who meets exactly its QuestList row. `quest.request` draws from the full ordinary pool until the seeded draw names the file, and `quest.accept` accepts it. After acceptance the driver only acts. It never writes quest tasks, clocks, globals, gold, reputation or the journal.

Each round, the driver works through one strategy's list of interaction kinds. It answers prompts between kinds and stops when production ends the quest.

| Kind | What the player does | Code path |
|---|---|---|
| item | Picks up a quest item lying where the feature placed it | `quest.click` (production action) |
| person | Talks to a quest person the feature spawned | `talk` event (stand-in `test.talk`) |
| giver | Goes back to the questor and talks | `talk` event (stand-in `test.talk`) |
| foe | Wounds a quest foe, then kills it if it is still there | stand-ins `test.wound`, then `test.slay` (`kill` event) |
| wound | Wounds without killing (flee branches) | stand-in `test.wound` |
| place | Enters every place the instance has bound | `locationChanged` event (stand-in `test.walk`) |
| use | Uses a held item the script can use | `quest.use` (production action) |
| drop | Carries a held item to its `dropped … at` place and puts it down | `quest.drop` (production action) |
| answer | Answers a waiting prompt yes, or no with `decline` | `quest.answer` (production action) |

Strategies are data in `STRATEGIES`: `direct`, `explore`, `fight`, `talk`, `spare` (never kills), `decline` (answers no) and `reverse` (meets people, items and foes in reverse order). A file's route is the first strategy, in that order, under which production reports success. `ROUTES` in [quest-route-data.mjs](../test/support/quest-route-data.mjs) records the strategy and the objective kinds that changed the instance. Moves are not recorded, and `giver` means the questor. The per-quest test asserts:

1. **Success.** The quest leaves the journal with result `success`. The feature emits exactly one `questComplete` and no `questFailed` or `questEnded`. No runtime error is logged.
2. **Same route.** The objective kinds equal the recorded ones. If production changes a branch, the test reports the new step log.
3. **Payment.** The gold gained after acceptance equals the sum of the `questReward` events the feature sent for this quest. Amounts come from the instance (`give pc` / `get item` gold); none is written into the test.
4. **No double pay.** After the end, the driver talks to the giver again, re-enters every location that still has an entity and lets a game day pass. `quest.answer` on the ended uid is refused. The character is then saved as JSON and loaded into a fresh runtime, where the driver talks to the giver and lets another day pass. Neither runtime adds gold, a reward event, an end event, a second `done` entry or an active instance.
5. **Objective required (control).** A second fresh character accepts the same file with the `idle` strategy. That strategy answers prompts, talks only to the questor and lets time pass, including clock ends. It must not reach success or gain gold. Any file that fails this control goes in `SHORTCUTS` and is not counted as a route. There are none in the recorded general routes.

A final test requires a scripted route for every ordinary file outside the general table. `SHORTCUTS` remains in the driver module and is empty. With `QUEST_ROUTES_DISCOVER=1` it tries every strategy on them and prints rows ready to paste into `ROUTES`.

## Ordinary fixture constraints

Each of these limits what a pass shows.

- **World.** This is the offer sweep's stand-in world. The giver's town has a portal for every classic building type and a second tavern for jobs with two inns. Every quest dungeon type has its own ruin in the giver's region. Reputation, guild and temple rank, and hall lookups read values the harness sets. None of the NPC, combat, travel, collision, interiors, inventory or database features is installed, and no socket is opened.
- **Movement (`test.walk`, FIXTURE POSITIONING).** The player is moved by setting `rpg.location`, and `locationChanged` fires with the payload that `interiors.js` and `travel.js` send. The move takes no travel time and passes no doors, collision or encounters. The player is placed 1 unit from each target before acting.
- **Talking (`test.talk`).** The stand-in fires `talk` with `npcs.js`'s payload `{player, entity}` after the same-location, visibility and 4.5-unit reach checks. There is no dialogue, muting or disposition. Authored individuals (`clicked individual`) are not in this world.
- **Fighting (`test.wound`, `test.slay`).** A wound removes 1 hp, and the quest tick marks the foe injured. A lethal blow sets `hp 0` and `dead`, fires `kill` and immediately calls the production quest item claim on the simulated body. Foes use the quest feature's own fallback stats because `createEnemy` is absent. There are no weapons, rolls, enemy AI, player damage or death. A route therefore shows that the script completes when the foe dies, not that the character could win the fight.
- **Markers.** In each stand-in ruin, the stand-in `services.interiors.questMarkers` reports one quest item marker at the origin. Without it, items placed in a dungeon never appear. People and foes use the feature's no-marker fallback, so no real RDB or RMB marker positions are exercised.
- **Items and rewards.** `giveItem` is absent, so a non-gold reward stays held in the journal (`it.held`). Gold goes through the sweep's `addGold` stand-in. `questComplete` is observed, but no guild or reputation feature consumes it.
- **Time.** The runtime's fallback clock runs at 5 s per game minute. When no action changes the quest, an hour passes. After 72 idle hours, time runs to the next running clock's end, at most twice. No recorded route needed a clock end.
- **Determinism.** The player ID, quest and game day seed the draw, placement and branching. Changes to the observed interaction kinds fail the test and print the steps.

## Census integration

The census records a runner, expected result and strategy or explicit steps in `objectiveRoute`. The general route is listed when both ordinary suites cover a file. Stronger existing evidence such as a live walk remains the primary citation. The route tests compare the gold credited with the amount emitted by the quest feature. They do not establish an independent original-game price or reward.

## Evidence per file

The 202 general routes credited 54,269 gold in this run. The table includes quest gold picked up during a job, including the 1,116 gold found in M0B60Y31. It excludes ordinary combat loot. The idle control is the second character with no objective. `failed` means its clock ran out and `active` means it was still waiting. The full step log of any file appears in the test's failure message and in discovery output.

| Quest | Strategy | Objective kinds | Gold paid | Rewards sent | Idle control |
|---|---|---|---:|---|---|
| 00B00Y00 | direct | giver, slay, wound | 168 | 168 gold | active, 0 gold |
| A0C00Y07 | direct | slay, talk, wound | 191 | 191 gold | failed, 0 gold |
| A0C00Y08 | direct | giver, slay, wound | 152 | 152 gold | active, 0 gold |
| A0C00Y10 | direct | answer, slay, wound | 0 | none | failed, 0 gold |
| A0C00Y12 | direct | giver, slay, talk, wound | 180 | 180 gold | active, 0 gold |
| A0C00Y14 | direct | giver, talk | 40 | 40 gold | failed, 0 gold |
| A0C00Y15 | direct | talk | 172 | 172 gold | failed, 0 gold |
| A0C00Y16 | direct | giver, talk | 180 | 180 gold | active, 0 gold |
| A0C00Y17 | explore | (entering places) | 178 | 178 gold | active, 0 gold |
| A0C00Y20 | direct | slay, talk, wound | 200 | 200 gold | active, 0 gold |
| A0C00Y21 | direct | giver, take | 152 | 152 gold | active, 0 gold |
| A0C00Y22 | direct | slay, talk, wound | 156 | 156 gold | failed, 0 gold |
| A0C01Y03 | direct | giver, talk | 167 | book, letter, 167 gold | active, 0 gold |
| A0C01Y06 | direct | slay, talk, wound | 0 | none | active, 0 gold |
| A0C01Y13 | direct | giver, take, talk | 0 | magic item | active, 0 gold |
| A0C10Y02 | direct | giver, talk | 158 | 158 gold | active, 0 gold |
| A0C10Y05 | direct | talk | 173 | 173 gold | active, 0 gold |
| A0C10Y23 | direct | giver, slay, wound | 175 | 175 gold | active, 0 gold |
| B0B00Y00 | direct | giver, slay, talk, wound | 0 | none | active, 0 gold |
| B0B00Y01 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| B0B10Y04 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| B0B20Y07 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| B0B20Y18 | direct | slay, talk, wound | 384 | 384 gold | active, 0 gold |
| B0B40Y08 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| B0B40Y09 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| B0B50Y11 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| B0B60Y12 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| B0B70Y14 | direct | giver, slay, wound | 856 | 856 gold | active, 0 gold |
| B0B70Y16 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| B0B71Y03 | talk | take, talk | 0 | none | active, 0 gold |
| B0B80Y17 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| B0C00Y05 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| B0C00Y06 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| B0C00Y10 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| B0C00Y13 | direct | giver, slay, wound | 0 | none | failed, 0 gold |
| C0B00Y00 | direct | slay, talk, wound | 168 | 168 gold | active, 0 gold |
| C0B00Y03 | direct | giver, talk | 0 | none | active, 0 gold |
| C0B00Y04 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| C0B00Y14 | direct | giver, slay, talk, wound | 0 | religious item | active, 0 gold |
| C0B10Y05 | direct | talk | 346 | 346 gold | active, 0 gold |
| C0B10Y06 | direct | giver, take | 333 | 333 gold | active, 0 gold |
| C0B10Y07 | direct | talk | 315 | 315 gold | active, 0 gold |
| C0B10Y15 | direct | giver, slay, take, wound | 0 | magic item | active, 0 gold |
| C0B20Y08 | direct | giver, take | 428 | 428 gold | active, 0 gold |
| C0B3XY09 | decline | answer, giver, slay, take, wound | 678 | 678 gold | active, 0 gold |
| C0C00Y11 | direct | slay, talk, wound | 0 | none | active, 0 gold |
| C0C00Y12 | direct | giver, talk | 0 | religious item | active, 0 gold |
| C0C00Y13 | direct | slay, talk, wound | 0 | none | active, 0 gold |
| D0B00Y00 | direct | giver, slay, wound | 181 | 181 gold | active, 0 gold |
| D0B40Y01 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| E0B00Y00 | direct | giver, slay, wound | 181 | 181 gold | active, 0 gold |
| F0B00Y00 | direct | giver, talk | 179 | religious item, 179 gold | active, 0 gold |
| G0B00Y00 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| G0B91Y01 | direct | giver, slay, take, wound | 0 | artifact | active, 0 gold |
| H0B00Y00 | direct | giver, slay, wound | 181 | 181 gold | active, 0 gold |
| I0B00Y00 | direct | giver, talk | 0 | plant, religious item | active, 0 gold |
| J0B00Y00 | direct | giver, slay, wound | 152 | 152 gold | active, 0 gold |
| K0C00Y00 | decline | answer, drop, giver, take, talk | 172 | magic item, 172 gold | active, 0 gold |
| K0C00Y02 | direct | giver, slay, take, wound | 679 | 161 gold, 193 gold, 158 gold, 167 gold | active, 0 gold |
| K0C00Y04 | reverse | giver, slay, talk, wound | 177 | 177 gold | active, 0 gold |
| K0C00Y05 | direct | answer, giver, talk | 151 | 151 gold | active, 0 gold |
| K0C00Y06 | direct | giver, slay, take, talk, use, wound | 0 | letter, letter, trinket | active, 0 gold |
| K0C00Y07 | direct | answer, giver, talk | 8 | 8 gold | active, 0 gold |
| K0C00Y08 | direct | giver, take | 176 | 176 gold | active, 0 gold |
| K0C00Y09 | spare | giver, wound | 107 | 107 gold | active, 0 gold |
| K0C01Y00 | direct | giver, slay, take, talk, wound | 171 | 171 gold | active, 0 gold |
| K0C01Y10 | direct | giver, slay, take, use, wound | 0 | none | active, 0 gold |
| K0C0XY01 | direct | giver, slay, talk, wound | 171 | trinket, 171 gold | active, 0 gold |
| K0C10Y11 | direct | talk | 158 | 158 gold | active, 0 gold |
| K0C20Y12 | direct | giver, slay, wound | 351 | 351 gold | active, 0 gold |
| K0C30Y03 | talk | slay, take, talk, use, wound | 0 | letter, diamond | active, 0 gold |
| K0C30Y13 | direct | giver, slay, wound | 304 | 304 gold | active, 0 gold |
| L0B00Y00 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| L0B00Y01 | direct | giver, slay, talk, wound | 0 | none | active, 0 gold |
| L0B00Y02 | direct | giver, slay, use, wound | 0 | none | active, 0 gold |
| L0B00Y03 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| L0B00Y04 | direct | giver, talk | 0 | none | active, 0 gold |
| L0B10Y01 | direct | giver, slay, wound | 310 | 310 gold | active, 0 gold |
| L0B10Y03 | direct | giver, slay, talk, wound | 0 | none | active, 0 gold |
| L0B20Y02 | direct | giver, slay, wound | 503 | 503 gold | active, 0 gold |
| L0B30Y03 | direct | giver, slay, wound | 708 | 708 gold | active, 0 gold |
| L0B30Y09 | direct | giver, slay, wound | 721 | 721 gold | active, 0 gold |
| L0B30Y12 | direct | slay, talk, wound | 748 | 748 gold | active, 0 gold |
| L0B30Y14 | direct | slay, talk, wound | 0 | none | failed, 0 gold |
| L0B30Y16 | direct | giver, slay, wound | 667 | 667 gold | failed, 0 gold |
| L0B40Y04 | direct | giver, slay, wound | 869 | 869 gold | active, 0 gold |
| L0B40Y13 | direct | slay, talk, wound | 874 | 874 gold | active, 0 gold |
| L0B50Y11 | direct | answer, giver, slay, talk, wound | 863 | 863 gold | active, 0 gold |
| L0B50Y15 | direct | giver, slay, take, use, wound | 0 | none | active, 0 gold |
| L0B60Y10 | direct | giver, slay, wound | 1272 | 1272 gold | active, 0 gold |
| M0B00Y00 | direct | giver, slay, wound | 158 | 158 gold | active, 0 gold |
| M0B00Y06 | direct | slay, talk, wound | 176 | 176 gold | failed, 0 gold |
| M0B00Y07 | direct | slay, talk, wound | 183 | 183 gold | active, 0 gold |
| M0B00Y15 | direct | slay, talk, wound | 177 | 177 gold | failed, 0 gold |
| M0B00Y16 | direct | giver, slay, wound | 160 | 160 gold | active, 0 gold |
| M0B00Y17 | spare | take, talk, use, wound | 163 | magic item, 163 gold | active, 0 gold |
| M0B10Y21 | direct | slay, talk, wound | 0 | potion | failed, 0 gold |
| M0B21Y19 | direct | slay, talk, wound | 0 | magic item | active, 0 gold |
| M0B30Y03 | direct | giver, slay, wound | 714 | 714 gold | active, 0 gold |
| M0B30Y04 | direct | giver, slay, wound | 736 | 736 gold | active, 0 gold |
| M0B30Y08 | direct | slay, talk, wound | 730 | 730 gold | active, 0 gold |
| M0B30Y33 | direct | giver, slay, talk, wound | 719 | religious item, 719 gold | active, 0 gold |
| M0B40Y05 | direct | answer, slay, talk, wound | 883 | 883 gold | active, 0 gold |
| M0B40Y22 | direct | giver, slay, wound | 816 | 816 gold | active, 0 gold |
| M0B40Y30 | direct | answer, talk | 804 | 804 gold, gem | failed, 0 gold |
| M0B50Y09 | direct | giver, slay, wound | 1072 | 1072 gold | active, 0 gold |
| M0B50Y20 | direct | giver, slay, wound | 969 | 969 gold | failed, 0 gold |
| M0B50Y32 | direct | slay, talk, wound | 1000 | 1000 gold | active, 0 gold |
| M0B50Y34 | direct | slay, talk, wound | 902 | parcel, 902 gold | active, 0 gold |
| M0B60Y10 | direct | giver, slay, wound | 1167 | 1167 gold | active, 0 gold |
| M0B60Y31 | direct | giver, slay, take, wound | 1116 | 1116 gold | active, 0 gold |
| M0B70Y15 | direct | giver, slay, wound | 0 | magic item | active, 0 gold |
| M0C00Y11 | direct | slay, talk, wound | 0 | none | failed, 0 gold |
| M0C00Y12 | direct | slay, talk, wound | 0 | none | failed, 0 gold |
| M0C00Y13 | direct | slay, talk, wound | 0 | none | failed, 0 gold |
| M0C00Y14 | direct | slay, talk, wound | 0 | none | failed, 0 gold |
| N0B00Y04 | direct | giver, take | 173 | 173 gold | active, 0 gold |
| N0B00Y06 | direct | giver, slay, wound | 193 | 193 gold | active, 0 gold |
| N0B00Y09 | direct | giver, talk | 198 | letter, 198 gold | active, 0 gold |
| N0B00Y17 | direct | answer, giver, take, talk, use | 0 | letter, magic item | active, 0 gold |
| N0B10Y01 | direct | giver, slay, wound | 359 | 359 gold | active, 0 gold |
| N0B10Y21 | direct | giver, slay, wound | 402 | 402 gold | active, 0 gold |
| N0B11Y18 | direct | answer, giver, slay, talk, wound | 0 | letter, magic item | active, 0 gold |
| N0B20Y05 | direct | giver, slay, wound | 0 | magic item | active, 0 gold |
| N0B20Y20 | direct | giver, slay, wound | 603 | 603 gold | active, 0 gold |
| N0B20Y25 | direct | giver, take | 496 | 496 gold | active, 0 gold |
| N0B21Y14 | direct | talk | 0 | none | active, 0 gold |
| N0B30Y15 | direct | slay, talk, wound | 731 | 731 gold | active, 0 gold |
| N0B30Y19 | direct | giver, take | 850 | 850 gold | active, 0 gold |
| N0B40Y22 | direct | slay, talk, wound | 859 | 859 gold | active, 0 gold |
| N0B50Y23 | direct | slay, talk, wound | 1139 | 1139 gold | active, 0 gold |
| N0C00Y10 | direct | giver, slay, talk, wound | 0 | none | active, 0 gold |
| N0C00Y11 | direct | giver, take | 0 | none | active, 0 gold |
| N0C00Y12 | direct | giver, slay, wound | 0 | none | active, 0 gold |
| N0C00Y13 | direct | giver, take, use | 0 | none | active, 0 gold |
| N0C00Y23 | direct | (entering places) | 152 | 152 gold | active, 0 gold |
| O0B00Y00 | direct | giver, talk | 190 | gem, 190 gold | active, 0 gold |
| O0B00Y01 | direct | giver, talk | 35 | gem, 35 gold | active, 0 gold |
| O0B00Y11 | direct | slay, take, talk, wound | 201 | 201 gold, mineral | active, 0 gold |
| O0B00Y12 | direct | talk | 194 | 194 gold | active, 0 gold |
| O0B10Y00 | direct | giver, talk | 380 | gem, 380 gold | active, 0 gold |
| O0B10Y03 | direct | giver, take | 358 | 358 gold | active, 0 gold |
| O0B10Y05 | direct | giver, take | 401 | 401 gold | active, 0 gold |
| O0B10Y06 | direct | giver, take | 386 | 386 gold | active, 0 gold |
| O0B10Y07 | direct | giver, take | 0 | none | active, 0 gold |
| O0B10Y16 | direct | talk | 389 | 389 gold | active, 0 gold |
| O0B11Y17 | decline | answer, drop, giver, take, talk | 391 | magic item, 391 gold | active, 0 gold |
| O0B1XY13 | direct | giver, talk | 367 | gem, 367 gold | active, 0 gold |
| O0B20Y02 | direct | giver, take | 631 | 631 gold | active, 0 gold |
| O0B2XY04 | direct | giver, take | 515 | 515 gold | active, 0 gold |
| O0B2XY08 | direct | giver, take | 650 | 650 gold | active, 0 gold |
| O0B2XY09 | direct | giver, slay, take, wound | 565 | 565 gold | active, 0 gold |
| O0B2XY10 | direct | giver, take | 548 | 548 gold | active, 0 gold |
| O0B2XY14 | direct | giver, talk | 597 | gem, 597 gold | active, 0 gold |
| O0B30Y14 | direct | talk | 834 | gem, 834 gold | active, 0 gold |
| O0B30Y16 | direct | giver, slay, wound | 0 | gem | active, 0 gold |
| O0B3XY15 | fight | giver, talk | 807 | gem, 807 gold | active, 0 gold |
| O0B40Y13 | direct | giver, slay, take, wound | 0 | malachite, turquoise, jade | active, 0 gold |
| O0B40Y15 | direct | giver, take | 897 | 897 gold | active, 0 gold |
| O0B4XY16 | direct | giver, talk | 919 | gem, 919 gold | active, 0 gold |
| O0B50Y17 | direct | giver, talk | 1168 | gem, 1168 gold | active, 0 gold |
| O0B60Y18 | direct | giver, take | 1472 | 1472 gold | active, 0 gold |
| Q0C00Y01 | direct | giver, slay, take, wound | 0 | magic item | active, 0 gold |
| Q0C00Y03 | direct | giver, slay, talk, wound | 0 | gem | active, 0 gold |
| Q0C00Y04 | direct | talk | 163 | 163 gold | active, 0 gold |
| Q0C00Y06 | direct | giver, slay, wound | 0 | magic item | active, 0 gold |
| Q0C00Y07 | direct | giver, slay, talk, wound | 0 | none | active, 0 gold |
| Q0C00Y08 | direct | giver, talk | 0 | book, magic item | active, 0 gold |
| Q0C0XY02 | fight | giver, talk | 0 | magic item | active, 0 gold |
| Q0C10Y00 | direct | giver, slay, take, wound | 0 | malachite, turquoise, jade | active, 0 gold |
| Q0C10Y09 | direct | giver, slay, wound | 0 | magic item | active, 0 gold |
| Q0C4XY04 | direct | giver, slay, wound | 0 | malachite | active, 0 gold |
| R0C10Y00 | direct | answer, giver, slay, talk, wound | 156 | potion, 156 gold | active, 0 gold |
| R0C10Y01 | direct | giver, talk | 0 | ruby | active, 0 gold |
| R0C10Y02 | direct | giver, talk | 190 | magic item, 190 gold | active, 0 gold |
| R0C10Y04 | direct | giver, slay, wound | 184 | 184 gold | active, 0 gold |
| R0C10Y05 | direct | slay, talk, wound | 183 | 183 gold | active, 0 gold |
| R0C10Y06 | direct | giver, take | 188 | 188 gold | active, 0 gold |
| R0C10Y08 | direct | giver, take, talk | 158 | 158 gold | active, 0 gold |
| R0C10Y09 | direct | talk | 156 | trinket, 156 gold | active, 0 gold |
| R0C10Y10 | direct | talk | 171 | 171 gold | active, 0 gold |
| R0C10Y11 | direct | talk | 178 | 178 gold | active, 0 gold |
| R0C10Y12 | direct | talk | 176 | 176 gold | active, 0 gold |
| R0C10Y13 | direct | talk | 158 | 158 gold | active, 0 gold |
| R0C10Y14 | direct | talk | 174 | 174 gold | active, 0 gold |
| R0C10Y15 | direct | talk | 160 | magic item, 160 gold | active, 0 gold |
| R0C10Y17 | direct | talk | 161 | potion, 161 gold | active, 0 gold |
| R0C10Y18 | direct | talk | 169 | gem, 169 gold | active, 0 gold |
| R0C10Y20 | direct | giver, talk | 0 | ingredient, gem | active, 0 gold |
| R0C10Y21 | direct | slay, talk, wound | 152 | 152 gold | active, 0 gold |
| R0C11Y03 | direct | giver, talk | 151 | 151 gold | active, 0 gold |
| R0C11Y16 | direct | talk | 153 | parcel, 153 gold | active, 0 gold |
| R0C11Y19 | direct | giver, talk | 178 | ring, 178 gold | active, 0 gold |
| R0C11Y26 | direct | slay, talk, wound | 160 | letter, letter, 160 gold | active, 0 gold |
| R0C11Y27 | direct | talk | 154 | potion, 154 gold | active, 0 gold |
| R0C11Y28 | direct | slay, take, talk, wound | 194 | letter, plant, 194 gold, trinket | active, 0 gold |
| R0C20Y07 | direct | slay, talk, wound | 0 | magic item | failed, 0 gold |
| R0C20Y22 | direct | talk | 0 | ruby | active, 0 gold |
| R0C30Y25 | direct | giver, slay, talk, wound | 383 | magic item, 383 gold, magic item | active, 0 gold |
| R0C4XY23 | direct | talk | 0 | ruby | active, 0 gold |
| R0C60Y24 | direct | talk | 732 | 732 gold | active, 0 gold |
| R0C60Y30 | direct | giver, slay, wound | 608 | 608 gold | active, 0 gold |
