// Co-op, Instances, Smaller Dungeons, Quest Repair, Delves, Living World, Survival & Endgame UI.
//
// Exports:
//   install(api)            registers the `coopWorld` panel and in-world Survival/Follower HUD overlay.
//   coopWorldView(state, s) pure view-model builder (DOM-free, unit-testable in Node).

export const PANEL_ID = 'coopWorld';

export const TABS = Object.freeze([
  { id: 'dungeons', label: 'Dungeons' },
  { id: 'delves', label: 'Delves & Bounties' },
  { id: 'quests', label: 'Party quests' },
  { id: 'living', label: 'People & caravans' },
  { id: 'survival', label: 'Survival' },
  { id: 'endgame', label: 'Renown & wardrobe' },
]);

const PAGE_BY_TAB = Object.freeze({
  delves: 'delves',
  quests: 'partyQuests',
  survival: 'survival',
  endgame: 'wardrobe',
});

const DEFAULT_DELVES = Object.freeze([
  { id: 'delve-peristair-crypt', title: 'Vault of the Ash Warden', region: 'Daggerfall', bossName: 'Ash Warden Malakor', bossHp: 240, bossMaxHp: 240, participantCount: 0, status: 'open', baseGold: 220, baseRenown: 25, scaling: { participants: 1, hpMultiplier: 1 } },
  { id: 'delve-gothway-catacombs', title: 'Gothway Hollows Breach', region: 'Daggerfall', bossName: 'Hollows Reaver', bossHp: 180, bossMaxHp: 180, participantCount: 0, status: 'open', baseGold: 150, baseRenown: 15, scaling: { participants: 1, hpMultiplier: 1 } },
  { id: 'delve-sentinel-tomb', title: 'Sunken Reliquary of Alik’r', region: "Alik'r Desert", bossName: 'Dune Lich', bossHp: 320, bossMaxHp: 320, participantCount: 0, status: 'open', baseGold: 340, baseRenown: 40, scaling: { participants: 1, hpMultiplier: 1 } },
]);

export const LIVING_REGION_PILLS = Object.freeze([
  { id: 'all', label: 'All Bay' },
  { id: 'Daggerfall', label: 'Daggerfall' },
  { id: 'Wayrest', label: 'Wayrest' },
  { id: 'Sentinel', label: 'Sentinel' },
  { id: 'Orsinium', label: 'Orsinium' },
  { id: 'Anticlere', label: 'Anticlere' },
]);

const DEFAULT_RESIDENTS = Object.freeze([
  { id: 'res-maren-vell', name: 'Maren Vell', role: 'Quartermaster', region: 'Daggerfall', town: 'Gothway Garden', building: 'market', label: 'Gothway Market Square', bio: 'Keeps Gothway Garden’s caravan manifests and supply ledgers.', recruitable: false, relationship: { affinity: 0, tier: 'Acquaintance' } },
  { id: 'res-aldric-thorne', name: 'Aldric Thorne', role: 'Sellsword Companion', region: 'Daggerfall', town: 'Gothway Garden', building: 'gate', label: 'Gothway North Gate', bio: 'A dependable Breton bladesman willing to swear companionship across doors and delves.', recruitable: true, hireGold: 50, minAffinity: 0, combatStyle: 'sword-and-shield', relationship: { affinity: 0, tier: 'Acquaintance' } },
  { id: 'res-lyra-ashford', name: 'Lyra Ashford', role: 'Hedge Alchemist', region: 'Daggerfall', town: 'Gothway Garden', building: 'shop', label: 'General Store', bio: 'Collects Iliac herbs by dawn and offers restorative aid to trusted allies.', recruitable: true, hireGold: 75, minAffinity: 10, combatStyle: 'restoration-and-frost', relationship: { affinity: 0, tier: 'Acquaintance' } },
]);

const DEFAULT_LIVING_REGIONS = Object.freeze([
  { id: 'Daggerfall', label: 'Daggerfall', towns: ['Gothway Garden', 'Daggerfall'], residentCount: 7, recruitableCount: 3, caravanCount: 3 },
  { id: 'Wayrest', label: 'Wayrest', towns: ['Wayrest'], residentCount: 4, recruitableCount: 1, caravanCount: 3 },
  { id: 'Sentinel', label: 'Sentinel', towns: ['Sentinel'], residentCount: 3, recruitableCount: 1, caravanCount: 1 },
  { id: 'Orsinium', label: 'Orsinium', towns: ['Orsinium'], residentCount: 2, recruitableCount: 1, caravanCount: 1 },
  { id: 'Anticlere', label: 'Anticlere', towns: ['Anticlere', 'Lainlyn'], residentCount: 2, recruitableCount: 0, caravanCount: 2 },
]);

const DEFAULT_CARAVANS = Object.freeze([
  {
    id: 'caravan-iliac-north',
    name: 'Gothway–Daggerfall Merchant Train',
    corridor: 'Gothway–Daggerfall',
    region: 'Daggerfall',
    nextRegion: 'Daggerfall',
    regions: ['Daggerfall'],
    actors: [
      { id: 'caravan-actor-brennan', name: 'Brennan the Wain-Master', role: 'Caravan Master' },
      { id: 'caravan-actor-kestrel', name: 'Kestrel of the Road', role: 'Outrider' },
    ],
    stopLabel: 'Gothway Garden',
    nextLabel: 'Daggerfall Gate',
    progress: 0.35,
    goods: ['spices', 'timber', 'iron-ingots'],
  },
]);

const DEFAULT_PARTY_BOARD = Object.freeze([
  { id: 'pq-peristair-purge', title: 'Purge of Peristair', site: 'dungeon:Daggerfall/The Dungeon of Peristair', goal: 4, rewardGold: 250, rewardRenown: 20, minPartySize: 2 },
  { id: 'pq-gothway-patrol', title: 'Gothway Watch Patrol', site: 'town:Daggerfall/Gothway Garden', goal: 3, rewardGold: 160, rewardRenown: 12, minPartySize: 1 },
]);

