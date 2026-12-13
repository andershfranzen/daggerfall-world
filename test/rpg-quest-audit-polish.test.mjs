// Regression suite for Workstream #8: Default Missions & Starter Quest Audit Polish.
// Verifies zero raw macro leaks across starter/campaign/catalog quests, end-to-end
// _BRISIEN stages (letter, reminder, tavern clue, meeting, expiry), Privateer's Hold
// opening & _TUTOR__ non-duplication, and Quest Repair idempotency with zero false positives.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { loadCatalog } from '../server/rpg/quests/catalog.js';
import { createInstance, updateQuest, answerPrompt } from '../server/rpg/quests/engine.js';
import { parseQuest } from '../server/rpg/quests/script.js';
import { expand } from '../server/rpg/quests/text.js';
import { install as installQuestRepair } from '../server/rpg/quests/repair.js';
import { installCampaignOpening } from '../server/rpg/campaign/opening.js';
import { revealCampaignDestination, updateSavedCampaignInstance } from '../server/rpg/campaign/progress.js';
import { OPENING_DUNGEON } from '../server/rpg/campaign/sites.js';
import { annotateTutorialText } from '../server/rpg/campaign/tutorial.js';
import { readNameGen, bretonName } from '../server/rpg/quests/names.js';
import { parseFactionText } from '../client/gameplay/npcs/factionFile.js';
import { localArena2 } from './support/rpg-session.mjs';

const dataPath = (process.env.ARENA2_DIR && existsSync(join(process.env.ARENA2_DIR, 'S0000999.QBN')) ? process.env.ARENA2_DIR : null) ?? localArena2();
const arenaGate = { skip: !dataPath ? 'operator ARENA2 unavailable' : false };

const ITEM_NOUNS = {
  religious: 'religious item', mens_clothing: 'clothing', womens_clothing: 'clothing', misc: 'parcel', junk: 'parcel',
  small_plant: 'plant', large_plant: 'plant', organs: 'ingredient', skin: 'ingredient', mythic: 'ingredient',
  drug: 'potion', magic_item: 'magic item', specials: 'curiosity', element: 'mineral', transport: 'parcel', deed: 'deed',
};

/** Detects any leftover raw quest macro token while allowing legitimate numeric percentages like "50%". */
function findRawMacroLeaks(text) {
  const leaks = [];
  for (const m of String(text).matchAll(/[^\s]*[%_=][^\s]*/g)) {
    const tok = m[0];
    if (/^\d+%[.,!?;:]*$/.test(tok)) continue;
    leaks.push(tok);
  }
  return leaks;
}

