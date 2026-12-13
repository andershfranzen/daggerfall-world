# Connected campaign verification

Run `RPG_INTEGRATION_STRICT=1 node --test test/rpg-campaign-traversal.test.mjs` with the installed ARENA2 data. Set `CAMPAIGN_TRACE=1` for the individual actions. The [test](../test/rpg-campaign-traversal.test.mjs) creates a disposable SQLite database and a fresh character. The [driver](../test/support/campaign-driver.mjs) loads installed locations and uses the server's real actors, quest items, mechanisms and action handlers.

Four [live journeys](natural-opening.md) separately check survival through the opening, resuming the tutorial, meeting Lady Brisienna, missing her invitation and earning a town delivery payment. They start their own characters. The connected fixture below follows its own Bard through the seven endings.

## One route to the Totem

1. Accept the tutorial, leave Privateer's Hold through its exit, finish the tutorial in town and meet Lady Brisienna. Check the backbone and contact flag.
2. [Earn level 10](natural-progression.md) through Bard speech practice and loitering. Open all seven court episodes. Decline the optional offers in S0000002, S0000005 and S0000006. Complete Morgiah's exchange and the Lich's Soul route. Check flags 23 and 33.
3. Follow Cyndassa's lead, meet the dispatcher and courier, then recover the Emperor's letter in Orsinium and return it to Mynisera. Check flag 29.
4. Return Lhotun's letter, earning positive Underking standing. Follow Medora's quests, use the dust at the shrine, recover and read the diary, and meet Nulfaga. Check flags 43 and 0.
5. Accept the Totem episode, retrieve the Totem, advance the invitation clocks and save before delivery. Close SQLite before copying the database.

## Waiting for letters and deadlines

The fixture gives the calendar the same simulated elapsed time as the other server systems at the normal game rate. Short waits, including the tutorial and final cinematic delay, run the server tick. For long waits the character goes to a Gothway Garden inn and uses `rest.start` in loiter mode. Each wait must finish for the requested hours. Every active quest shares the resulting personal time. The driver never assigns a deadline or directly credits personal minutes. Each cold branch resumes at the save instant. This checks the ordering of timers in a simulated run. It does not measure real-time survival or the travel time to the inn.

## Seven forks of that save

Each fork checks the original quest instance and flags, a single receipt, removal of the Totem and the corresponding handover message. A visit to Nulfaga starts S0000016 through S0000008 and transfers the character into the Mantellan Crux. Using the Mantella returns the character to Shedungent, sets flag 36 and emits video cue 3 followed by the recipient's cue.

| Recipient | Receipt flag | Handover message | Ending flag | Final video cue |
| --- | ---: | ---: | ---: | ---: |
| Gothryd | 1 | 1053 | 11 | 14 |
| King of Worms | 2 | 1054 | 12 | 6 |
| Gortwog | 3 | 1052 | 13 | 8 |
| Akorithi | 4 | 1050 | 14 | 9 |
| Underking | 6 | 1055 | 16 | 15 |
| Eadwyre | 7 | 1051 | 17 | 7 |
| Brisienna | 8 | 1056 | 18 | 10 |

Each ending must finish both quests exactly once and leave no pending campaign reward. After a cold restart, flags, inventory and gold must agree with the saved outcome. Neither quest may restart or replay its video.

## Limits

This verifies the connected server-side quest chain. The Bard earns all nine level increases. The fixture places the character beside an inn resident for practice and advances runtime ticks during waits. It also supplies positions near loaded resources, travel through the portal service and lethal combat damage. The script earns its own items, reputation, deadlines, kills, story starts and flags. No fork supplies a receipt or ending. The route does not establish walking access to every objective, other leveling paths or survival, Crux puzzle navigation, playback in the browser, every optional court outcome, exact reward values for every recipient or equivalence to DOS. Separate [opening](../test/rpg-campaign-opening-route.test.mjs), [branch](../test/rpg-campaign.test.mjs) and [dungeon](../test/rpg-quest-dungeon.test.mjs) tests cover additional cases.