const DEFAULT_COSMETICS = Object.freeze([
  { id: 'cloak-daggerfall-crimson', slot: 'cloak', name: 'Daggerfall Crimson Cloak', rarity: 'common' },
  { id: 'cloak-sentinel-gold', slot: 'cloak', name: 'Sentinel Sun-Weave Cloak', rarity: 'rare' },
  { id: 'dye-wayrest-emerald', slot: 'dye', name: 'Wayrest Emerald Dye', rarity: 'common' },
  { id: 'heraldry-dragon-crest', slot: 'heraldry', name: 'Dragon Crest Tabard', rarity: 'epic' },
  { id: 'title-bay-explorer', slot: 'title', name: 'Explorer of the Iliac Bay', rarity: 'rare' },
]);

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = String(v);
    else if (k === 'value') n.value = String(v);
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return n;
}

function loadStyles() {
  if (typeof document === 'undefined' || document.querySelector('link[data-feature="coop-world"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('./coop-world.css', import.meta.url).href;
  link.dataset.feature = 'coop-world';
  document.head.append(link);
}

/** Pure view-model derived from RPG snapshot + server event cache (testable in Node). */
export function coopWorldView(state, cache = {}) {
  const rpg = state?.character ?? {};
  const inst = cache.instanceState ?? {
    preferredMode: rpg.dungeonInstance?.preferredMode ?? 'public',
    preferredLayout: rpg.dungeonInstance?.preferredLayout ?? rpg.dungeonLayout?.preference ?? 'classic',
    active: rpg.dungeonInstance?.active ?? null,
    recallAnchor: rpg.dungeonInstance?.recallAnchor ?? null,
    previewLayout: cache.dungeonLayout?.layout ?? {
      dungeonName: 'The Dungeon of Peristair',
      mode: rpg.dungeonInstance?.preferredLayout ?? 'classic',
      blockCount: (rpg.dungeonInstance?.preferredLayout === 'smaller') ? 5 : 8,
      layoutId: rpg.dungeonInstance?.preferredLayout === 'smaller' ? 'smaller:v1:peristair' : 'classic:v1:peristair',
    },
  };
  const survival = cache.survival ?? rpg.survival ?? {
    enabled: false, food: 100, water: 100, warmth: 100, exposure: 0, rations: 4, waterskin: 4, camp: null, penalties: { warnings: [] },
  };
  const rawLiving = cache.livingWorld ?? {
    pilotTown: 'town:Daggerfall/Gothway Garden',
    currentRegion: 'Daggerfall',
    activeRegion: 'all',
    hour: 12,
    activeTownCount: 7,
    totalResidents: 18,
    totalCaravans: 4,
    regions: DEFAULT_LIVING_REGIONS,
    residents: DEFAULT_RESIDENTS,
    caravans: DEFAULT_CARAVANS,
    follower: rpg.livingWorld?.follower ?? null,
  };
  const selectedRegion = cache.livingRegion ?? rawLiving.activeRegion ?? 'all';
  const baseResidents = Array.isArray(rawLiving.residents) ? rawLiving.residents : DEFAULT_RESIDENTS;
  const baseCaravans = Array.isArray(rawLiving.caravans) ? rawLiving.caravans : DEFAULT_CARAVANS;
  const matchRegion = (reg, target) => !target || target === 'all' || String(reg || '').toLowerCase() === String(target).toLowerCase();
  const filteredResidents = selectedRegion === 'all'
    ? baseResidents
    : baseResidents.filter((r) => matchRegion(r.region, selectedRegion) || matchRegion(r.town, selectedRegion));
  const filteredCaravans = selectedRegion === 'all'
    ? baseCaravans
    : baseCaravans.filter((c) => {
      if (Array.isArray(c.regions) && c.regions.some((rg) => matchRegion(rg, selectedRegion))) return true;
      return matchRegion(c.region, selectedRegion);
    });
  const living = {
    ...rawLiving,
    activeRegion: selectedRegion,
    regions: Array.isArray(rawLiving.regions) && rawLiving.regions.length ? rawLiving.regions : DEFAULT_LIVING_REGIONS,
    activeTownCount: rawLiving.activeTownCount ?? 7,
    totalResidents: rawLiving.totalResidents ?? baseResidents.length,
    totalCaravans: rawLiving.totalCaravans ?? baseCaravans.length,
    residents: baseResidents,
    caravans: baseCaravans,
    filteredResidents,
    filteredCaravans,
    follower: rawLiving.follower ?? rpg.livingWorld?.follower ?? null,
  };
  const delves = cache.delveBoard ?? DEFAULT_DELVES;
  const partyQuests = cache.partyQuests ?? [];
  const partyBoard = cache.partyBoard ?? DEFAULT_PARTY_BOARD;
  const repair = cache.questRepair ?? { findings: [], actionableCount: 0, history: rpg.questRepairs ?? [] };
  const seaBounties = cache.seaBounties ?? { bounties: [], admiralty: { region: 'Daggerfall', standing: 0, rank: { title: 'Unsworn' } } };
  const endgame = cache.endgame ?? {
    endgame: rpg.endgame ?? { renown: 0, firmamentId: 'warrior', specId: 'vanguard', setId: 'set-sentinel-guard', setPieces: 2, tier: { title: 'Wayfarer', rank: 0 } },
    activeBuild: null,
  };
  const wardrobe = cache.wardrobe ?? {
    wardrobe: rpg.wardrobe ?? { unlocked: ['cloak-daggerfall-crimson', 'dye-wayrest-emerald', 'title-bay-explorer'], equipped: { cloak: 'cloak-daggerfall-crimson', dye: 'dye-wayrest-emerald', title: 'title-bay-explorer' } },
    catalog: DEFAULT_COSMETICS,
  };
  const succession = cache.succession ?? rpg.succession ?? { lineageName: 'House Lineage', generation: 1, heirName: null, heirloomItemIds: [] };
  const rules = cache.optionalRules ?? {};
  const expansions = cache.expansions ?? [];
  return {
    location: rpg.location ?? state?.location ?? 'town:Daggerfall/Gothway Garden',
    inst,
    survival,
    living,
    delves,
    partyQuests,
    partyBoard,
    repair,
    seaBounties,
    endgame,
    wardrobe,
    succession,
    rules,
    expansions,
  };
}

export function install(api) {
  loadStyles();

  const ui = {
    tab: 'dungeons',
    status: '',
    cache: {},
    hudEl: null,
    livingRegion: 'all',
    bountyTargetId: '',
    bountyAmount: '200',
    bountyReason: 'Piracy off Daggerfall',
    heirInput: '',
  };

  let container = null;

  const act = (verb, args = {}, opts = {}) => {
    try {
      return api.act(verb, args, opts);
    } catch (err) {
      if (!opts?.quiet) api.message(err?.message || String(err), { kind: 'error' });
      return false;
    }
  };

  api.on?.('characterChange', () => { ui.cache = {}; ui.status = ''; rerender(); });
  api.on?.('disconnect', () => { ui.cache = {}; ui.status = ''; rerender(); });

  function syncPage(tab) {
    const commands = {
      dungeons: ['instance.status', 'dungeon.layout.info'],
      delves: ['delve.board', 'seaBounty.board'],
      quests: ['partyQuest.sync'],
      living: ['living.status'],
      survival: ['survival.status'],
      endgame: ['endgame.status', 'wardrobe.status', 'succession.status', 'rules.status', 'expansion.list'],
    };
    for (const verb of commands[tab] ?? []) {
      const args = verb === 'living.status' && ui.livingRegion !== 'all' ? { region: ui.livingRegion } : {};
      act(verb, args, { quiet: true });
    }
  }

  const rerender = () => {
    if (container?.isConnected) renderPanel(container);
    renderHud();
  };

  api.on('event', (ev) => {
    if (!ev || typeof ev !== 'object') return;
    let touched = true;
    switch (ev.kind) {
      case 'instanceState':
      case 'instanceSelection':
        ui.cache.instanceState = { ...(ui.cache.instanceState || {}), ...ev };
        break;
      case 'dungeonLayout':
        ui.cache.dungeonLayout = ev;
        if (ev.layout) {
          ui.cache.instanceState = { ...(ui.cache.instanceState || {}), previewLayout: ev.layout, preferredLayout: ev.preference ?? ev.layout.mode };
        }
        break;
      case 'delveBoard':
      case 'delveState':
      case 'delveClaim':
        if (Array.isArray(ev.board)) ui.cache.delveBoard = ev.board;
        break;
      case 'partyQuest':
        if (Array.isArray(ev.quests)) ui.cache.partyQuests = ev.quests;
        if (Array.isArray(ev.board)) ui.cache.partyBoard = ev.board;
        break;
      case 'questRepair':
        ui.cache.questRepair = ev;
        break;
      case 'livingWorld':
        ui.cache.livingWorld = ev;
        if (ev.activeRegion) ui.livingRegion = ev.activeRegion;
        break;
      case 'livingCaravan':
        ui.cache.livingWorld = {
          ...(ui.cache.livingWorld || {}),
          caravans: Array.isArray(ev.caravans) ? ev.caravans : ui.cache.livingWorld?.caravans,
          totalCaravans: ev.totalCaravans ?? ui.cache.livingWorld?.totalCaravans,
        };
        break;
      case 'follower':
        ui.cache.livingWorld = { ...(ui.cache.livingWorld || {}), follower: ev.follower };
        break;
      case 'survival':
        ui.cache.survival = ev.survival;
        break;
      case 'seaBounty':
      case 'seaBountyClaimed':
        ui.cache.seaBounties = { bounties: ev.bounties ?? [], admiralty: ev.admiralty };
        break;
      case 'endgame':
        ui.cache.endgame = ev;
        break;
      case 'buildComparison':
        ui.cache.buildComparison = ev.comparison;
        break;
      case 'wardrobe':
        ui.cache.wardrobe = ev;
        break;
      case 'succession':
        ui.cache.succession = ev.succession;
        break;
      case 'optionalRules':
        ui.cache.optionalRules = ev.rules ?? {};
        break;
      case 'expansions':
        ui.cache.expansions = ev.provinces ?? [];
        break;
      default:
        touched = false;
    }
    if (touched) {
      if (ev.text) ui.status = ev.text;
      rerender();
    }
  });

  api.on('state', () => renderHud());
  api.on('screen', () => renderHud());
  api.on('panel', (p) => {
    if (!p?.open || api.panel !== p.id) return;
    const tab = Object.keys(PAGE_BY_TAB).find((key) => PAGE_BY_TAB[key] === p.id);
    if (tab || p.id === PANEL_ID) syncPage(tab ?? ui.tab);
  });
  api.on('panelDetail', (d) => {
    if (d?.id === PANEL_ID && d.detail?.tab && TABS.some((t) => t.id === d.detail.tab)) {
      openTab(d.detail.tab);
    }
  });

  // ------------------------------------------------------------ In-world compact HUD widget
  function meterBar(label, value, cls) {
    const pct = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    return el('div', { class: `cw-meter ${cls}` },
      el('div', { class: 'cw-meter-head' }, el('span', { text: label }), el('span', { text: `${pct}%` })),
      el('div', { class: 'cw-meter-track' }, el('div', { class: 'cw-meter-fill', style: `width:${pct}%` })),
    );
  }

  function renderHud() {
    if (typeof document === 'undefined') return;
    const host = document.getElementById('hud') || document.body;
    if (!host) return;
    const v = coopWorldView(api.state, ui.cache);
    const showSurvival = Boolean(v.survival?.enabled);
    const showFollower = Boolean(v.living?.follower?.active);
    const inWorld = api.screen === 'game' || Boolean(document.getElementById('hud') && !document.getElementById('hud').hidden);

    if (!inWorld || (!showSurvival && !showFollower)) {
      if (ui.hudEl) ui.hudEl.hidden = true;
      return;
    }

    if (!ui.hudEl || !ui.hudEl.isConnected) {
      ui.hudEl = el('aside', { class: 'cw-hud', id: 'cw-world-hud', 'aria-label': 'Living World & Survival HUD' });
      host.append(ui.hudEl);
    }
    ui.hudEl.hidden = false;
    ui.hudEl.replaceChildren();

    if (showSurvival) {
      const s = v.survival;
      const warnText = s.penalties?.warnings?.length ? s.penalties.warnings.join(' · ') : (s.camp?.active ? 'Campfire Lit' : 'Steady');
      ui.hudEl.append(
        el('div', { class: 'cw-hud-card', 'data-hud-survival': '' },
          el('div', { class: 'cw-hud-title' }, el('strong', { text: 'Survival' }), el('span', { class: 'cw-badge', text: warnText })),
          meterBar('Food', s.food, 'cw-food'),
          meterBar('Water', s.water, 'cw-water'),
          meterBar('Warmth', s.warmth, 'cw-warmth'),
          el('div', { class: 'cw-hud-actions' },
            el('button', { type: 'button', class: 'cw-btn-sm', text: `Eat (${s.rations ?? 0})`, onclick: () => act('survival.eat', {}) }),
            el('button', { type: 'button', class: 'cw-btn-sm', text: `Drink (${s.waterskin ?? 0})`, onclick: () => act('survival.drink', {}) }),
            el('button', { type: 'button', class: 'cw-btn-sm', text: s.camp?.active ? 'Pack Camp' : 'Camp', onclick: () => act('survival.camp', { action: s.camp?.active ? 'pack' : 'pitch' }) }),
          ),
        ),
      );
    }

    if (showFollower) {
      const f = v.living.follower;
      ui.hudEl.append(
        el('div', { class: 'cw-hud-card', 'data-hud-follower': '' },
          el('div', { class: 'cw-hud-title' }, el('strong', { text: f.name }), el('span', { class: 'cw-badge', text: f.stance || 'follow' })),
          el('div', { class: 'cw-hud-sub', text: `${f.role} · ${f.location || v.location}` }),
          el('div', { class: 'cw-hud-actions' },
            el('button', { type: 'button', class: 'cw-btn-sm', text: 'Recall', onclick: () => act('follower.recall', {}) }),
            el('button', { type: 'button', class: 'cw-btn-sm', text: f.stance === 'hold' ? 'Follow' : 'Hold', onclick: () => act('follower.stance', { stance: f.stance === 'hold' ? 'follow' : 'hold' }) }),
            el('button', { type: 'button', class: 'cw-btn-sm', text: 'Dismiss', onclick: () => act('follower.dismiss', {}) }),
          ),
        ),
      );
    }
  }

  // ------------------------------------------------------------ Main Panel Renderers
  function renderDungeonsTab(v) {
    const inst = v.inst;
    const layout = inst.previewLayout ?? {};
    const modeRow = el('div', { class: 'cw-row' },
      ['public', 'personal', 'party'].map((mode) =>
        el('button', {
          type: 'button',
          class: `cw-chip${inst.preferredMode === mode ? ' active' : ''}`,
          'data-instance-mode': mode,
          text: mode[0].toUpperCase() + mode.slice(1),
          onclick: () => act('instance.select', { mode, layoutMode: inst.preferredLayout }),
        }),
      ),
    );
    const layoutRow = el('div', { class: 'cw-row' },
      ['classic', 'smaller'].map((lm) =>
        el('button', {
          type: 'button',
          class: `cw-chip${inst.preferredLayout === lm ? ' active' : ''}`,
          'data-layout-mode': lm,
          text: lm === 'smaller' ? 'Smaller dungeon' : 'Classic dungeon',
          onclick: () => {
            act('dungeon.layout.select', { mode: lm });
            act('instance.select', { mode: inst.preferredMode, layoutMode: lm });
          },
        }),
      ),
    );

    return el('div', { class: 'cw-grid' },
      el('section', { class: 'cw-card' },
        el('h3', { text: 'Enter a dungeon' }),
        el('p', { class: 'cw-muted', text: 'Public shares the dungeon with everyone. Personal is private to you. Party shares it with your group.' }),
        el('div', { class: 'cw-label', text: 'Who can join' }),
        modeRow,
        el('div', { class: 'cw-label', text: 'Dungeon layout' }),
        layoutRow,
        el('div', { class: 'cw-meta-box' },
          el('div', { text: `Target Site: ${layout.dungeonName || 'The Dungeon of Peristair'}` }),
          el('div', { text: inst.active ? 'You have an active dungeon.' : 'You are outside the dungeon.' }),
        ),
        el('div', { class: 'cw-row' },
          el('button', { type: 'button', class: 'cw-btn primary', text: 'Enter dungeon', onclick: () => act('instance.enter', { mode: inst.preferredMode, layoutMode: inst.preferredLayout }) }),
          el('button', { type: 'button', class: 'cw-btn', text: 'Leave dungeon', onclick: () => act('instance.leave', {}) }),
          el('button', { type: 'button', class: 'cw-btn', text: 'Recover party', onclick: () => act('instance.recover', {}) }),
        ),
      ),
      el('section', { class: 'cw-card' },
        el('h3', { text: 'Instance Recall Anchor' }),
        el('p', { class: 'cw-muted', text: 'Bind Recall to your active instance and layoutId so returning restores the exact dungeon geometry.' }),
        el('div', { class: 'cw-meta-box' },
          el('div', { text: inst.recallAnchor ? `Bound: ${inst.recallAnchor.location} (${inst.recallAnchor.mode} · ${inst.recallAnchor.layoutId || 'classic'})` : 'No instance Recall anchor set.' }),
        ),
        el('div', { class: 'cw-row' },
          el('button', { type: 'button', class: 'cw-btn', text: 'Set Recall Anchor', onclick: () => act('instance.recallSet', {}) }),
          el('button', { type: 'button', class: 'cw-btn', text: 'Return to Anchor', onclick: () => act('instance.recallReturn', {}) }),
        ),
      ),
    );
  }

  function renderDelvesTab(v) {
    const delveCards = v.delves.map((d) => {
      const pct = Math.max(0, Math.min(100, Math.round((d.bossHp / Math.max(1, d.bossMaxHp)) * 100)));
      return el('div', { class: 'cw-item-card', 'data-delve': d.id },
        el('div', { class: 'cw-item-head' },
          el('strong', { text: d.title }),
          el('span', { class: `cw-badge status-${d.status}`, text: `${d.status.toUpperCase()} · ${d.participantCount} active` }),
        ),
        el('div', { class: 'cw-muted', text: `${d.bossName} (${d.region}) · Scaling ${d.scaling?.hpMultiplier ?? 1}x · Base ${d.baseGold}g / ${d.baseRenown} Renown` }),
        el('div', { class: 'cw-meter cw-boss' },
          el('div', { class: 'cw-meter-head' }, el('span', { text: d.bossName }), el('span', { text: `${d.bossHp} / ${d.bossMaxHp} HP` })),
          el('div', { class: 'cw-meter-track' }, el('div', { class: 'cw-meter-fill', style: `width:${pct}%` })),
        ),
        el('div', { class: 'cw-row' },
          el('button', { type: 'button', class: 'cw-btn', text: 'Join Public Delve', onclick: () => act('delve.join', { delveId: d.id }) }),
          el('button', { type: 'button', class: 'cw-btn primary', text: 'Engage Boss', onclick: () => act('delve.engage', { delveId: d.id, damage: 45 }) }),
          el('button', { type: 'button', class: 'cw-btn', text: 'Claim Reward', onclick: () => act('delve.claim', { delveId: d.id }) }),
          el('button', { type: 'button', class: 'cw-btn', text: 'Reset Run', onclick: () => act('delve.reset', { delveId: d.id }) }),
        ),
      );
    });

    const bountyList = (v.seaBounties.bounties ?? []).map((b) =>
      el('div', { class: 'cw-item-card' },
        el('div', { class: 'cw-item-head' },
          el('strong', { text: `Target: ${b.targetName} — ${b.amount}g` }),
          el('span', { class: 'cw-badge', text: b.status }),
        ),
        el('div', { class: 'cw-muted', text: `${b.reason} · Posted by ${b.posterName} (${b.region})` }),
        el('div', { class: 'cw-row' },
          b.status === 'open' && el('button', { type: 'button', class: 'cw-btn', text: 'Accept Hunt', onclick: () => act('seaBounty.accept', { bountyId: b.id }) }),
          b.claimableByMe && el('button', { type: 'button', class: 'cw-btn primary', text: 'Claim Escrow Payout', onclick: () => act('seaBounty.claim', { bountyId: b.id }) }),
        ),
      ),
    );

    return el('div', { class: 'cw-grid' },
      el('section', { class: 'cw-card' },
        el('h3', { text: 'Repeatable Group PvE Delve Board' }),
        el('p', { class: 'cw-muted', text: 'Public group boss encounters with dynamic participant scaling and contributor rewards separate from classic dungeon treasure.' }),
        ...delveCards,
      ),
      el('section', { class: 'cw-card' },
        el('h3', { text: 'Admiralty Player-Funded Sea Bounties' }),
        el('p', { class: 'cw-muted', text: `Region: ${v.seaBounties.admiralty?.region ?? 'Daggerfall'} · Rank: ${v.seaBounties.admiralty?.rank?.title ?? 'Unsworn'}` }),
        el('div', { class: 'cw-form-row' },
          el('input', { type: 'text', placeholder: 'Target Captain ID', value: ui.bountyTargetId, oninput: (e) => { ui.bountyTargetId = e.target.value; } }),
          el('input', { type: 'number', placeholder: 'Gold', value: ui.bountyAmount, oninput: (e) => { ui.bountyAmount = e.target.value; } }),
          el('button', {
            type: 'button',
            class: 'cw-btn primary',
            text: 'Fund Bounty',
            onclick: () => act('seaBounty.post', { targetId: Number(ui.bountyTargetId), amount: Number(ui.bountyAmount), reason: ui.bountyReason }),
          }),
        ),
        bountyList.length ? el('div', { class: 'cw-stack' }, ...bountyList) : el('p', { class: 'cw-muted', text: 'No active player-funded sea bounties posted.' }),
      ),
    );
  }

  function renderQuestsTab(v) {
    const activeNodes = v.partyQuests.map((q) =>
      el('div', { class: 'cw-item-card' },
        el('div', { class: 'cw-item-head' },
          el('strong', { text: q.title }),
          el('span', { class: 'cw-badge', text: `${q.progress}/${q.goal} · ${q.status}` }),
        ),
        el('div', { class: 'cw-muted', text: `${q.site}${q.layoutId ? ` · Layout ${q.layoutId}` : ''} · Reward ${q.rewardGold}g + ${q.rewardRenown} Renown (once per member)` }),
        el('div', { class: 'cw-row' },
          q.status === 'active' && el('button', { type: 'button', class: 'cw-btn', text: 'Record Progress', onclick: () => act('partyQuest.contribute', { uid: q.uid, amount: 1 }) }),
          (q.status === 'ready' || q.status === 'completed') && !q.claimed && el('button', { type: 'button', class: 'cw-btn primary', text: 'Hand In & Claim Once', onclick: () => act('partyQuest.handIn', { uid: q.uid }) }),
        ),
      ),
    );

    const boardNodes = v.partyBoard.map((t) =>
      el('div', { class: 'cw-item-card' },
        el('div', { class: 'cw-item-head' },
          el('strong', { text: t.title }),
          el('span', { class: 'cw-badge', text: `${t.rewardGold}g · Min ${t.minPartySize}` }),
        ),
        el('div', { class: 'cw-muted', text: `${t.site} · Goal ${t.goal}` }),
        el('button', { type: 'button', class: 'cw-btn', text: 'Accept for Party', onclick: () => act('partyQuest.accept', { templateId: t.id }) }),
      ),
    );

    const repairFindings = (v.repair.findings ?? []).slice(0, 6).map((f) =>
      el('li', { class: f.needsRepair ? 'cw-warn' : '' }, `${f.questName}: ${f.detail}`),
    );

    return el('div', { class: 'cw-grid' },
      el('section', { class: 'cw-card' },
        el('h3', { text: 'Co-op Party Quests' }),
        activeNodes.length ? el('div', { class: 'cw-stack' }, ...activeNodes) : el('p', { class: 'cw-muted', text: 'No active party quests. Form a party and accept one below.' }),
        el('h4', { text: 'Available Party Contracts' }),
        ...boardNodes,
      ),
      el('details', { class: 'cw-card', 'data-quest-repair': '' },
        el('summary', { text: 'Quest support' }),
        el('p', { class: 'cw-muted', text: 'Reconciles missing targets, dungeon markers, or lost collected items from saved progress while strictly preserving payout ownership.' }),
        el('div', { class: 'cw-row' },
          el('button', { type: 'button', class: 'cw-btn', text: 'Scan Quests', onclick: () => act('quest.repair.scan', {}) }),
          el('button', { type: 'button', class: 'cw-btn primary', text: 'Run Quest Repair', onclick: () => act('quest.repair.run', {}) }),
          el('button', { type: 'button', class: 'cw-btn', text: 'Quest Debugger', onclick: () => act('rules.questDebug', {}) }),
        ),
        repairFindings.length
          ? el('ul', { class: 'cw-list' }, ...repairFindings)
          : el('p', { class: 'cw-muted', text: 'No missing markers or broken quest items detected.' }),
      ),
    );
  }

  function renderLivingTab(v) {
    const lv = v.living;
    const follower = lv.follower;
    const activeRegion = ui.livingRegion || lv.activeRegion || 'all';
    const regionArg = activeRegion === 'all' ? undefined : activeRegion;
    const hourText = `${String(lv.hour ?? 12).padStart(2, '0')}:00`;
    const regionSummaryMap = new Map((lv.regions ?? []).map((r) => [r.id, r]));

    const selectRegion = (regionId) => {
      ui.livingRegion = regionId;
      ui.cache.livingRegion = regionId;
      act('living.status', regionId === 'all' ? {} : { region: regionId }, { quiet: true });
      rerender();
    };

    const regionPills = el('div', { class: 'cw-region-pills', role: 'group', 'aria-label': 'Filter Living World by region' },
      LIVING_REGION_PILLS.map((pill) => {
        const count = pill.id === 'all'
          ? (lv.totalResidents ?? (lv.residents?.length || 0))
          : (regionSummaryMap.get(pill.id)?.residentCount ?? 0);
        return el('button', {
          type: 'button',
          class: `cw-region-pill${activeRegion === pill.id ? ' active' : ''}`,
          'data-living-region': pill.id,
          'aria-pressed': String(activeRegion === pill.id),
          onclick: () => selectRegion(pill.id),
        },
          el('span', { text: pill.label }),
          el('span', { class: 'cw-pill-count', text: String(count) }),
        );
      }),
    );

    const visibleResidents = activeRegion === 'all'
      ? (lv.residents ?? DEFAULT_RESIDENTS)
      : (lv.filteredResidents ?? lv.residents ?? []);

    const visibleCaravans = activeRegion === 'all'
      ? (lv.caravans ?? [])
      : (lv.filteredCaravans ?? lv.caravans ?? []);

    const activeRegionSummary = activeRegion === 'all'
      ? `Showing all ${visibleResidents.length} scheduled residents across ${lv.activeTownCount ?? 7} Iliac Bay towns.`
      : (regionSummaryMap.get(activeRegion)?.summary || `Showing scheduled residents in ${activeRegion}.`);

    const residentCards = visibleResidents.map((r) => {
      const isCurrentFollower = Boolean(follower?.active && follower.residentId === r.id);
      const townBadge = r.region && r.town && r.region !== r.town
        ? `${r.region} · ${r.town}`
        : (r.town || r.region || 'Daggerfall');
      const cardCls = `cw-resident-card${r.recruitable ? ' is-recruitable' : ''}${isCurrentFollower ? ' is-follower' : ''}`;
      const affinity = r.relationship?.affinity ?? 0;
      const tier = r.relationship?.tier ?? 'Acquaintance';
      const recruitLabel = isCurrentFollower
        ? 'Active Follower'
        : `Recruit (${r.hireGold ?? 50}g${r.minAffinity ? `, ${r.minAffinity}+ aff` : ''})`;

      return el('article', { class: cardCls, 'data-resident-id': r.id, 'data-resident-region': r.region || 'Daggerfall' },
        el('div', { class: 'cw-item-head' },
          el('div', {},
            el('strong', { class: 'cw-resident-name', text: r.name }),
            el('div', { class: 'cw-resident-role', text: r.role }),
          ),
          el('span', { class: 'cw-badge', text: `${tier} (${affinity})` }),
        ),
        el('div', { class: 'cw-row' },
          el('span', { class: 'cw-tag', text: townBadge }),
          r.recruitable && el('span', { class: 'cw-tag companion', text: r.combatStyle ? `Companion · ${r.combatStyle}` : 'Companion' }),
        ),
        el('div', { class: 'cw-resident-loc', text: `${hourText} · ${r.label}${r.building ? ` (${r.building})` : ''}` }),
        r.bio && el('div', { class: 'cw-resident-bio', text: r.bio }),
        el('div', { class: 'cw-row' },
          el('button', { type: 'button', class: 'cw-btn-sm', text: 'Talk (+Affinity)', onclick: () => act('living.talk', regionArg ? { residentId: r.id, region: regionArg } : { residentId: r.id }) }),
          el('button', { type: 'button', class: 'cw-btn-sm', text: 'Gift 15g', onclick: () => act('living.gift', regionArg ? { residentId: r.id, gold: 15, region: regionArg } : { residentId: r.id, gold: 15 }) }),
          r.recruitable && el('button', {
            type: 'button',
            class: `cw-btn-sm${isCurrentFollower ? '' : ' primary'}`,
            disabled: isCurrentFollower,
            text: recruitLabel,
            onclick: () => act('follower.recruit', { residentId: r.id }),
          }),
        ),
      );
    });

    const formatGood = (g) => String(g || '').replace(/-/g, ' ');
    const caravanCards = visibleCaravans.map((c) => {
      const pct = Math.max(0, Math.min(100, Math.round((c.progress ?? 0) * 100)));
      const master = c.actors?.[0]?.name || 'Wain-Master';
      const guard = c.actors?.[1]?.name || 'Outrider';
      const stops = Array.isArray(c.stops) && c.stops.length
        ? c.stops
        : [
          { label: c.stopLabel, region: c.region },
          { label: c.nextLabel, region: c.nextRegion || c.region },
        ];
      return el('div', { class: 'cw-caravan-card', 'data-caravan-id': c.id },
        el('div', { class: 'cw-item-head' },
          el('strong', { text: c.name }),
          el('span', { class: 'cw-badge', text: c.region || 'Iliac Bay' }),
        ),
        el('div', { class: 'cw-caravan-crew', text: `Master: ${master} · Guard: ${guard}` }),
        el('div', { class: 'cw-meter cw-caravan' },
          el('div', { class: 'cw-meter-head' },
            el('span', { text: `${c.stopLabel} → ${c.nextLabel}` }),
            el('span', { text: `${pct}% leg` }),
          ),
          el('div', { class: 'cw-meter-track' }, el('div', { class: 'cw-meter-fill', style: `width:${pct}%` })),
        ),
        el('div', { class: 'cw-caravan-stops' },
          stops.map((st, idx) => [
            idx > 0 ? el('span', { text: '→' }) : null,
            el('span', {
              class: `cw-stop-chip${st.label === c.stopLabel ? ' current' : ''}`,
              text: st.label,
            }),
          ]),
        ),
        Array.isArray(c.goods) && c.goods.length
          ? el('div', { class: 'cw-cargo-row' },
            c.goods.map((g) => el('span', { class: 'cw-cargo-chip', text: formatGood(g) })),
          )
          : null,
      );
    });

    return el('div', { class: 'cw-lw-wrap', 'data-living-world': '' },
      el('section', { class: 'cw-lw-banner' },
        el('div', { class: 'cw-lw-banner-top' },
          el('h3', { text: 'Iliac Bay Living World' }),
          el('div', { class: 'cw-lw-stats' },
            el('span', { class: 'cw-stat-pill', text: `Time ${hourText}` }),
            el('span', { class: 'cw-stat-pill', text: `Current Region: ${lv.currentRegion || 'Daggerfall'}` }),
            el('span', { class: 'cw-stat-pill', text: `${lv.activeTownCount ?? 7} Active Towns` }),
            el('span', { class: 'cw-stat-pill', text: `${lv.totalResidents ?? visibleResidents.length} Residents` }),
            el('span', { class: 'cw-stat-pill', text: `${lv.totalCaravans ?? visibleCaravans.length} Trade Caravans` }),
          ),
        ),
        regionPills,
        el('p', { class: 'cw-muted', text: activeRegionSummary }),
      ),
      el('div', { class: 'cw-lw-columns' },
        el('section', { class: 'cw-card' },
          el('div', { class: 'cw-item-head' },
            el('h3', { text: activeRegion === 'all' ? 'Iliac Bay Scheduled Residents' : `${activeRegion} Residents & Schedules` }),
            el('span', { class: 'cw-badge', text: `${visibleResidents.length} shown` }),
          ),
          residentCards.length
            ? el('div', { class: 'cw-resident-grid' }, ...residentCards)
            : el('p', { class: 'cw-muted', text: 'No scheduled residents match this region filter.' }),
        ),
        el('div', { class: 'cw-stack' },
          el('section', { class: 'cw-card' },
            el('h3', { text: 'Persistent Follower Controls' }),
            follower
              ? el('div', { class: 'cw-meta-box' },
                el('strong', { text: `${follower.name} (${follower.active ? 'Active' : 'Dismissed'})` }),
                el('div', { text: `${follower.role}${follower.town ? ` · Hails from ${follower.town}` : ''}` }),
                el('div', { text: `Stance: ${follower.stance} · Location: ${follower.location}` }),
                el('div', { class: 'cw-row' },
                  el('button', { type: 'button', class: 'cw-btn primary', text: 'Recall Across Doors', onclick: () => act('follower.recall', {}) }),
                  el('button', { type: 'button', class: 'cw-btn', text: 'Follow', onclick: () => act('follower.stance', { stance: 'follow' }) }),
                  el('button', { type: 'button', class: 'cw-btn', text: 'Hold', onclick: () => act('follower.stance', { stance: 'hold' }) }),
                  el('button', { type: 'button', class: 'cw-btn', text: 'Guard', onclick: () => act('follower.stance', { stance: 'guard' }) }),
                  el('button', { type: 'button', class: 'cw-btn', text: 'Dismiss', onclick: () => act('follower.dismiss', {}) }),
                ),
              )
              : el('p', { class: 'cw-muted', text: 'No persistent follower recruited yet. Build affinity and recruit companions across Daggerfall, Wayrest, Sentinel, or Orsinium.' }),
          ),
          el('section', { class: 'cw-card' },
            el('div', { class: 'cw-item-head' },
              el('h3', { text: 'Regional Trade Caravans' }),
              el('span', { class: 'cw-badge', text: `${visibleCaravans.length} active` }),
            ),
            caravanCards.length
              ? el('div', { class: 'cw-stack' }, ...caravanCards)
              : el('p', { class: 'cw-muted', text: 'No caravans currently pass through this filter.' }),
            el('button', {
              type: 'button',
              class: 'cw-btn',
              text: 'Check Caravan Manifest',
              onclick: () => act('living.caravan', regionArg ? { region: regionArg } : {}),
            }),
          ),
        ),
      ),
    );
  }

  function renderSurvivalTab(v) {
    const s = v.survival;
    return el('section', { class: 'cw-card' },
      el('div', { class: 'cw-item-head' },
        el('h3', { text: 'Optional Survival Ruleset' }),
        el('button', {
          type: 'button',
          class: `cw-btn ${s.enabled ? 'primary' : ''}`,
          text: s.enabled ? 'Survival: ON (Disable)' : 'Survival: OFF (Enable)',
          onclick: () => act('survival.toggle', { enabled: !s.enabled }),
        }),
      ),
      el('p', { class: 'cw-muted', text: 'Tracks Food, Water, Warmth/Exposure, and Wilderness Camping while respecting classic town camping laws.' }),
      meterBar('Food (Satiety)', s.food, 'cw-food'),
      meterBar('Water (Hydration)', s.water, 'cw-water'),
      meterBar('Warmth (vs Exposure)', s.warmth, 'cw-warmth'),
      el('div', { class: 'cw-meta-box' },
        el('div', { text: `Rations: ${s.rations ?? 0} · Waterskin: ${s.waterskin ?? 0} · Camp: ${s.camp?.active ? `Pitched at ${s.camp.location}` : 'Packed'}` }),
        el('div', { text: `Status: ${s.penalties?.warnings?.length ? s.penalties.warnings.join(', ') : 'Healthy & provisioned'}` }),
      ),
      el('div', { class: 'cw-row' },
        el('button', { type: 'button', class: 'cw-btn', text: 'Eat Ration', onclick: () => act('survival.eat', {}) }),
        el('button', { type: 'button', class: 'cw-btn', text: 'Drink Water', onclick: () => act('survival.drink', {}) }),
        el('button', { type: 'button', class: 'cw-btn primary', text: 'Pitch Camp', onclick: () => act('survival.camp', { action: 'pitch' }) }),
        el('button', { type: 'button', class: 'cw-btn', text: 'Rest at Camp', onclick: () => act('survival.camp', { action: 'rest', hours: 2 }) }),
        el('button', { type: 'button', class: 'cw-btn', text: 'Pack Camp', onclick: () => act('survival.camp', { action: 'pack' }) }),
      ),
    );
  }

  function renderEndgameTab(v) {
    const eg = v.endgame.endgame ?? {};
    const w = v.wardrobe.wardrobe ?? { unlocked: [], equipped: {} };
    const catalog = v.wardrobe.catalog ?? DEFAULT_COSMETICS;
    const ruleEntries = Object.entries(v.rules ?? {});
    return el('div', { class: 'cw-grid' },
      el('section', { class: 'cw-card' },
        el('h3', { text: 'Renown, Firmament & Build Comparison' }),
        el('div', { class: 'cw-meta-box' },
          el('div', { text: `Renown: ${eg.renown ?? 0} (${eg.tier?.title ?? 'Wayfarer'})` }),
          el('div', { text: `Firmament: ${eg.firmamentId ?? 'warrior'} · Specialization: ${eg.specId ?? 'vanguard'}` }),
        ),
        el('div', { class: 'cw-row' },
          ['warrior', 'mage', 'thief', 'steed'].map((signId) =>
            el('button', { type: 'button', class: `cw-chip${eg.firmamentId === signId ? ' active' : ''}`, text: signId, onclick: () => act('endgame.selectFirmament', { signId }) }),
          ),
        ),
        el('button', {
          type: 'button',
          class: 'cw-btn primary',
          text: 'Compare Vanguard vs Battlemage Build',
          onclick: () => act('endgame.compareBuilds', {
            buildA: { renownPoints: eg.renown ?? 100, firmamentId: 'warrior', specId: 'vanguard', setId: 'set-sentinel-guard', setPieces: 4 },
            buildB: { renownPoints: eg.renown ?? 100, firmamentId: 'mage', specId: 'battlemage', setId: 'set-direnni-weave', setPieces: 4 },
          }),
        }),
        ui.cache.buildComparison && el('div', { class: 'cw-meta-box' },
          el('div', { text: `Delta (B − A): Atk ${ui.cache.buildComparison.delta.attack}, Spell ${ui.cache.buildComparison.delta.spellpower}, Mit ${ui.cache.buildComparison.delta.mitigation}, Score ${ui.cache.buildComparison.delta.totalScore}` }),
        ),
        el('h4', { text: 'Family Succession' }),
        el('div', { class: 'cw-meta-box', text: `${v.succession.lineageName} (Gen ${v.succession.generation}) · Heir: ${v.succession.heirName || 'Unassigned'}` }),
      ),
      el('section', { class: 'cw-card' },
        el('h3', { text: 'Wardrobe & Cosmetics' }),
        ...catalog.map((c) => {
          const unlocked = (w.unlocked ?? []).includes(c.id);
          const equipped = w.equipped?.[c.slot] === c.id;
          return el('div', { class: 'cw-row cw-between' },
            el('span', { text: `${c.name} [${c.slot}]` }),
            unlocked
              ? el('button', { type: 'button', class: `cw-btn-sm${equipped ? ' primary' : ''}`, text: equipped ? 'Equipped' : 'Equip', onclick: () => act('wardrobe.equip', { slot: c.slot, cosmeticId: c.id }) })
              : el('button', { type: 'button', class: 'cw-btn-sm', text: 'Unlock', onclick: () => act('wardrobe.unlock', { cosmeticId: c.id }) }),
          );
        }),
        el('h4', { text: 'Optional DFU Rules' }),
        ruleEntries.length
          ? el('div', { class: 'cw-stack' }, ...ruleEntries.slice(0, 6).map(([k, spec]) =>
            el('div', { class: 'cw-row cw-between' },
              el('span', { text: `${spec.label} (${spec.scope})` }),
              el('button', { type: 'button', class: 'cw-btn-sm', text: spec.value ? 'ON' : 'OFF', onclick: () => act('rules.set', { rule: k, value: !spec.value }) }),
            ),
          ))
          : el('p', { class: 'cw-muted', text: 'Enemy Infighting, Enhanced AI, Advanced Climbing, Instant/Magic Repairs ready.' }),
      ),
    );
  }

  function renderPanel(root) {
    container = root;
    root.replaceChildren();
    const v = coopWorldView(api.state, ui.cache);
    const pageTab = Object.keys(PAGE_BY_TAB).find((key) => PAGE_BY_TAB[key] === api.panel) ?? ui.tab;
    const tabsBar = api.panel === PANEL_ID ? el('nav', { class: 'cw-tabs', role: 'tablist', 'aria-label': 'World sections' },
      TABS.filter((tab) => !PAGE_BY_TAB[tab.id]).map((t) =>
        el('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': String(ui.tab === t.id),
          class: `cw-tab${ui.tab === t.id ? ' active' : ''}`,
          'data-cw-tab': t.id,
          text: t.label,
          onclick: () => { ui.tab = t.id; syncPage(t.id); rerender(); },
        }),
      ),
    ) : null;

    let body;
    if (pageTab === 'dungeons') body = renderDungeonsTab(v);
    else if (pageTab === 'delves') body = renderDelvesTab(v);
    else if (pageTab === 'quests') body = renderQuestsTab(v);
    else if (pageTab === 'living') body = renderLivingTab(v);
    else if (pageTab === 'survival') body = renderSurvivalTab(v);
    else body = renderEndgameTab(v);

    const wrap = el('div', { class: 'cw-panel', 'data-coop-world': '' },
      tabsBar,
      ui.status ? el('div', { class: 'cw-status', role: 'status', text: ui.status }) : null,
      body,
    );
    root.append(wrap);
  }

  function openTab(tab) {
    if (!TABS.some((item) => item.id === tab)) return;
    const page = PAGE_BY_TAB[tab];
    if (page) {
      api.openPanel(page);
    } else if (api.panel === PANEL_ID) {
      ui.tab = tab;
      syncPage(tab);
      rerender();
    } else {
      ui.tab = tab;
      api.openPanel(PANEL_ID);
    }
  }

  api.registerPanel(PANEL_ID, 'Co-op & World', renderPanel, { watch: 'character' });
  for (const tab of TABS) {
    const page = PAGE_BY_TAB[tab.id];
    if (page) api.registerPanel(page, tab.label, renderPanel, { watch: 'character' });
  }
  renderHud();

  return {
    openTab,
    setCache(patch) {
      Object.assign(ui.cache, patch);
      rerender();
    },
    renderHud,
  };
}