describe('Quest text macro expansion polish', () => {
  test('expands symmetric delimiters (=timer=, __symbol__), typos, questor/place aliases, % macros, and suppresses double articles', () => {
    const script = `
Quest: T0AUDIT1
DisplayName: Synthetic Macro Audit

QRC:
Message: 1000
%QDT: Hello %PCN (%pcf), %t of %reg! Report to _qgiver. at __qgiver__ in ___questgiver___ of ____qgiver____.
Bring the _treausre_ to _house_ within =timer= days (or =2ndpatron days, or 1stparton_ days).
Your faction is the ==qgiver== and the %god watch over the %vam. Contact lives at __contact__.

QBN:
Item _treasure_ gem
Person _questgiver_ group Questor
Person _contact_ group Resident1 remote
Place _home_ remote house2
Clock _timer_ 5.00:00 0.00:00
Clock _1stparton_ 3.00:00 0.00:00
Clock _2ndparton_ 4.00:00 0.00:00
`;
    const def = parseQuest(script);
    const host = new Proxy({
      location: () => 'town:Daggerfall/Gothway Garden',
      remoteTown: () => 'town:Daggerfall/Daggerfall',
      makeName: () => 'Alaric',
      itemName: () => 'ruby',
    }, { get: (o, k) => o[k] ?? (() => null) });
    const inst = createInstance(def, {
      uid: 'macro-audit-1',
      seed: 1,
      giver: {
        id: 'npc:1', name: 'Baren Giver', location: 'town:Daggerfall/Gothway Garden',
        faction: 41, factionName: 'The Fighters Guild', building: { name: 'The Odd Blades' },
      },
      host,
      now: 1000,
    });

    const raw = def.messages.get(1000).variants[0];
    const res = expand(raw, def, inst, {
      playerName: 'Aldora Vance',
      race: 'Breton',
      className: 'Warrior',
      here: 'town:Daggerfall/Gothway Garden',
      now: 1000,
      dateText: () => '1st of Morning Star',
      titleOf: () => 'resident',
      factionNameOf: () => 'The Fighters Guild',
      direction: 'north',
      townName: (loc) => String(loc || '').split('/').pop() || 'Gothway Garden',
    });

    assert.deepEqual(res.unknown, [], 'zero unknown % macros');
    assert.deepEqual(findRawMacroLeaks(res.text), [], `zero raw macro leaks in: ${res.text}`);
    assert.match(res.text, /1st of Morning Star: Hello Aldora Vance \(Aldora\), King of Daggerfall!/);
    assert.match(res.text, /Report to Baren Giver\. at The Odd Blades in Gothway Garden of Daggerfall\./);
    assert.match(res.text, /Bring the ruby to a house within 5 days \(or 4 days, or 3 days\)\./);
    assert.match(res.text, /Your faction is the Fighters Guild and the Divines watch over the Lyrezi\./);
    assert.doesNotMatch(res.text, /\bthe\s+the\b/i, 'no duplicate articles');
    assert.match(res.text, /Contact lives at a house\./, 'Resident1 gets a residence');
    inst.places['home.contact'].building = 'public'; // legacy saved site
    assert.equal(expand('__contact__', def, inst, {}).text, 'a local building');
    assert.doesNotMatch(res.text, /\bat public\b/i, 'never leaks raw "public" building code');
  });

  test('all 302 installed ARENA2 starter, campaign, guild, merchant, and social quests expand with zero raw macro leaks', arenaGate, () => {
    const cat = loadCatalog({ dataPath, artifact: () => true });
    const factions = parseFactionText(readFileSync(join(dataPath, 'FACTION.TXT'), 'latin1'));
    const nameBanks = readNameGen(readFileSync(join(dataPath, 'NAMEGEN.DAT')));
    const host = new Proxy({
      location: () => 'town:Daggerfall/Gothway Garden',
      remoteTown: () => 'town:Daggerfall/Daggerfall',
      remoteDungeon: () => ({ location: "town:Daggerfall/Privateer's Hold", interior: "dungeon:Daggerfall/Privateer's Hold" }),
      localDungeon: () => ({ location: 'town:Daggerfall/Gothway Garden', interior: 'dungeon:Daggerfall/Gothway Garden' }),
      makeName: (_inst, g) => bretonName(nameBanks, g, () => 0.3),
      itemName: (r) => ITEM_NOUNS[r.className] ?? r.className.replace(/_/g, ' '),
      rewardGold: () => 500,
      individual: (r) => {
        const f = r.factionId !== undefined ? factions.get(r.factionId) : null;
        if (!f || f.type !== 4) return null;
        return { factionId: f.id, name: f.name, gender: /^(lady|queen|princess|dame|mother)\b/i.test(f.name) ? 'female' : 'male' };
      },
      fixedSite: () => ({ location: 'town:Daggerfall/FixedSite', interior: null, name: 'Fixed Site' }),
      text: () => '',
    }, { get: (o, k) => o[k] ?? (() => null) });

    let totalVariants = 0;
    const leaks = [];
    const unknown = [];
    for (const [name, entry] of cat.quests) {
      const isStory = !entry.meta.group;
      const inst = createInstance(entry.def, {
        uid: `audit-${name}`,
        seed: 1,
        giver: isStory ? null : {
          id: 'npc:1', name: 'Baren Giver', location: 'town:Daggerfall/Gothway Garden',
          faction: 41, factionName: 'The Fighters Guild', building: { name: 'The Odd Blades' },
        },
        host,
        now: 1000,
      });
      for (const [msgId, msg] of entry.def.messages) {
        for (const variant of msg.variants) {
          totalVariants++;
          const res = expand(variant, entry.def, inst, {
            playerName: 'Aldora Vance',
            race: 'Breton',
            className: 'Warrior',
            here: isStory ? OPENING_DUNGEON : 'town:Daggerfall/Gothway Garden',
            now: 1000,
            dateText: () => '1st of Morning Star',
            titleOf: () => 'resident',
            factionNameOf: (fid) => factions.get(fid)?.name ?? 'The Fighters Guild',
            direction: 'north',
            makeName: (g) => bretonName(nameBanks, g, () => 0.3),
            townName: (loc) => String(loc || '').split('/').pop() || 'Gothway Garden',
            buildingName: () => 'The Golden Goose',
          });
          if (res.unknown.length) unknown.push(`${name}:${msgId}:${res.unknown.join(',')}`);
          const found = findRawMacroLeaks(res.text);
          if (found.length) leaks.push(`${name}:${msgId}:${found.join(',')}`);
        }
      }
    }

    assert.equal(cat.quests.size, 302, 'all 302 installed ARENA2 quests scanned');
    assert.ok(totalVariants > 6000, `expected >6000 variants scanned, got ${totalVariants}`);
    assert.deepEqual(unknown, [], 'zero unknown % macros across all installed quests');
    assert.deepEqual(leaks, [], 'zero raw macro token leaks across all installed quests');
  });
});

