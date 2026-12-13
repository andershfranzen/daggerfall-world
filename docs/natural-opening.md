# Four live journeys from level one

Run `npm run parity:journey` with the original ARENA2 data installed. This runs all four routes in sequence and fails if the installation is missing. The latest run is saved to `progress/parity/journey/journey.tap`. Allow several minutes. Each route uses its own disposable account, database and classic world. These checks are opt-in because real-time movement, incoming damage and the available jobs can vary.

## Town delivery

The [delivery test](../test/rpg-natural-delivery.test.mjs) creates a Warrior, follows the dungeon route below and travels directly to Gothway Garden. It uses the work roster and door opening hours to select a nearby tavern. It talks to a Commoners giver and refuses other jobs until A0C00Y14 names a different building. It reads the proposed destination from the pending offer on the server. It never writes the offer sequence or limits the catalogue. The run fails after 500 draws without a suitable offer.

After accepting, the test verifies that the recipient lives in a marked residence and the character can enter it under the quest access rule. The Warrior logs out and back in with one parcel. The test verifies the destination, walks to the building and checks that simply entering pays nothing. Talking to the recipient must hand over the parcel and pay the rolled 30–75 gold. The test talks again if the recipient remains, waits one hour with the loiter action and checks that the quest ends once. Reconnecting must preserve the balance and successful journal entry without replaying either event. The test covers a successful delivery in an accessible building. It does not cover every destination, the ambush branch or unassisted discovery through dialogue.

## Opening tests

With the original ARENA2 files installed, run the following from the repository root.

```sh
RPG_NATURAL=1 RPG_INTEGRATION_STRICT=1 node --test test/rpg-natural-opening.test.mjs
```

Set `ARENA2_DIR` if the installation is outside the usual `gamedata` directories. Allow about five minutes for the tutorial, meeting and expiry cases together. The [test](../test/rpg-natural-opening.test.mjs) starts a loopback HTTP and WebSocket server on an ephemeral port. It uses all production features, an empty mod directory, and disposable account and world databases.

## Accepted tutorial

Run just this route with the installed ARENA2 files.

```sh
RPG_NATURAL=1 RPG_INTEGRATION_STRICT=1 node --test --test-name-pattern='accepted tutorial' test/rpg-natural-opening.test.mjs
```

A Warrior accepts the tutorial and follows the same seven-door walk as the other routes. The movement lesson (1012) arrives first. The test deliberately leaves the second lesson (1013) unanswered while walking out of the Hold. It checks that S0000999 starts on exit and that SQLite has queued the travel prompt (1041) behind the open question. After a fresh login the Warrior answers both prompts and travels to Daggerfall for the city lesson (1045 and 1046).

Cautious camping journeys to Whiteton and back advance the two remaining one-day timers while staying within the tutorial deadline. The test accepts prompt 1050, checks both closing messages, then logs back in to verify a single closed tutorial entry, the follow-up S0000977 and the original S0000999. This route covers leaving the dungeon early. It skips the later indoor lessons.

## Lady Brisienna

1. Register an account and create a level-one Breton Bard with the installed class data, automatic point distribution and Very High reflexes. Decline the tutorial.
2. Run from the authored start through seven doors and up the stairs to the exit. The [walker](../test/support/natural-opening.mjs) tracks the server's movement snapshots, uses starter healing potions when hurt and fails on defeat. It checks at least 300 metres of movement before leaving. A typical run covers about 371 metres horizontally and climbs 38.4 metres.
3. Leave through the exit, verify that S0000999 has started, and take a cautious camping journey to Anticlere. Travel accounts for enough personal time to deliver Lady Brisienna's invitation. Read it and travel to the town named in the letter.
4. Walk to the named tavern, enter through the door, approach Lady Brisienna and talk to her. Verify that the meeting changed quest flag 31, that SQLite recorded it and that it survives a new login.

## Missed invitation

A separate Warrior leaves the Hold and travels to Anticlere. Instead of meeting Lady Brisienna, the player uses cautious camping journeys between Anticlere and Wayrest until all three letters arrive. The driver reads each letter, checks that the contact disappears after the final warning and takes another journey until the journal closes the invitation. After login the quest must stay closed, the meeting flag must remain unset and the main campaign must still be active. This tests journeys that exceed the deadlines. It does not measure the exact moment each letter would arrive during an uninterrupted stay.

## Scope

The driver sends player input and action messages. Its dungeon turns were mapped with the existing collision route finder. It reads scene geometry and door state to guide movement, and uses the quest snapshot to select the destination. The server handles collisions, combat, clocks, inventory, travel and quest progress. The test never supplies a player position, a quest flag or extra equipment. It exercises the network protocol and persistence. Browser controls and rendering are outside its scope.

This is an opt-in real-time test. Character rolls, incoming damage and encounters can vary. A blocked journey, defeat or failed interaction produces a test failure. The [connected campaign test](campaign-verification.md) covers the later episodes with fixtures.
