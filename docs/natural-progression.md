# Earning the campaign level gate

With the supplied ARENA2 directory in the usual game-data location or configured through `ARENA2_DIR`, run the isolated progression check and connected campaign together.

```sh
RPG_INTEGRATION_STRICT=1 node --test test/rpg-natural-progression.test.mjs test/rpg-campaign-traversal.test.mjs
```

The [progression driver](../test/support/natural-progression.mjs) creates a Breton Bard with Very High reflexes through the character wizard. The server rolls the starting attributes and skills. The installed Bard has both Streetwise and Etiquette as primary skills. Level 10 requires a gain of at least 122 points in the skills counted toward leveling, following the [shared character rules](../client/gameplay/character/rules.js).

The Bard asks a resident about local news and rumours. Blunt questions practise Streetwise and polite questions practise Etiquette. If the resident runs out of patience, the driver ends the conversation and lets the runtime tick through the five-minute cooldown. After practising both skills it requests six hours of loitering through `rest.start`. It checks that each wait completes and repeats until the server awards level 10. Cooldowns can also cross skill-check boundaries.

The test checks nine consecutive level-up events, both skills against their improvement events, counted skill gains, maximum health, unspent attribute points and unchanged gold. The [isolated check](../test/rpg-natural-progression.test.mjs) also compares the character with the saved SQLite row and a fresh connection after a cold restart. The [connected campaign](../test/rpg-campaign-traversal.test.mjs) runs the same exercise after Brisienna's audience and checks level 10 on each restored Totem branch.

These are in-process server fixtures. The isolated test places the character in a Gothway Garden inn. Both fixtures position the Bard beside an installed resident. Practice uses the action handlers and simulated elapsed runtime, without assigning levels, skills, gold or personal time. Thousands of repeated questions demonstrate a possible route through the level gate. They give no estimate of typical play time or the difficulty of a combat build. The [campaign verification notes](campaign-verification.md) describe the separate travel and combat fixtures and how the server processes long waits.