describe('_BRISIEN (Lady Brisienna) end-to-end stages', () => {
  function makeBrisienHarness(cat, factions) {
    const defBris = cat.quests.get('_BRISIEN').def;
    const defMain = cat.quests.get('S0000999').def;
    let loc = OPENING_DUNGEON;
    let minute = 100;
    const globals = new Set();
    const starts = [];
    const messages = [];
    const discovered = [];
    const automapPins = [];
    const repChanges = [];
    const player = { id: 'p-bris' };
    const tavernPortal = { id: 'portal:tavern-1', from: 'town:Daggerfall/Gothway Garden' };
    const services = {
      travel: { discover: (_p, to) => discovered.push(to) },
      portals: { into: (interior) => (interior === 'interior:Daggerfall/Gothway Garden/0,0/1' ? tavernPortal : null) },
      automap: { learnPlace: (_p, pin) => automapPins.push(pin) },
    };
    const expandMsg = (def, inst, id) => {
      const m = def.messages.get(id);
      if (!m) return '';
      return expand(m.variants[0], def, inst, {
        playerName: 'Aldora Vance', race: 'Breton', className: 'Warrior', here: loc, now: minute,
        dateText: () => '1st of Morning Star',
        titleOf: () => 'resident',
        factionNameOf: (fid) => factions.get(fid)?.name ?? 'The Blades',
        townName: (l) => String(l || '').split('/').pop() || 'Gothway Garden',
      }).text;
    };
    const host = {
      location: () => loc,
      remoteTown: () => 'town:Daggerfall/Gothway Garden',
      isAt: (pl) => (pl.interior ? loc === pl.interior : loc === pl.location),
      individual: (r) => {
        const f = factions.get(r.factionId);
        return { factionId: r.factionId, name: f?.name ?? 'Lady Brisienna', gender: 'female' };
      },
      itemName: (r) => r.className || 'letter',
      global: (i) => globals.has(i),
      setGlobal: (i, v) => (v ? globals.add(i) : globals.delete(i)),
      text: (inst, id) => expandMsg(inst.name === 'S0000999' ? defMain : defBris, inst, id),
      message: (inst, id) => {
        messages.push({ quest: inst.name, id, text: expandMsg(inst.name === 'S0000999' ? defMain : defBris, inst, id) });
        revealCampaignDestination(services, player, inst, id);
      },
      grant: (inst, k) => { if (inst.items[k]) inst.items[k].held = true; },
      adjustReputation: (_inst, k, amt) => repChanges.push({ k, amt }),
      placed() {},
      startQuest: (_inst, name) => starts.push(name),
      end: (inst) => { inst.status = 'ended'; },
    };
    const inst = createInstance(defBris, { uid: 'bris-1', seed: 7, giver: null, host, now: minute });
    inst.story = true;
    // Bind tavern interior & building name as bindPlaces() does in runtime.
    inst.places['l.01'].interior = 'interior:Daggerfall/Gothway Garden/0,0/1';
    inst.places['l.01'].buildingName = 'The Rusty Anchor';
    updateSavedCampaignInstance(inst, defBris);
    const step = (n = 4) => { for (let i = 0; i < n; i++) updateQuest(defBris, inst, host, minute); };
    return {
      defBris, defMain, inst, host, globals, starts, messages, discovered, automapPins, repChanges,
      setLoc: (l) => { loc = l; },
      advance: (mins) => { minute += mins; },
      step,
      expandMsg,
    };
  }

  test('covers Hold pause, single exit trigger, letter, tavern clue, reminder, meeting, and S0000999 handoff', arenaGate, () => {
    const cat = loadCatalog({ dataPath, artifact: () => true });
    const factions = parseFactionText(readFileSync(join(dataPath, 'FACTION.TXT'), 'latin1'));
    const h = makeBrisienHarness(cat, factions);

    // 1. Inside Privateer's Hold: contact clock paused, log step 0 set.
    h.step();
    assert.equal(h.inst.clocks['s.00'].running, false, 'contact clock waits until Hold exit');
    assert.equal(h.inst.log.some((e) => e.step === 0), true, 'opening log step 0 present');
    assert.deepEqual(h.starts, [], 'S0000999 does not start inside Privateer’s Hold');

    // 2. Exit Privateer's Hold -> starts S0000999 once, starts contact clock, removes log step 0.
    h.setLoc('town:Daggerfall/Privateer\'s Hold');
    h.step();
    assert.deepEqual(h.starts, ['S0000999']);
    assert.equal(h.inst.clocks['s.00'].running, true, 'contact clock starts on exit');
    assert.equal(h.inst.log.some((e) => e.step === 0), false, 'log step 0 removed on exit');

    // Re-enter and exit Privateer's Hold again -> never double-fires S.05.
    h.setLoc(OPENING_DUNGEON);
    h.step();
    h.setLoc('town:Daggerfall/Privateer\'s Hold');
    h.step();
    assert.deepEqual(h.starts, ['S0000999'], 'S0000999 starts strictly once even after re-entering Hold');

    // 3. Initial letter arrives after contact clock (7-14 days).
    h.advance(h.inst.clocks['s.00'].total + 5);
    h.step();
    assert.equal(h.inst.items['i.00'].held, true, 'initial letter delivered');
    assert.equal(h.inst.items['i.00'].name, 'Letter from Lady Brisienna');
    assert.ok(h.discovered.includes('town:Daggerfall/Gothway Garden'), 'tavern town discovered on travel map');
    assert.equal(h.automapPins.length, 1, 'tavern pinned as automap clue');
    assert.match(h.automapPins[0].label, /Rusty Anchor.*Lady Brisienna/);
    const letter1Text = h.expandMsg(h.defBris, h.inst, 1020);
    assert.deepEqual(findRawMacroLeaks(letter1Text), [], 'letter 1020 has zero macro leaks');
    assert.match(letter1Text, /The Rusty Anchor/);

    // 4. Reminder letter arrives after 30 days.
    h.advance(h.inst.clocks['s.01'].total + 5);
    h.step();
    assert.equal(h.inst.items['i.01'].held, true, 'reminder letter delivered');
    assert.equal(h.inst.items['i.01'].name, 'Reminder from Lady Brisienna');
    const reminderText = h.expandMsg(h.defBris, h.inst, 1021);
    assert.deepEqual(findRawMacroLeaks(reminderText), [], 'reminder 1021 has zero macro leaks');
    assert.match(reminderText, /The Rusty Anchor/);

    // 5. Meeting stage: click Lady Brisienna -> sets Global 31, logs 1011, stops timers, unsets S.02.
    h.inst.people['p.00'].clicked = true;
    h.step();
    assert.equal(h.globals.has(31), true, 'MetLadyBrisienna global 31 set');
    assert.equal(h.inst.clocks['s.02'].running, false, 'final-letter clock stopped on meeting');
    assert.equal(h.inst.tasks['s.02'].d, true, 'final-letter task disabled after meeting');
    assert.ok(h.messages.some((m) => m.id === 1015));
    assert.ok(h.messages.some((m) => m.id === 1016));
    assert.equal(h.inst.log.some((e) => e.step === 1 && /Lady Brisienna/i.test(e.text)), true);

    // S0000999 backbone picks up Global 31 and logs step 1 (1011) cleanly with zero macro leaks.
    const mainInst = createInstance(h.defMain, { uid: 'main-1', seed: 1, giver: null, host: h.host, now: 50000 });
    updateQuest(h.defMain, mainInst, h.host, 50000);
    const mainStep1 = mainInst.log.find((e) => e.step === 1);
    assert.ok(mainStep1, 'S0000999 logs step 1 once MetLadyBrisienna is set');
    assert.deepEqual(findRawMacroLeaks(mainStep1.text), [], 'S0000999 log step 1 has zero macro leaks');

    // Final-letter deadline passes -> never fires after meeting; S.04 ends _BRISIEN cleanly.
    h.advance(15 * 1440);
    h.step();
    assert.equal(h.inst.items['i.02'].held, false, 'final letter never delivered after meeting');
    assert.equal(h.inst.status, 'ended', '_BRISIEN ends cleanly after S.04');
  });

  test('missed deadline hides Lady Brisienna and disables meeting during S.04 wind-down', arenaGate, () => {
    const cat = loadCatalog({ dataPath, artifact: () => true });
    const factions = parseFactionText(readFileSync(join(dataPath, 'FACTION.TXT'), 'latin1'));
    const h = makeBrisienHarness(cat, factions);

    h.setLoc('town:Daggerfall/Privateer\'s Hold');
    h.step();
    h.advance(h.inst.clocks['s.00'].total + 5);
    h.step();
    h.advance(h.inst.clocks['s.01'].total + 5);
    h.step();
    h.advance(h.inst.clocks['s.02'].total + 5);
    h.step();

    assert.equal(h.inst.items['i.02'].held, true, 'final letter delivered');
    assert.equal(h.inst.items['i.02'].name, 'Final letter from Lady Brisienna');
    assert.equal(h.inst.people['p.00'].hidden, true, 'Lady Brisienna leaves tavern after final letter');
    assert.equal(h.inst.tasks['s.03'].d, true, 'meeting task disabled once she departs');
    assert.ok(h.repChanges.some((r) => r.amt === -15), 'reputation penalty applied');

    // Even if a stale click reaches P.00 during the 1-day wind-down, MetLadyBrisienna must not set.
    h.inst.people['p.00'].clicked = true;
    h.step();
    assert.equal(h.globals.has(31), false, 'cannot meet Lady Brisienna after final departure');
  });
});

