// Each row describes the limited claim of the cited evidence. These are review
// priorities, never automatic assertions that an entire feature matches DOS.
export const register = [
  ['world', 'reference-backed', 'Archive identities, exterior blocks and entrances', 'world-formats', 'Walk the sampled entrances and return points, including graveyards.'],
  ['movement', 'approximate', 'Ground speeds, jumping, breath and collision', 'rpg-locomotion', 'Measure traversal on level ground, stairs, water and moving platforms.'],
  ['character', 'implemented', 'Character creation, derived vitals and advancement', 'rpg-character-classic', 'Compare matching class, race, biography, attributes and skill gains.'],
  ['time', 'divergent', 'Personal time and shared calendar', 'parity-multiplayer', 'Check private expiry separately from shop hours and public time.'],
  ['persistence', 'implemented', 'Inventory normalization and stack handling', 'rpg-inventory', 'Compare observable inventory before and after reload, excluding save formats.'],
  ['economy', 'implemented', 'Prices, services and regional modifiers', 'rpg-shops', 'Collect quotes with matching shop, date, item, reputation and skills.'],
  ['combat', 'implemented', 'Fixed rolls and in-world resolution', 'rpg-combat', 'Compare outcome distributions with equivalent actors and equipment.'],
  ['magic', 'implemented', 'Casting cost, resistance and active effects', 'rpg-magic', 'Compare cost, stacking, cancellation and expiration across reload.'],
  ['travel', 'implemented', 'Journey quotes and destination changes', 'rpg-travel', 'Check short trips, long trips, water crossings and deadlines.'],
  ['npcs', 'reference-backed', 'Authored residents and placement records', 'rpg-npcs-sources', 'Check schedules and quest replacements at the same hour.'],
  ['quests', 'approximate', 'Instruction handling and ordinary eligibility', 'quest-fidelity-audit', 'Resolve ignored instructions from independent observations and test each branch.'],
  ['campaign', 'implemented', 'Connected quest chain from creation through all seven endings with earned Bard levels, loiter actions, simulated runtime and staged movement and damage', 'rpg-campaign-traversal', 'Verify walking routes, survival, alternate leveling paths, optional choices and Crux puzzles.'],
  ['rendering', 'approximate', 'Six matched cameras across two runs, sampled textures and one shopkeeper in the optional visual run', 'parity-visual', 'Compare further seasons, lights, NPCs and door states with parity:visual -- --dfu.'],
  ['audio', 'unknown', 'Decoded music and sound events', 'rpg-atmosphere-client', 'Compare trigger timing and audio selections on matched routes.'],
  ['multiplayer', 'divergent', 'Coexistence, ownership and restart isolation', 'rpg-social-runtime', 'Require per-player isolation and documented exceptions.'],
].map(([domain, status, scope, suite, next]) => ({ domain, status, scope, suite: 'test/' + suite + '.test.mjs', next }));

export const suites = [...new Set([...register.map(row => row.suite),
  ...['classic-verification-e2e', 'rpg-real-daggerfall-loop', 'rpg-campaign', 'rpg-classic-parity', 'rpg-collision', 'rpg-collision-sweep',
    'rpg-quest-objective-routes', 'rpg-quest-scripted-routes', 'rpg-quest-clan-routes',
    'rpg-natural-progression', 'rpg-quest-site-selection', 'rpg-quest-effects', 'rpg-quest-runtime-hooks', 'rpg-quest-all-offers', 'rpg-campaign-opening-route',
    'rpg-quest-real-files', 'rpg-quest-opcodes-expansion', 'rpg-quest-objectives', 'rpg-calendar',
    'rpg-dungeon-mechanisms', 'rpg-automap', 'performance-regressions', 'perf-sync-broadcast', 'combat-feedback-hud',
    'dense-visibility', 'snapshot-json', 'rpg-quest-dungeon-placement',
    'rpg-special-quests', 'rpg-guild-progression', 'rpg-atmosphere-client', 'dfu-render-mods', 'rpg-presentation', 'parity-probes', 'parity-comparison', 'parity-dfu',
  ].map(name => 'test/' + name + '.test.mjs'),
])];
