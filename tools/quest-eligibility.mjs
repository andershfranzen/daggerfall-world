// Quest census by genuine eligibility (docs/quest-census.md, backlog package 17). For every QBN in the local
// installation it reports separate facts that must not be read as one another:
//   engine        'runs' means the static analyser found no unsupported instruction or resource. Approximations and
//                 ignored actions can still occur (server/rpg/quests/engine.js); see fidelity below.
//   offer         who in the world starts it and what the character needs first: an ordinary giver's group and the
//                 QuestListsManager gates mirrored from server/rpg/quests.js eligible(), or a special trigger
//   accepted      the catalogue's ordinary-offer analyser admitted the file to the offer pool (analysis.offerable).
//                 This is a static result. It is not a play check.
//   fidelity      what the engine does not reproduce exactly: the analyser's approximation and ignored-instruction
//                 lists, copied verbatim with the reason for each line
//   played        a recorded test and the portion of the quest it exercised (PLAYED below)
//   verification  whether a cited test exists and names this quest, and what kind of check it is
//   sweep         the route by which test/rpg-quest-all-offers.test.mjs runs this file through production actions, and
//                 the stages that test asserts. It iterates the catalogue rather than naming quests, so it is reported
//                 here instead of as a citation; the test fails when its executed set differs from this census.
// Givers are the source people the NPC reader marks with a quest group (server/rpg/npcs/people.js); guild joining
// routes come from package 15 (server/rpg/guilds/rules.js GROUPS); Daedra princes from package 19
// (server/rpg/special/daedra.js).
//
//   node tools/quest-eligibility.mjs            summary on stdout
//   node tools/quest-eligibility.mjs --json     one row per quest (output contract in docs/quest-census.md)
//   node tools/quest-eligibility.mjs --audit    fidelity audit: flag reasons, ignored instructions, verification gaps
//   node tools/quest-eligibility.mjs --behaviors  grouped flag and script footprints as JSON
import { ROUTES, SCRIPTED, CLAN, NO_AWARD } from '../test/support/quest-route-data.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalog } from '../server/rpg/quests/catalog.js';
import { compileAction } from '../server/rpg/quests/actions.js';
import { artifactResolver, loadMagicDef } from '../server/rpg/alchemy/magicdef.js';
import { GROUPS, DIVINES } from '../server/rpg/guilds/rules.js';
import { DAEDRA_QUESTS } from '../server/rpg/special/daedra.js';
import { VAMPIRE_INITIAL } from '../server/rpg/special/triggers.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** Selected checks against installed quests. Late-stage fixtures and offer checks have narrower coverage. */
export const PLAYED = {
  K0C00Y08: 'test/rpg-quest-dungeon.test.mjs (fixture positions; the live walk is test/rpg-quest-rare-book-walk.test.mjs)',
  K0C00Y09: 'test/rpg-quest-dungeon-jobs.test.mjs (kill and flee branches)',
  A0C01Y03: 'test/rpg-quest-dungeon-jobs.test.mjs',
  A0C10Y05: 'test/rpg-quest-social-routes.test.mjs (escort companions, payment and expiry, staged approaches)',
  K0C00Y07: 'test/rpg-quest-social-routes.test.mjs (ransom, payment and expiry, staged approaches)',
  A0C00Y10: 'test/rpg-quest.test.mjs',
  A0C00Y12: 'test/rpg-quest-site-selection.test.mjs (two distinct inns and the informant, staged approaches)',
  A0C00Y14: 'test/rpg-natural-delivery.test.mjs (level one, full offer pool, delivery, payout and two logins)',
  A0C00Y21: 'test/rpg-world-integration.test.mjs (live sockets)',
  G0B00Y00: 'test/rpg-quest-dungeon-jobs.test.mjs (authored Kynareth giver, membership refusals and acceptance)',
  O0A0AL00: 'test/rpg-special-quests.test.mjs (Thieves Guild invitation, delivery, rank zero and restart)',
  L0A01L00: 'test/rpg-special-quests.test.mjs (Brotherhood invitation, decanter delivery, rank zero and restart)',
  '$CUREVAM': 'test/rpg-special-quests.test.mjs (84-day trigger and vampire cure, staged locations)',
  '$CUREWER': 'test/rpg-special-quests.test.mjs (84-day trigger and lycanthropy cure, staged locations)',
  P0A01L00: 'test/rpg-special-quests.test.mjs (38-day trigger, fixture positions, ring reward once)',
  P0B00L01: 'test/rpg-special-quests.test.mjs (later 38-day trigger, clan faction and journal across restart)',
  S0000008: 'test/rpg-quest-dungeon.test.mjs (late-stage fixture)',
  S0000016: 'test/rpg-quest-dungeon.test.mjs (late-stage fixture)',
};
const DAEDRA_PLAYED = 'test/rpg-special-quests.test.mjs (installed demand and artifact payout, staged time, combat and quest sites)';