describe('Privateer’s Hold opening and _TUTOR__ non-duplication', () => {
  test('installCampaignOpening never double-fires transfer/video if characterCreated fires twice', async () => {
    const handlers = {};
    const transfers = [];
    const videos = [];
    const started = [];
    const ctx = {
      dataPath: '/fake/arena2',
      log: { warn() {} },
      on: (ev, fn) => { handlers[ev] = fn; },
      notify: (_p, ev) => { if (ev.kind === 'questVideo') videos.push(ev); },
      services: {
        interiors: { survey: async () => {} },
        collision: {
          whenSettled: async () => ({ status: 'ready' }),
          instanceWorld: () => ({ heightAt: () => 0, isClear: () => true }),
        },
        portals: {
          into: () => ({
            kind: 'dungeon',
            from: 'town:Daggerfall/Privateer\'s Hold',
            entrances: [{ enter: { x: 1, y: 0, z: 2, yaw: 0 }, exit: { x: 10, y: 0, z: 10, yaw: 0 } }],
            exits: [{ x: 1, y: 0, z: 2 }],
            meta: { newCharacterStart: { x: 5, y: 0, z: -3, yaw: 1 } },
          }),
          transfer: (p, landing) => transfers.push({ p: p.id, landing }),
        },
      },
    };
    const { ready } = installCampaignOpening(ctx, {
      definition: () => ({}),
      start: (p, qName) => {
        started.push(qName);
        (p.rpg.quests.active).push({ name: qName });
      },
      run: () => {},
    });
    await ready;
    const player = { id: 'p-open', rpg: { quests: { active: [], done: [] } } };
    handlers.characterCreated({ player });
    handlers.characterCreated({ player }); // duplicate event must be ignored
    assert.equal(transfers.length, 1, 'opening transfer runs once');
    assert.equal(videos.length, 1, 'opening video plays once');
    assert.deepEqual(started, ['_TUTOR__', '_BRISIEN']);
  });

  test('annotateTutorialText is idempotent across repeated calls', () => {
    const once = annotateTutorialText('_TUTOR__', 1030, 'Classic save prompt.');
    const twice = annotateTutorialText('_TUTOR__', 1030, once);
    assert.equal(twice, once, 'does not duplicate Daggerfall World auto-save guidance');
    const travelOnce = annotateTutorialText('_TUTOR__', 1041, 'Classic travel prompt.');
    const travelTwice = annotateTutorialText('_TUTOR__', 1041, travelOnce);
    assert.equal(travelTwice, travelOnce, 'does not duplicate travel guidance');
  });

  test('_TUTOR__ never double-fires Lesson 8 on Privateer’s Hold re-entry or Lesson 9 on Daggerfall re-entry', arenaGate, () => {
    const { def } = loadCatalog({ dataPath }).quests.get('_TUTOR__');
    let loc = OPENING_DUNGEON;
    let minute = 100;
    const messages = [];
    const prompts = [];
    const host = {
      location: () => loc,
      isAt: (pl) => (pl.interior ? loc === pl.interior : loc === pl.location),
      text: (_, id) => `msg-${id}`,
      message: (_, id) => messages.push(id),
      prompt: (inst, id) => { if (inst.prompt) inst.prompt.text = `prompt-${id}`; prompts.push(id); },
      startQuest() {},
      end: (inst) => { inst.status = 'ended'; },
    };
    const inst = createInstance(def, { uid: 'tutor-nodup', seed: 1, giver: null, host, now: minute });
    const step = (n = 4) => { for (let i = 0; i < n; i++) updateQuest(def, inst, host, minute); };

    // Accept tutorial inside Hold
    step();
    assert.equal(inst.prompt?.id, 1010);
    assert.ok(answerPrompt(def, inst, true));
    step();
    assert.equal(messages.filter((m) => m === 1012).length, 1);

    // Answer Lesson 2 while inside Hold, then exit Hold
    minute += 10;
    step();
    assert.equal(inst.prompt?.id, 1013);
    assert.ok(answerPrompt(def, inst, true));
    step();
    loc = 'town:Daggerfall/Privateer\'s Hold';
    step();
    assert.equal(messages.filter((m) => m === 1040).length, 1, 'Lesson 8 fires on exit');
    assert.equal(inst.prompt?.id, 1041);

    // Re-enter Privateer's Hold and exit again BEFORE answering 1041: Lesson 8 must NOT double-fire and indoor timers stay stopped!
    loc = OPENING_DUNGEON;
    minute += 30;
    step();
    assert.equal(inst.clocks['s.04'].running, false, 'indoor Lesson 3 timer does not restart on re-entry');
    loc = 'town:Daggerfall/Privateer\'s Hold';
    step();
    assert.equal(messages.filter((m) => m === 1040).length, 1, 'Lesson 8 never double-fires on second Hold exit');
    assert.equal(prompts.filter((id) => id === 1041).length, 1, 'Lesson 8 prompt never double-fires');

    // Accept Lesson 8, enter Daggerfall city, leave BEFORE answering 1046, and return: Lesson 9 fires once!
    assert.ok(answerPrompt(def, inst, true));
    step();
    loc = 'town:Daggerfall/Daggerfall';
    step();
    assert.equal(messages.filter((m) => m === 1045).length, 1, 'Lesson 9 fires on Daggerfall arrival');
    assert.equal(inst.prompt?.id, 1046);
    loc = 'town:Daggerfall/Gothway Garden';
    step();
    loc = 'town:Daggerfall/Daggerfall';
    step();
    assert.equal(messages.filter((m) => m === 1045).length, 1, 'Lesson 9 never double-fires on Daggerfall re-entry before answering 1046');
  });
});

describe('Quest Repair idempotency and zero false positives on healthy starter quests', () => {
  function makeRepairEnv() {
    let seq = 0;
    const notifications = [];
    const ctx = {
      now: () => 5000,
      dirty() {},
      notify: (_p, ev) => notifications.push(ev),
      onJoin() {},
      onAction() {},
      services: {
        giveItem: (p, template, quantity = 1) => {
          const it = { id: `inv_${++seq}`, template, quantity, name: template };
          (p.rpg.inventory ||= []).push(it);
          return it;
        },
      },
    };
    installQuestRepair(ctx);
    return { repair: ctx.services.questRepair, notifications };
  }

  test('produces zero false positives and zero duplicates on healthy starter, campaign, permanent, and real-engine quests', () => {
    const { repair } = makeRepairEnv();
    const player = {
      id: 'p-healthy',
      rpg: {
        gold: 200,
        inventory: [
          { id: 'inv-gem-1', template: 'ruby', quantity: 1, name: 'Ruby' },
          { id: 'inv-amulet-1', template: 'amulet', quantity: 1, name: 'Amulet' },
        ],
        quests: {
          active: [
            {
              uid: '_TUTOR__-1',
              name: '_TUTOR__',
              title: 'Tutorial',
              status: 'active',
              places: { 'l.00': { interior: OPENING_DUNGEON, scope: 'permanent' } },
              items: {},
            },
            {
              uid: '_BRISIEN-2',
              name: '_BRISIEN',
              title: 'Lady Brisienna',
              status: 'active',
              places: {
                'l.00': { interior: OPENING_DUNGEON, scope: 'permanent' },
                'l.01': { location: 'town:Daggerfall/Gothway Garden', building: 'tavern' },
              },
              items: {
                'i.00': { name: 'Letter from Lady Brisienna', className: 'letter', held: true, placedAt: 'town:Daggerfall/Gothway Garden' },
                'i.01': { name: 'Reminder from Lady Brisienna', className: 'letter', held: true },
              },
            },
            {
              uid: 'S0000999-3',
              name: 'S0000999',
              title: 'Main Quest',
              status: 'active',
              places: { 'l.00': { interior: 'dungeon:Daggerfall/Daggerfall' } }, // no story flag -> still recognized as campaign quest
              items: {},
            },
            {
              uid: 'guild-healthy-4',
              name: 'K0C00Y08',
              title: 'Healthy Guild Quest',
              status: 'active',
              places: { 'l.00': { interior: 'dungeon:Daggerfall/Test Crypt', layoutId: 'classic:v1:ok' } },
              items: {
                'i.00': { name: 'Ruby', template: 'ruby', given: true, handedOver: false }, // older save without invId -> matched by template
                'i.01': { name: 'Permanent Gem', template: 'emerald', given: true, permanent: true }, // converted to ordinary item -> settled
                'i.02': { name: 'Gold Reward', className: 'gold', gold: 0, given: true },
                'i.03': { name: 'Placed Relic', placedAt: 'dungeon:Daggerfall/Test Crypt', markerAt: { id: 'm:1', x: 1, y: 0, z: 1 } },
              },
              foes: {
                'f.00': { name: 'Bandit', placedAt: 'dungeon:Daggerfall/Test Crypt', spawnAt: { id: 's:1', x: 2, y: 0, z: 2 } },
              },
            },
            {
              uid: 'paid-settled-5',
              name: 'A0C00Y10',
              title: 'Already Settled',
              paid: true,
              places: { 'l.00': { interior: 'dungeon:Daggerfall/Old Crypt' } },
              foes: { 'f.00': { name: 'Old Foe', placedAt: 'dungeon:Daggerfall/Old Crypt' } },
              items: { 'i.00': { name: 'Amulet', template: 'amulet', given: true } },
            },
          ],
          done: [{ uid: 'done-1', name: 'M0B00Y01', title: 'Finished Contract' }],
        },
      },
    };

    const findings = repair.scan(player);
    const actionable = findings.filter((f) => f.needsRepair);
    assert.deepEqual(actionable, [], `expected 0 actionable issues on healthy quests, got: ${JSON.stringify(actionable)}`);

    const res = repair.repair(player);
    assert.equal(res.repaired.length, 0);
    assert.equal(player.rpg.inventory.length, 2, 'inventory untouched, zero duplicated items');
  });

  test('repairs genuinely missing collected items and markers exactly once across repeated runs (idempotent)', () => {
    const { repair } = makeRepairEnv();
    const player = {
      id: 'p-broken',
      rpg: {
        gold: 100,
        inventory: [],
        quests: {
          active: [
            {
              uid: 'q-broken-1',
              name: 'K0C00Y08',
              title: 'A Rare Book',
              status: 'active',
              places: { 'l.00': { interior: 'dungeon:Daggerfall/Peristair' } },
              items: {
                'i.00': { name: 'Lost Ring', template: 'ring', given: true, handedOver: false },
                'i.01': { name: 'Placed Tome', placedAt: 'dungeon:Daggerfall/Peristair', markerMissing: true },
              },
              foes: {
                'f.00': { name: 'Dungeon Rogue', placedAt: 'dungeon:Daggerfall/Peristair', targetMissing: true },
              },
            },
          ],
          done: [],
        },
      },
    };

    const run1 = repair.repair(player);
    assert.equal(run1.repaired.length, 4, 'restores lost item, item marker, foe marker, and dungeon layout');
    assert.equal(player.rpg.inventory.filter((it) => it.template === 'ring').length, 1, 'restored ring once');
    assert.ok(player.rpg.quests.active[0].items['i.00'].invId);
    assert.ok(player.rpg.quests.active[0].items['i.00'].inventoryItemId);

    const run2 = repair.repair(player);
    const run3 = repair.repair(player);
    assert.equal(run2.repaired.length, 0, 'second repair run is a no-op');
    assert.equal(run3.repaired.length, 0, 'third repair run is a no-op');
    assert.equal(player.rpg.inventory.filter((it) => it.template === 'ring').length, 1, 'no duplicate items across repeated runs');
    assert.equal(player.rpg.gold, 100, 'gold untouched');
  });
});