/**
 * Kind of evidence each cited check provides, strongest first. Anything not listed is an installed-data fixture: the
 * production actions run on the installed quest, but the fixture places the character or supplies state.
 *   live-walk          account socket movement through the route (see the census for fixture limits)
 *   live-sockets       real account sockets, staged positions
 *   runtime            the shared runtime without sockets
 *   late-stage-fixture begins from a late campaign save
 */
export const EVIDENCE_KIND = {
  A0C00Y14: 'live-walk', K0C00Y08: 'live-walk', A0C00Y21: 'live-sockets', A0C00Y10: 'runtime', S0000008: 'late-stage-fixture', S0000016: 'late-stage-fixture',
};
/** Extra test files behind a citation, beyond the one named first in PLAYED. */
const EXTRA_TESTS = { K0C00Y08: ['test/rpg-quest-rare-book-walk.test.mjs'] };

/** Per-quest offer sweep (test/rpg-quest-all-offers.test.mjs, harness test/support/quest-offers.mjs). */
export const SWEEP_TEST = 'test/rpg-quest-all-offers.test.mjs';
export const SWEEP_DEPTH = {
  ordinary: 'drawn from the full ordinary pool by quest.request, refused, drawn again, accepted; declared places, people, items, foes and clocks present; start-up prompts answered; saved and reloaded; running clocks run to their end',
  clan: 'started by services.quests.startSpecial as the vampire clan trigger does (no offer window); declared state; saved and reloaded; running clocks run to their end',
};
/** Route the sweep takes for a census row, or null when the file is outside it. */
export function sweepRoute(row) {
  if (!row.accepted || row.engine !== 'runs') return null;
  if (/^ordinary: |^operator opt-in$/.test(row.offer)) return 'ordinary';
  if (row.offer === 'vampire clan trigger') return 'clan'; // P0A01L00 and the clan's later Vampires-group work
  return null;
}

const GROUP_GIVER = {
  Commoners: 'named-building residents (daily work roll)',
  Merchants: 'shopkeepers and merchants (daily work roll)',
  Nobility: 'nobles and palace courts (daily work roll)',
  FightersGuild: 'Fighters Guild hall', MagesGuild: 'Mages Guild hall', HolyOrder: 'temple staff',
  KnightlyOrder: 'knightly order halls', DarkBrotherHood: 'Dark Brotherhood', GeneralPopulace: 'Thieves Guild',
  Witches: 'witch covens',
};
const GUILD = { FightersGuild: 'fighters', MagesGuild: 'mages', HolyOrder: 'temple', KnightlyOrder: 'knights', DarkBrotherHood: 'brotherhood', GeneralPopulace: 'thieves' };
/** How a character joins (package 15): at the hall, or by the guild's own invitation quest. */
const joinRoute = (guild) => (GROUPS[guild]?.invite ? `invitation ${GROUPS[guild].invite}` : GROUPS[guild] ? 'joins at the hall' : 'no joining route');
const SPECIAL_OK = /^(not a guild or social quest|no offer text|not in the operator quest list)/;

function triggerOf(name) {
  if (DAEDRA_QUESTS.has(name)) return 'Daedra summoning (package 19)';
  if (/^S\d{7}$|^_|^START/.test(name)) return 'main story (package 18)';
  if (name.startsWith('$')) return 'cure (packages 10/19)';
  return 'other special trigger';
}

/** Kind of reason, from the analyser's own wording (server/rpg/quests/engine.js analyseQuest, catalog.js). */
export function flagCategory(reason) {
  if (/^correction: /.test(reason)) return 'source correction';
  if (/^person [^:]+: .* is played by a generic resident$/.test(reason)) return 'generic resident for a faction person';
  return reason
    .replace(/^[^:]*:\s*/, '')
    .replace(/\bsaying\s+\d+/, 'saying N')
    .replace(/\bmsg\s+\d+/, 'msg N')
    .replace(/_[A-Za-z0-9.-]+_/g, '_x_')
    .replace(/\d+/g, 'N');
}

/** Meaning of each status, from the classifier header in server/rpg/quests/actions.js. */
const STATUS_REASON = {
  approx: 'implemented with a simpler world model than classic (actions.js status approx)',
  ignored: 'decoded, but has no runtime effect (actions.js status ignored)',
};
/** Per-action detail where the code or the installed data says more than the status does. */
const ACTION_REASON = {
  locationMarker: 'QBN 0x11 has no known effect in either the historical guide or DFU. Operands are retained.',
  placeFoe: 'Uses site markers, deterministic group offsets and a door fallback. Encounter positions and reachability are unverified.',
  placeNpc: 'Uses a private actor on a site marker or a nearby fallback. Exact room selection and path access are unverified.',
  placeItem: 'Uses the shared marker or a floor near the entrance. Some sites lack the requested marker type.',
  createFoe: 'Uses server timers, a fixed view angle and bounded walkability checks instead of camera rays and physics overlap.',
  pcAt: 'Uses bound scene IDs. Town borders, missing buildings and entrance selection can differ from the original location checks.',
  giveItemTo: 'One copy per quest symbol is shared across group members. Unclaimed evidence outlives the corpse and hosts without combat transfer it directly.',
  addDialog: 'Exposes a private conversation topic. NPC knowledge and reaction use the project speaker classification and seed.',
  dialogLink: 'Records linked subjects and reveals them through names and explicit actions. The full conversation tree is unverified.',
  rumorMill: 'Keeps private active-quest rumours. Selection and expiry do not model the full regional rumour pool.',
  addQuestor: 'Adds the work topic for this player. The full questor work pool and post-quest conversations are unverified.',
  dropQuestor: 'Stops an added speaker offering work for this player. Ordinary work roles and the original giver remain available.',
  clickedIndividual: 'Matches a talk event to the authored faction identity. Availability depends on world placement.',
  playSound: 'Sound record IDs and cadence are inferred. Actual clip selection, overlapping audio and resume behavior need comparison.',
  castOnFoe: 'Uses the server spell implementation and a per-actor queue. Exact effect timing, scaling and stacking are unverified.',
  makeIll: 'Calls the project condition service. Original infection timing, immunity and progression are unverified.',
  cure: 'Calls the project condition service. Disease and transformation state after treatment need independent comparison.',
  teleportPc: 'Resolves authored markers through server portals. Unknown marker indices can fall back to the first marker.',
  hookOther: 'no runtime effect: conversation or sound hook in a form the classifier does not run',
};

/** One structured entry per analyser line: {status, task, action, line, reason}. */
export function structuredFlag(status, text) {
  if (status === 'approx' && /^correction: /.test(text)) {
    return { status: 'correction', task: null, action: null, line: null, reason: text.slice(12) };
  }
  const person = /^person ([^:]+): (.*) is played by a generic resident$/.exec(text);
  if (person) return { status: 'approx', task: null, action: 'person', line: `person ${person[1]}`, reason: `${person[2]} is played by a generic resident` };
  const split = /^([^:]+): (.*)$/.exec(text);
  const task = split ? split[1] : null;
  const line = split ? split[2] : text;
  const action = compileAction(line)?.name ?? null;
  return { status, task, action, line, reason: ACTION_REASON[action] ?? STATUS_REASON[status] };
}

// The same keyed entries are iterated by the three installed-data test files.
export const ROUTE_DATA = 'test/support/quest-route-data.mjs';
function objectiveRoute(id) {
  const basis = { result: NO_AWARD[id] ? 'failed' : 'success', table: ROUTE_DATA };
  if (ROUTES[id]) {
    const [strategy, kinds] = ROUTES[id];
    return { ...basis, test: 'test/rpg-quest-objective-routes.test.mjs', strategy, kinds };
  }
  if (SCRIPTED[id]) return { ...basis, test: 'test/rpg-quest-scripted-routes.test.mjs', steps: SCRIPTED[id].split(' '), finalTask: NO_AWARD[id] ?? null };
  if (CLAN[id]) return { ...basis, test: 'test/rpg-quest-clan-routes.test.mjs', steps: CLAN[id] };
  return null;
}

const cache = new Map();
const testMentions = (file, id) => {
  if (!cache.has(file)) cache.set(file, existsSync(resolve(ROOT, file)) ? readFileSync(resolve(ROOT, file), 'utf8') : null);
  const src = cache.get(file);
  return src === null ? null : src.includes(id);
};

function verificationOf(id, played, route = null) {
  if (!played) return { status: 'unverified', kind: null, tests: [], missing: [] };
  const tests = [played.split(' ')[0], ...(EXTRA_TESTS[id] ?? [])];
  // Daedra checks iterate the DAEDRA table rather than spelling every quest id.
  const missing = tests.filter(f => {
    if (f === route?.test) {
      const table = ROUTES[id] ? 'ROUTES' : SCRIPTED[id] ? 'SCRIPTED' : 'CLAN';
      const binding = table === 'ROUTES' ? 'ROUTES' : 'routes';
      return !testMentions(f, 'Object.entries(' + binding + ')') ||
        !testMentions(f, table === 'ROUTES' ? 'ROUTES' : table + ' as routes') ||
        !testMentions(route.table, id);
    }
    return testMentions(f, id) === null || (!DAEDRA_QUESTS.has(id) && !testMentions(f, id));
  });
  return {
    status: missing.length ? 'citation-broken' : 'cited-test',
    kind: EVIDENCE_KIND[id] ?? 'installed-data-fixture',
    tests,
    missing,
  };
}

/** Builds the census from an ARENA2 directory. Rows keep the original key order; new keys follow. */
export function buildCensus({ dir = resolve(process.env.ARENA2_DIR || resolve(ROOT, 'gamedata/DaggerfallGameFiles/arena2')) } = {}) {
  // Artifact rewards resolve as in production (package 16's MAGIC.DEF catalogue), like tools/classic-feature-gaps.mjs.
  const magic = loadMagicDef(dir);
  const artifactTemplate = magic.error ? null : artifactResolver(magic.records.filter((r) => r.type === 1 || r.type === 2));
  const cat = loadCatalog({ dataPath: dir, artifact: artifactTemplate ? (r) => !!artifactTemplate(r.detail ?? r.classicItem?.index) : null });

  const rows = [];
  for (const f of cat.failures) {
    rows.push({
      id: f.name, engine: 'unreadable', offer: 'none', need: f.error, played: null,
      accepted: false, notAccepted: [f.error], fidelity: 'unreadable', approximations: [], ignored: [], flags: [],
      verification: verificationOf(f.name, null), sweep: null, objectiveRoute: null,
    });
  }
  for (const q of [...cat.quests.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    const m = q.meta;
    const blockers = q.analysis.unsupported.filter((u) => !SPECIAL_OK.test(u));
    const objective = objectiveRoute(q.name);
    const played = DAEDRA_QUESTS.has(q.name) ? DAEDRA_PLAYED : PLAYED[q.name] ??
      (objective ? objective.test + ' (staged objective and reload, expected ' + objective.result + ')' : null);
    const row = { id: q.name, group: m.group, membership: m.membership, minReq: m.minReq, engine: blockers.length ? 'blocked' : 'runs', blockers, played };
    const noText = q.analysis.unsupported.some((u) => /no offer text/.test(u));
    if (!m.group) {
      row.offer = 'special trigger';
      row.need = triggerOf(q.name);
    } else if (m.group === 'Vampires') {
      row.offer = 'vampire clan trigger';
      row.need = q.name === VAMPIRE_INITIAL
        ? 'first clan letter on a successful 38-day vampire check'
        : `later 38-day vampire check, clan member, ${m.minReq >= 10 ? 'clan reputation' : 'level'} ${m.minReq}`;
    } else if (noText) {
      row.offer = 'special trigger';
      row.need = `no message 1000; started by its own trigger (${Object.values(GROUPS).find((g) => g.invite === q.name)?.name ?? m.group} invitation or contact)`;
    } else if (m.adult) {
      row.offer = 'operator opt-in';
      row.need = 'adult quest (questAdult)';
    } else if (!GROUP_GIVER[m.group]) {
      row.offer = 'no ordinary giver';
      row.need = `${m.group}: no source-placed giver`;
    } else if (m.membership === 'P') {
      row.offer = 'special trigger';
      row.need = `${m.group} prospect (invitation) quest`;
    } else if (m.deity !== undefined) {
      row.offer = 'ordinary: temple member';
      row.need = `${DIVINES[m.deity]?.name ?? m.deity} temple member, rank ${m.minReq}, at that deity’s temple`;
    } else if (GUILD[m.group]) {
      const g = GUILD[m.group];
      if (m.membership === 'N') {
        row.offer = m.minReq === 0 ? 'ordinary: new character' : 'unreachable rule';
        row.need = m.minReq === 0 ? `non-member, ${GROUP_GIVER[m.group]}` : `non-member quest with minReq ${m.minReq}`;
      } else {
        row.offer = 'ordinary: guild member';
        row.need = `${g} member (${joinRoute(g)}), ${m.minReq >= 10 ? `reputation ${m.minReq}` : `rank ${m.minReq}`}`;
      }
    } else {
      const sex = m.membership === 'M' ? ' (male)' : m.membership === 'F' ? ' (female)' : '';
      row.offer = m.minReq <= 1 ? 'ordinary: new character' : 'ordinary: level or reputation';
      row.need = `${GROUP_GIVER[m.group]}${sex}${m.minReq > 1 ? `, level ${m.minReq} or reputation ${m.minReq}` : ''}`;
    }
    // Added fields (audit). Copied, not recomputed, so they match what operators see in quest.catalog.
    const { approximations, ignored } = q.analysis;
    row.accepted = q.analysis.offerable;
    row.notAccepted = [...q.analysis.unsupported];
    row.fidelity = row.engine === 'blocked' ? 'blocked' : ignored.length ? 'ignores-instructions' : approximations.length ? 'approximated' : 'unflagged';
    row.approximations = [...approximations];
    row.ignored = [...ignored];
    row.flags = [...ignored.map((x) => structuredFlag('ignored', x)), ...approximations.map((x) => structuredFlag('approx', x))];
    row.verification = verificationOf(q.name, played, objective);
    const route = sweepRoute(row);
    row.sweep = route ? { test: SWEEP_TEST, route, depth: SWEEP_DEPTH[route] } : null;
    row.objectiveRoute = objective;
    rows.push(row);
  }
  return { dir, rows, quests: cat.quests.size, failures: cat.failures.length, behaviors: behaviorReport(rows, cat.quests) };
}

// Each flag maps to one engine behavior. Quests can use several behaviors.
// Corrections are source edits, distinct from the runtime approximation categories.
const FLAG_GROUPS = {
  'Site markers for foes and items': ['placeFoe', 'placeItem'],
  'Timed encounters': ['createFoe'],
  'NPC placement and identity': ['placeNpc', 'person', 'clickedIndividual'],
  'Location checks and travel': ['pcAt', 'pcAtAny', 'teleportPc'],
  'Conversation': ['addDialog', 'dialogLink', 'rumorMill', 'addQuestor', 'dropQuestor', 'muteNpc'],
  'Item transfers to foes': ['giveItemTo'],
  'Spells and conditions': ['castOnFoe', 'makeIll', 'cure'],
  'Audio': ['playSound', 'playSong'],
  'Source corrections': ['correction'],
  'Unknown location instruction': ['locationMarker'],
};
const FLAG_GROUP = new Map(Object.entries(FLAG_GROUPS).flatMap(([group, actions]) => actions.map(action => [action, group])));

function behaviorReport(rows, quests) {
  const groups = {}, uses = {};
  const flagged = [];
  for (const row of rows) {
    if (row.engine === 'unreadable') continue;
    if (row.flags.length) flagged.push(row.id);
    for (const flag of row.flags) {
      const action = flag.status === 'correction' ? 'correction' : flag.action;
      const group = FLAG_GROUP.get(action) ?? 'Unclassified';
      const stat = groups[group] ??= { flags: 0, ids: [], actions: {} };
      stat.flags++;
      stat.actions[action] = (stat.actions[action] ?? 0) + 1;
      if (stat.ids.at(-1) !== row.id) stat.ids.push(row.id);
    }
    // Presence in an installed definition is a reach estimate. It is
    // independent of flags, route coverage, and whether a branch executes.
    const { def } = quests.get(row.id);
    const resources = [...def.resources.values()];
    const actions = new Set(def.tasks.flatMap(t => t.actions.map(a => a.name)));
    const track = (name, applies) => { if (applies) (uses[name] ??= []).push(row.id); };
    track('Non-giver person', resources.some(r => r.kind === 'person' && !r.questor));
    track('Active quest rumour', def.messages.has(1005));
    track('Outcome rumour', def.messages.has(1006) || def.messages.has(1007));
    track('Giver greeting', def.messages.has(1008) || def.messages.has(1009));
    track('Scaled gold', resources.some(r => r.kind === 'item' && r.className === 'gold' && !r.range));
    track('Scripted gold range', resources.some(r => r.kind === 'item' && r.className === 'gold' && r.range));
    track('Start timer', actions.has('startTimer'));
    track('Stop timer', actions.has('stopTimer'));
    track('Prompt', actions.has('prompt'));
    track('Random branch', actions.has('pickOne'));
    track('Until monitor', def.tasks.some(t => t.type === 'persist'));
    track('Paid branch', actions.has('clickedNpcGold'));
  }
  return { flagged, groups, uses };
}

/** Counts used by the summary, the audit and the documentation. */
export function censusTotals({ rows }) {
  const count = (f) => rows.filter(f).length;
  const parsed = rows.filter((r) => r.engine !== 'unreadable');
  return {
    files: rows.length,
    unreadable: count((r) => r.engine === 'unreadable'),
    runs: count((r) => r.engine === 'runs'),
    blocked: count((r) => r.engine === 'blocked'),
    accepted: count((r) => r.accepted),
    outsidePool: parsed.length - count((r) => r.accepted),
    withApproximation: count((r) => r.approximations.length),
    withIgnored: count((r) => r.ignored.length),
    withEither: count((r) => r.approximations.length || r.ignored.length),
    unflagged: count((r) => r.fidelity === 'unflagged'),
    cited: count((r) => r.played),
    verified: count((r) => r.verification.status === 'cited-test'),
    citationBroken: count((r) => r.verification.status === 'citation-broken'),
    acceptedUnverified: count((r) => r.accepted && r.verification.status !== 'cited-test'),
    verifiedOutsidePool: count((r) => !r.accepted && r.verification.status === 'cited-test'),
    swept: count((r) => r.sweep),
    sweptOrdinary: count((r) => r.sweep?.route === 'ordinary'),
    sweptClan: count((r) => r.sweep?.route === 'clan'),
    acceptedRouted: count(r => r.accepted && r.objectiveRoute),
    acceptedRouteSuccess: count(r => r.accepted && r.objectiveRoute?.result === 'success'),
    acceptedNotSwept: count((r) => r.accepted && !r.sweep),
    sweepOnly: count((r) => r.sweep && r.verification.status !== 'cited-test'),
    byKind: Object.fromEntries([...new Set(rows.map((r) => r.verification.kind).filter(Boolean))].sort()
      .map((k) => [k, count((r) => r.verification.kind === k)])),
  };
}

function summary(census) {
  const { rows, dir } = census;
  const t = censusTotals(census);
  const out = [];
  out.push(`${rows.length} quest files in ${dir}`);
  out.push(`static engine analysis: ${t.runs} without a known blocker, ${t.blocked} blocked, ${t.unreadable} unreadable`);
  out.push(`ordinary-offer analysis: ${t.accepted} pass, ${t.outsidePool} outside the pool`);
  out.push(`quests with a test cited in this report: ${t.cited}`);
  out.push(`fidelity flags: ${t.withApproximation} approximated, ${t.withIgnored} with an ignored instruction, ${t.unflagged} unflagged (--audit lists the reasons)`);
  out.push(`verification: ${t.verified} with a cited test that names the quest, ${t.citationBroken} broken citations; ${t.acceptedUnverified} accepted by the analyser have no cited check`);
  out.push(`offer sweep (${SWEEP_TEST}): ${t.swept} files (${t.sweptOrdinary} ordinary offers, ${t.sweptClan} clan trigger); ${t.sweepOnly} of them have no cited check; ${t.acceptedNotSwept} accepted files outside the sweep\n`);
  const by = new Map();
  for (const r of rows) {
    const k = `${r.offer}${r.engine === 'runs' ? '' : ` [engine ${r.engine}]`}`;
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  for (const [status, list] of [...by].sort((a, b) => a[0].localeCompare(b[0]))) {
    out.push(`${String(list.length).padStart(4)}  ${status}`);
    const needs = new Map();
    for (const r of list) {
      const k = r.engine === 'blocked' ? `${r.need} — ${r.blockers.join('; ')}` : r.need;
      needs.set(k, [...(needs.get(k) ?? []), r.played ? `${r.id}*` : r.id]);
    }
    for (const [need, ids] of [...needs].sort((a, b) => b[1].length - a[1].length)) out.push(`        ${String(ids.length).padStart(3)}  ${need}: ${ids.join(' ')}`);
  }
  out.push('\n* a recorded test covers this quest; see the played field in --json for its scope');
  return out.join('\n');
}

function audit(census) {
  const { rows } = census;
  const t = censusTotals(census);
  const out = [];
  out.push(`Quest fidelity audit: ${rows.length} files, ${rows.length - t.unreadable} parsed, ${t.unreadable} unreadable`);
  out.push(`  accepted by the ordinary-offer analyser   ${t.accepted}  (static; not a play check)`);
  out.push(`  runs without a known engine blocker       ${t.runs}`);
  out.push(`  with an approximation                     ${t.withApproximation}`);
  out.push(`  with an ignored instruction               ${t.withIgnored}`);
  out.push(`  with either flag                          ${t.withEither}`);
  out.push(`  with neither flag                         ${t.unflagged}`);
  out.push(`  cited test names the quest                ${t.verified}  ${Object.entries(t.byKind).map(([k, n]) => `${k} ${n}`).join(', ')}`);
  out.push(`  accepted without a citation               ${t.acceptedUnverified}`);
  out.push(`  cited but outside the ordinary pool       ${t.verifiedOutsidePool}`);
  out.push(`  broken citations                          ${t.citationBroken}`);
  out.push(`  run through the offer sweep               ${t.swept}  ordinary ${t.sweptOrdinary}, clan ${t.sweptClan}; sweep only ${t.sweepOnly}`);
  out.push(`  accepted but outside the offer sweep      ${t.acceptedNotSwept}`);
  out.push('\nIgnored instructions (no runtime effect):');
  for (const r of rows.filter((x) => x.ignored.length)) out.push(`  ${r.id.padEnd(9)} ${r.ignored.join('; ')}`);
  out.push('\nAccepted quest routes: ' + t.acceptedRouted + ' cited, ' + t.acceptedRouteSuccess + ' expect success.');
  out.push('  Objectives ending without a success award: ' + rows.filter(r => r.accepted && r.objectiveRoute?.result === 'failed').map(r => r.id).join(' '));
  out.push('\nEngine behaviors (unique quests, overlapping groups / total flags):');
  const { groups, uses } = census.behaviors;
  for (const [label, { ids, flags }] of Object.entries(groups).sort((a, b) => b[1].ids.length - a[1].ids.length)) {
    out.push(`  ${String(ids.length).padStart(4)} / ${String(flags).padStart(4)}  ${label}`);
  }
  out.push('\nScript features (all parsed quests, independent of flags or outcomes):');
  for (const [label, ids] of Object.entries(uses)) out.push(`  ${String(ids.length).padStart(4)}  ${label}`);
  out.push('\nApproximation reasons (quests affected):');
  const cats = new Map();
  for (const r of rows) for (const a of new Set(r.approximations.map(flagCategory))) cats.set(a, (cats.get(a) ?? 0) + 1);
  for (const [c, n] of [...cats].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) out.push(`  ${String(n).padStart(4)}  ${c}`);
  out.push('\nUnflagged parsed quests:');
  out.push(`  ${rows.filter((r) => r.fidelity === 'unflagged').map((r) => r.id).join(' ') || 'none'}`);
  for (const r of rows.filter((x) => x.verification.status === 'citation-broken')) out.push(`BROKEN CITATION ${r.id}: ${r.verification.missing.join(', ')}`);
  return out.join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const census = buildCensus();
  if (process.argv.includes('--behaviors')) console.log(JSON.stringify(census.behaviors, null, 1));
  else if (process.argv.includes('--json')) console.log(JSON.stringify(census.rows, null, 1));
  else if (process.argv.includes('--audit')) console.log(audit(census));
  else console.log(summary(census));
}
