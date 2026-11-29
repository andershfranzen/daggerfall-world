// Creation wizard view. Renders a CharacterDraft into the panel container; all decisions go through the
// draft model, and only roll/create requests reach the server.

import * as R from './rules.js';
import { STEPS, STEP_TITLES } from './draft.js';
import { h, keptDetails, button, spinner } from './dom.js';
import { renderPortrait } from './art.js';
import { biogItemKey, SOCIAL_GROUPS } from './classic.js';
import { cleanPlayerName, nameProblem, PLAYER_NAME_HINT, PLAYER_NAME_LIMIT } from '../../lib/identity.js';

const REFLEX_TEXT = {
  'Very High': 'Fastest enemy attacks · fastest skill gains',
  High: 'Faster enemy attacks · faster skill gains',
  Average: 'Standard enemy attacks · standard skill gains',
  Low: 'Slower enemy attacks · slower skill gains',
  'Very Low': 'Slowest enemy attacks · slowest skill gains',
};

const CLASS_ROLES = {
  Mage: 'Six schools of magic',
  Spellsword: 'Melee and spellcasting',
  Battlemage: 'Attack magic and armor',
  Sorcerer: 'Spell absorption',
  Healer: 'Healing and support',
  Nightblade: 'Stealth and spells',
  Bard: 'Social skills and magic',
  Burglar: 'Lockpicking and stealth',
  Rogue: 'Streetwise swordplay',
  Acrobat: 'Mobility and evasion',
  Thief: 'Pickpocketing and stealth',
  Assassin: 'Ambushes and precision',
  Monk: 'Unarmed combat',
  Archer: 'Ranged combat',
  Ranger: 'Bows and blades',
  Barbarian: 'Heavy weapons and recovery',
  Warrior: 'Weapon versatility',
  Knight: 'Armored melee',
};

function advance(d, ctl) {
  if (!d.next()) return;
  if (d.step === 'attributes' && !d.roll && !d.pending) ctl.roll();
  ctl.update();
}

/**
 * @param {HTMLElement} root
 * @param {import('./draft.js').CharacterDraft} d
 * @param {{ update(): void, roll(): void, create(): void, cancel(): void, error: string|null, cfgNotes: Map<string,string> }} ctl
 */
export function renderWizard(root, d, ctl, { entering = false } = {}) {
  const steps = h('ol', { class: 'cc-steps', 'aria-label': 'Character creation steps' },
    STEPS.map((s, i) => h('li', {
      class: s === d.step ? 'is-current' : i < d.stepIndex ? 'is-done' : '',
      'aria-current': s === d.step ? 'step' : null,
    }, h('button', {
      type: 'button', class: 'cc-step-btn', disabled: i >= d.stepIndex,
      'aria-label': `Step ${i + 1}. ${shortStep(s)}`,
      'data-focus-key': `creation-step-${s}`,
      onClick: () => { if (d.goTo(s)) ctl.update(); },
    }, h('span', { 'aria-hidden': 'true' }, shortStep(s))))),
  );

  const body = h('div', { class: 'cc-step-body', 'data-step': d.step }, h('div', {
    class: 'cc-step-content',
    'data-entering': entering || null,
  }, STEP_VIEWS[d.step](d, ctl)));
  const problem = d.stepProblem();
  const showsProblem = d.step === 'summary' || d.step === 'attributes' || d.step === 'skills' || (d.step === 'class' && d.classMode !== 'list');
  const message = ctl.error ?? (showsProblem ? problem : null)
    ?? (d.step === 'summary' ? 'Starting the adventure finalizes these choices for this character.' : null);
  const nav = h('div', { class: 'cc-nav' },
    typeof ctl.leave === 'function' ? button('Back to lobby', () => ctl.leave(), { class: 'btn cc-leave' }) : null,
    h('p', { class: `cc-problem${ctl.error ? ' is-error' : ''}`, role: 'status' }, message ?? ''),
    h('div', { class: 'cc-nav-actions' },
      d.stepIndex > 0 ? button('Back', () => { d.back(); ctl.update(); }, { class: 'btn cc-back' }) : null,
      d.step === 'summary'
        ? button('Begin your adventure', () => ctl.create(), { class: 'btn btn-primary cc-next cc-begin', disabled: !!problem || ctl.busy })
        : button(d.editingReview ? 'Review changes' : 'Next', () => advance(d, ctl),
          { class: 'btn btn-primary cc-next', disabled: !!problem, title: problem ?? '' })),
  );

  root.replaceChildren(
    h('div', { class: 'cc-wizard' },
      h('header', { class: 'cc-wizard-head' },
        steps,
        h('div', { class: 'cc-wizard-heading' },
          h('h2', { tabindex: '-1' }, STEP_TITLES[d.step]),
          h('span', { class: 'cc-step-position' }, `Step ${d.stepIndex + 1} of ${STEPS.length}`))),
      body,
      h('footer', {
        class: 'cc-wizard-foot',
        'data-feedback': showsProblem || d.step === 'class' || Boolean(ctl.error),
      }, nav),
    ),
  );
  return body;
}

function shortStep(s) {
  return { race: 'Race', appearance: 'Appearance', class: 'Class', biography: 'Biography', name: 'Name', attributes: 'Attributes', skills: 'Skills', reflexes: 'Combat pace', summary: 'Summary' }[s];
}

// ------------------------------------------------------------------ steps

const STEP_VIEWS = {
  race: racePicker,

  appearance(d, ctl) {
    const gender = d.gender ?? R.GENDERS[0];
    return h('div', { class: 'cc-appearance' },
      h('div', { class: 'cc-appearance-controls' },
        h('div', { class: 'cc-genders', role: 'radiogroup', 'aria-label': 'Gender' },
          R.GENDERS.map((g) => h('button', {
            type: 'button', role: 'radio', 'aria-checked': String(d.gender === g),
            class: `cc-choice${d.gender === g ? ' is-selected' : ''}`,
            onClick: () => { d.gender = g; ctl.update(); },
          }, g))),
        h('div', { class: 'cc-faces', role: 'radiogroup', 'aria-label': 'Face' },
          Array.from({ length: R.FACE_COUNT }, (_, i) => h('button', {
            type: 'button', role: 'radio', 'aria-checked': String(!!d.gender && d.faceIndex === i),
            'aria-label': `${gender} face ${i + 1}`,
            class: `cc-face${d.gender && d.faceIndex === i ? ' is-selected' : ''}`,
            onClick: () => { d.gender = gender; d.faceIndex = i; ctl.update(); },
          }, renderPortrait({ race: d.race, gender, faceIndex: i, size: 40 }))))),
      h('aside', { class: 'cc-appearance-preview', 'aria-label': 'Portrait preview' },
        renderPortrait({ race: d.race, gender, faceIndex: d.faceIndex, size: 112 }),
        h('p', { class: 'cc-note' }, 'Appearance does not affect your stats.')));
  },

  class(d, ctl) {
    const tabs = h('div', { class: 'cc-tabs', role: 'tablist' },
      [['list', 'Choose from a list'], ['questions', 'Answer questions'], ['custom', 'Design a custom class']].map(([m, label]) =>
        h('button', { type: 'button', role: 'tab', 'aria-selected': String(d.classMode === m), class: `cc-tab${d.classMode === m ? ' is-selected' : ''}`, onClick: () => { d.setMode(m); ctl.update(); } }, label)),
    );
    let content;
    if (d.classMode === 'list') content = classList(d, ctl);
    else if (d.classMode === 'questions') content = questions(d, ctl);
    else content = customBuilder(d, ctl);
    return h('div', null,
      d.editingReview ? h('p', { class: 'cc-note cc-class-review-note' }, 'Changing class resets point allocations and may require a new biography.') : null,
      tabs, content);
  },

  biography(d, ctl) {
    return biographyView(d, ctl);
  },

  name(d, ctl) {
    const preview = h('strong', null, cleanPlayerName(d.name) || 'Your traveller');
    const input = h('input', {
      type: 'text', id: 'cc-name', class: 'cc-input', 'data-autofocus': true, maxLength: PLAYER_NAME_LIMIT,
      'aria-describedby': 'cc-name-help cc-name-error',
      autocomplete: 'off', spellcheck: false, value: d.name,
      onInput: (e) => {
        d.name = e.target.value;
        const msg = nameProblem(d.name);
        preview.textContent = cleanPlayerName(d.name) || 'Your traveller';
        e.target.setAttribute('aria-invalid', String(!!msg));
        e.target.closest('.cc-wizard')?.querySelector('.cc-nav .btn-primary')?.toggleAttribute('disabled', !!msg);
        const note = e.target.parentElement.querySelector('.cc-field-note');
        if (note) note.textContent = msg === PLAYER_NAME_HINT ? 'Use the naming rules above.' : msg ?? '';
      },
      onKeydown: (e) => {
        if (e.key !== 'Escape') e.stopPropagation(); // keep gameplay shortcuts out of the text field; Esc still closes
        if (e.key === 'Enter') advance(d, ctl);
      },
    });
    return h('div', { class: 'cc-field cc-name-field' },
      h('div', { class: 'cc-name-preview' },
        renderPortrait({ race: d.race, gender: d.gender, faceIndex: d.faceIndex, size: 40 }), preview),
      h('label', { for: 'cc-name' }, 'Character name'),
      input,
      h('p', { class: 'cc-note', id: 'cc-name-help' }, PLAYER_NAME_HINT),
      h('p', { class: 'cc-field-note', id: 'cc-name-error', 'aria-live': 'polite' }),
    );
  },


  attributes(d, ctl) {
    if (!d.roll) {
      return h('div', { class: 'cc-wait' },
        h('p', null, d.pending ? 'Rolling…' : 'Your attributes have not been rolled yet.'),
        d.pending ? null : button('Roll', () => ctl.roll(), { class: 'btn btn-primary' }));
    }
    const left = d.attributePoolLeft();
    const pv = d.preview();
    const base = R.derivedMaxima(d.roll.attributeBase, d.career());
    const total = R.ATTRIBUTES.reduce((n, a) => n + d.roll.attributeBase[a], 0);
    return h('div', { class: 'cc-two-col cc-attribute-grid' },
      h('div', { class: 'cc-spins' },
        R.ATTRIBUTES.map((a) => h('div', { class: 'cc-allocation-entry' },
          spinner({
            label: a, value: d.attributes[a],
            highlight: d.attributes[a] > d.roll.attributeBase[a],
            canUp: left > 0 && d.attributes[a] < R.MAX_STAT, canDown: d.attributes[a] > d.roll.attributeBase[a],
            onUp: () => { d.attributeUp(a); ctl.update(); }, onDown: () => { d.attributeDown(a); ctl.update(); },
          }), h('p', { class: 'cc-note' }, attributeHelp(a))))),
      h('aside', { class: 'cc-side' },
        h('div', { class: 'cc-pool', 'aria-live': 'polite' }, h('span', null, 'Bonus points'), h('strong', null, String(left))),
        h('p', { class: 'cc-note' }, `Rolled total ${total} plus ${d.roll.bonusPool} bonus points. Roll ${d.roll.rolls}.`),
        pv ? h('dl', { class: 'cc-derived' },
          h('dt', null, 'Health'), h('dd', null, String(pv.maxHealth)),
          h('dt', null, 'Fatigue'), h('dd', null, statDelta(pv.maxFatigue, base.maxFatigue)),
          h('dt', null, 'Magicka'), h('dd', null, statDelta(pv.maxMagicka, base.maxMagicka)),
          h('dt', null, 'Health per level modifier'), h('dd', null,
            statDelta(R.hitPointsModifier(d.attributes.Endurance), R.hitPointsModifier(d.roll.attributeBase.Endurance)))) : null,
        allocationActions(d, ctl, 'attributes', left),
        rerollControls(d, ctl),
      ),
    );
  },

  skills(d, ctl) {
    if (!d.roll) return h('p', null, 'Rolling…');
    const career = d.career(); // the server's lists: what create will be validated against
    const group = (g, field, title) => {
      const left = d.skillPoolLeft(g);
      return h('section', { class: 'cc-skill-group', 'aria-label': `${title} skills` },
        h('h3', null, title, h('span', { class: 'cc-pool-inline' }, `${left} points left`)),
        allocationActions(d, ctl, g, left),
        career[field].map((s) => {
          const base = d.roll.skillBase[s];
          const bonus = d.bioSkillBonus(s);
          return h('div', { class: 'cc-allocation-entry' },
            spinner({
              label: s, value: `${finalSkill(d, s)}%`,
              highlight: d.skills[s] > base,
              canUp: left > 0 && d.skills[s] < R.MAX_SKILL, canDown: d.skills[s] > base,
              onUp: () => { d.skillUp(s); ctl.update(); }, onDown: () => { d.skillDown(s); ctl.update(); },
            }),
            h('p', { class: 'cc-note' },
              `${R.SKILL_ATTRIBUTE[s]} · Base ${base}% · Allocated ${fmt(d.skills[s] - base)}`,
              bonus ? ` · Biography ${fmt(bonus)}` : ''));
        }));
    };
    return h('div', null,
      h('div', { class: 'cc-skill-groups' },
        group('primary', 'primarySkills', 'Primary'),
        group('major', 'majorSkills', 'Major'),
        group('minor', 'minorSkills', 'Minor')),
      h('p', { class: 'cc-note' }, 'Each group has its own pool. The percentages include biography bonuses.'),
      bioSkillNote(d, career),
    );
  },

  reflexes(d, ctl) {
    return h('div', { class: 'cc-reflexes', role: 'radiogroup', 'aria-label': 'Combat pace' },
      R.REFLEXES.map((r) => h('button', {
        type: 'button', role: 'radio', 'aria-checked': String(d.reflexes === r),
        class: `cc-choice cc-choice-wide${d.reflexes === r ? ' is-selected' : ''}`,
        onClick: () => { d.reflexes = r; ctl.update(); },
      }, h('strong', null, r === 'Average' ? 'Average (default)' : r), h('small', null, REFLEX_TEXT[r]))));
  },

  summary(d, ctl) {
    const career = d.career();
    const pv = d.preview();
    const edit = (step, label = shortStep(step)) => button(label, () => {
      if (d.editFromReview(step)) ctl.update();
    }, { class: 'btn btn-small', 'aria-label': `Edit ${shortStep(step).toLowerCase()}` });
    const attrs = R.ATTRIBUTES.map((a) => [a, String(d.attributes?.[a] ?? '—')]);
    const skills = R.groupsOf(career).flatMap(([, list]) => list.map((name) => [name, `${finalSkill(d, name)}%`]));
    return h('div', { class: 'cc-review' },
      h('div', { class: 'cc-summary-id' },
        renderPortrait({ race: d.race, gender: d.gender, faceIndex: d.faceIndex, size: 72 }),
        h('div', null,
          h('h3', null, cleanPlayerName(d.name) ?? ''),
          h('p', null, `${d.gender} ${d.race} · ${career.name}`),
          h('p', { class: 'cc-note' }, `${d.reflexes} combat pace`),
          pv ? h('p', { class: 'cc-note' }, `Health ${pv.maxHealth} · Fatigue ${pv.maxFatigue} · Magicka ${pv.maxMagicka}`) : null),
        h('div', { class: 'cc-review-edits' },
          h('span', { class: 'cc-note' }, 'Edit'), ['name', 'race', 'appearance', 'class', 'reflexes'].map((key) => edit(key)))),
      h('section', { class: 'cc-summary-group cc-review-rewards' },
        h('h3', null, 'Biography rewards'), biographyRewards(d, { compact: true }),
        h('div', { class: 'cc-review-edits' }, edit('biography', 'Edit biography'))),
      keptDetails('wizard-review-stats', false, { class: 'cc-details cc-wide' }, 'Attributes and skills',
        h('div', { class: 'cc-two-col cc-review-tables' },
          reviewTable('Attributes', attrs), reviewTable('Skills', skills))),
      h('div', { class: 'cc-review-edits cc-wide' }, [edit('attributes', 'Edit attributes'), edit('skills', 'Edit skills')]),
    );
  },
};

function raceTraits(race) {
  return [
    ...race.resist.map((trait) => `Resists ${trait.toLowerCase()}`),
    ...(race.immune ?? []).map((trait) => `Immune to ${trait.toLowerCase()}`),
  ];
}

function racePicker(d, ctl) {
  const selected = R.RACES.find((race) => race.name === d.race);
  const initial = selected ?? R.RACES[0];
  const gender = d.gender ?? 'Male';
  const portrait = h('div', { class: 'cc-race-preview-portrait', 'aria-hidden': 'true' });
  const stateLabel = h('span', { class: 'cc-race-state' });
  const profiles = new Map(R.RACES.map((race) => {
    const traits = raceTraits(race);
    return [race.name, h('div', { class: 'cc-race-profile' },
      h('h3', null, race.name),
      h('p', null, race.blurb),
      traits.length ? h('ul', { class: 'cc-race-traits' }, traits.map((trait) => h('li', null, trait))) : null)];
  }));
  const preview = h('aside', { class: 'cc-race-preview', 'aria-label': 'Race details' },
    stateLabel, portrait, h('div', { class: 'cc-race-preview-info' }, [...profiles.values()]));
  function showRace(race) {
    if (preview.dataset.race === race.name) return;
    profiles.get(preview.dataset.race)?.removeAttribute('data-visible');
    preview.dataset.race = race.name;
    stateLabel.textContent = selected === race ? 'Selected race' : 'Preview';
    profiles.get(race.name).setAttribute('data-visible', '');
    portrait.replaceChildren(renderPortrait({ race: race.name, gender, size: 112 }));
  }
  showRace(initial);

  return h('div', { class: 'cc-race-picker' },
    h('div', {
      class: 'cc-races', role: 'radiogroup', 'aria-label': 'Race',
      onPointerleave: () => showRace(selected ?? R.RACES.find((race) => race.name === document.activeElement?.dataset.race) ?? initial),
    }, R.RACES.map((race) => h('button', {
      type: 'button', class: 'cc-race-tile', role: 'radio', 'aria-checked': String(selected === race),
      'aria-label': race.name,
      'aria-description': [race.blurb, ...raceTraits(race)].join(' '),
      'data-race': race.name,
      'data-focus-key': `race-${race.id}`,
      onFocus: () => showRace(race),
      onPointerenter: (event) => { if (event.pointerType === 'mouse') showRace(race); },
      onClick: () => { d.race = race.name; ctl.update(); },
    },
    h('span', { class: 'cc-race-tile-portrait', 'aria-hidden': 'true' }, renderPortrait({ race: race.name, gender, size: 40 })),
    h('span', { class: 'cc-race-tile-copy' }, h('strong', null, race.name),
      raceTraits(race).length ? h('small', null, raceTraits(race).join(' · ')) : null)))),
    preview,
  );
}

function attributeHelp(a) {
  return {
    Strength: 'Fatigue, damage and carrying capacity.',
    Intelligence: 'Magicka scaled by your class.',
    Willpower: 'Resistance to magic.',
    Agility: 'Chance to hit.',
    Endurance: 'Health gained per level and fatigue.',
    Personality: 'How others react to you.',
    Speed: 'Movement and dodging.',
    Luck: 'A little of everything.',
  }[a];
}

function statDelta(value, base) {
  const delta = value - base;
  return [String(value), delta ? h('small', { class: 'cc-stat-delta' }, ` ${fmt(delta)}`) : null];
}

function allocationActions(d, ctl, group, left) {
  const canUndo = d.allocationUndo.has(group);
  return h('div', { class: 'cc-allocation-actions' },
    button(canUndo ? 'Undo auto-allocation' : 'Auto-allocate', () => {
      if (canUndo) d.undoAllocation(group);
      else d.autoDistribute(group);
      ctl.update();
    }, { class: 'btn btn-small', disabled: !canUndo && left <= 0 }));
}

function rerollControls(d, ctl) {
  return h('div', { class: 'cc-reroll', 'data-confirm': d.confirmReroll },
    h('p', { class: 'cc-note' }, 'Rerolling replaces both rolls and clears your allocations.'),
    h('div', { class: 'cc-allocation-actions' },
      button(d.confirmReroll ? 'Confirm reroll' : 'Reroll', () => {
        if (d.confirmReroll) {
          d.confirmReroll = false;
          ctl.roll();
        } else {
          d.confirmReroll = true;
          ctl.update();
        }
      }, { class: 'btn btn-small', disabled: d.pending || ctl.busy }),
      button('Cancel', () => { d.confirmReroll = false; ctl.update(); }, { class: 'btn btn-small cc-cancel-reroll' })));
}

function reviewTable(label, rows) {
  return h('section', null, h('h3', null, label),
    h('table', { class: 'cc-table', 'aria-label': label },
      h('tbody', null, rows.map(([name, value]) =>
        h('tr', null, h('th', { scope: 'row' }, name), h('td', null, value))))));
}

function classList(d, ctl) {
  const groups = ['Magic', 'Mixed', 'Stealth', 'Combat'];
  const selected = d.className ? d.career() : null;
  const choose = (name) => { d.chooseClass(name); ctl.update(); };
  return h('div', { class: 'cc-two-col cc-class-picker' },
    h('label', { class: 'cc-class-select' }, 'Class',
      h('select', { class: 'cc-input', onChange: (e) => choose(e.target.value) },
        h('option', { value: '', disabled: true, selected: !selected }, 'Choose a class'),
        groups.map((g) => h('optgroup', { label: g }, R.CLASSES.filter((c) => c.group === g)
          .map((c) => h('option', { value: c.name, selected: c.name === selected?.name }, `${c.name} · ${CLASS_ROLES[c.name]}`)))))),
    h('div', { class: 'cc-class-list', role: 'listbox', 'aria-label': 'Classes' },
      groups.map((g) => h('div', { class: 'cc-class-group' },
        h('h3', null, g),
        R.CLASSES.filter((c) => c.group === g).map((c) => h('button', {
          type: 'button', role: 'option', 'aria-selected': String(d.className === c.name),
          'aria-label': c.name, title: c.blurb,
          class: `cc-class${d.className === c.name ? ' is-selected' : ''}`,
          onClick: () => choose(c.name),
        }, h('strong', null, c.name), h('small', null, CLASS_ROLES[c.name]))))),
    ),
    selected ? classCard(selected, ctl.cfgNotes?.get(selected.name), d.classDescription(selected.name)) : h('p', { class: 'cc-note' }, 'Select a class to see its skills.'),
  );
}

export function classCard(c, note, classicText = null) {
  const restrictions = c.disadvantages.map(R.describeAbility);
  const manual = classicText ? reflow(classicText).replace(/\s*Do you wish your character to be[^?]*\?\s*$/i, '').trim() : '';
  return h('aside', { class: 'cc-class-card' },
    h('h3', null, c.name),
    h('p', null, c.blurb),
    restrictions.length ? h('p', { class: 'cc-note' }, restrictions.slice(0, 2).join(' · ')) : null,
    h('dl', { class: 'cc-derived' },
      h('dt', null, 'Health per level'), h('dd', null, String(c.hitPointsPerLevel)),
      h('dt', null, 'Magicka'), h('dd', null, `${c.spellPointMultiplier}× INT`),
      h('dt', null, 'Skill practice required'), h('dd', null, `${c.advancementMultiplier}× standard`)),
    keptDetails('wizard-class-details', false, { class: 'cc-details' }, 'Skills and traits',
      skillLine('Primary', c.primarySkills), skillLine('Major', c.majorSkills), skillLine('Minor', c.minorSkills),
      [...c.advantages, ...c.disadvantages].length
        ? h('p', { class: 'cc-note' }, [...c.advantages, ...c.disadvantages].map(R.describeAbility).join(' · ')) : null,
      manual ? h('p', { class: 'cc-note cc-classic-text' }, manual) : null,
      note ? h('p', { class: 'cc-note cc-cfg-note' }, note) : null),
  );
}

function skillLine(label, list) {
  return h('p', { class: 'cc-skill-line' }, h('strong', null, `${label}: `), list.join(', '));
}

/** Joins the classic file's hard-wrapped lines into paragraphs (wording untouched). */
function reflow(text) {
  return String(text).split(/\n\s*\n/).map((p) => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean).join('\n\n');
}

function questions(d, ctl) {
  if (!d.quizAvailable()) {
    return h('div', { class: 'cc-wait' },
      h('p', null, 'The classic questionnaire is read from your own game files (TEXT.RSC and CLASSES.DAT in ARENA2).'),
      h('p', { class: 'cc-note' }, 'Select your Daggerfall folder when you enter the world to use it, or choose a class from the list.'));
  }
  if (!d.quiz) d.startQuiz();
  const q = d.quiz;
  if (q.classIndex != null) {
    const w = q.weights;
    return h('div', { class: 'cc-two-col' },
      h('div', null,
        h('p', null, 'Your answers suggest the path of the'),
        h('p', { class: 'cc-verdict' }, d.className),
        h('p', { class: 'cc-note' }, `Warrior ${w[0]} · Rogue ${w[1]} · Mage ${w[2]}`),
        button('Answer again', () => { d.startQuiz(); ctl.update(); })),
      classCard(d.career(), ctl.cfgNotes?.get(d.className), d.classDescription()));
  }
  const cq = d.quizQuestion();
  const n = q.answers.length;
  return h('div', { class: 'cc-question' },
    h('p', { class: 'cc-note' }, `Question ${n + 1} of ${q.indices.length}`),
    h('p', { class: 'cc-q cc-classic-text' }, cq.prompt),
    h('div', { class: 'cc-answers', role: 'group', 'aria-label': 'Answers' }, cq.answers.map((a, k) =>
      h('button', { type: 'button', class: 'cc-choice cc-choice-wide', 'data-focus-key': `quiz-${k}`, onClick: () => { d.answerQuiz(k); ctl.update(); } },
        h('strong', null, `${a.letter}) `), a.text))),
  );
}

// ------------------------------------------------------------------ biography (BIOGnnT0.TXT)

function biographyView(d, ctl) {
  d.syncBio();
  if (!d.biog()) {
    return h('div', { class: 'cc-wait' },
      h('p', null, 'The classic biography is read from your own game files (BIOG files and TEXT.RSC in ARENA2).'),
      h('p', { class: 'cc-note' }, d.serverBiography
        ? 'Fate will choose your biography at random when you begin, since your local files are not loaded here.'
        : 'This world has no biography files loaded, so your character will begin with a standard background (fate default). Continue to name your character.'));
  }
  if (!d.serverBiography) {
    return h('div', { class: 'cc-wait' },
      h('p', null, 'This world has no biography data configured, so biography answers would have no effect.'),
      h('p', { class: 'cc-note' }, 'Continue to name your character.'));
  }
  const b = d.biog();
  if (!d.bioMode) {
    return h('div', { class: 'cc-bio-choose' },
      h('p', null, 'Your background can change starting skills, gold, gear and reputation.'),
      h('div', { class: 'cc-choice-row' },
        h('button', { type: 'button', class: 'cc-choice is-primary', 'data-focus-key': 'bio-random', onClick: () => { d.chooseBioMode('random'); ctl.update(); } },
          h('strong', null, 'Let fate decide'), h('small', null, 'Roll a background and review the rewards.')),
        h('button', { type: 'button', class: 'cc-choice', 'data-focus-key': 'bio-answer', onClick: () => { d.chooseBioMode('answer'); ctl.update(); } },
          h('strong', null, 'Answer the questions'), h('small', null, `Shape your past in ${b.questions.length} choices.`))),
    );
  }
  const q = d.bioQuestion();
  if (q) {
    const n = d.bioAnswers.length;
    return h('div', { class: 'cc-question' },
      h('p', { class: 'cc-note' }, `Question ${n + 1} of ${b.questions.length}`),
      h('p', { class: 'cc-q cc-classic-text' }, q.text.join(' ')),
      h('div', { class: 'cc-answers', role: 'group', 'aria-label': 'Answers' }, q.answers.map((a, k) =>
        h('button', { type: 'button', class: 'cc-choice cc-choice-wide', 'data-focus-key': `bio-${k}`, onClick: () => { d.answerBio(k); ctl.update(); } },
          h('strong', null, `${String.fromCharCode(97 + k)}) `), a.text))),
      h('div', { class: 'cc-row' },
        n ? button('Previous question', () => { d.undoBio(); ctl.update(); }) : null,
        button('Let fate decide the rest', () => {
          const rest = d.bioAnswers.slice();
          d.chooseBioMode('random');
          d.bioAnswers = rest.concat(d.bioAnswers.slice(rest.length));
          d.bioMode = 'answer';
          ctl.update();
        })),
    );
  }
  return h('div', { class: 'cc-bio-done' },
    h('h3', null, 'Biography rewards'),
    biographyRewards(d),
    keptDetails('wizard-story', false, { class: 'cc-details' }, 'Read your story',
      h('div', { class: 'cc-backstory cc-classic-text' }, d.backstory().filter(Boolean).map((line) => h('p', null, line)))),
    h('div', { class: 'cc-row' },
      button('Answer again', () => { d.chooseBioMode('answer'); ctl.update(); }),
      button('Let fate decide again', () => { d.chooseBioMode('random'); ctl.update(); })),
  );
}

const fmt = (n) => (n > 0 ? `+${n}` : String(n));

function biographyRewards(d, { compact = false } = {}) {
  const dg = d.bioDigest();
  if (!dg) {
    return h('p', { class: 'cc-note' }, d.serverBiography ? 'Your background is rolled when you begin.' : 'Standard background.');
  }
  const skills = Object.entries(dg.skills).filter(([, v]) => v);
  const reps = dg.socialGroups.map((v, i) => [v, i]).filter(([v]) => v);
  const items = new Map();
  for (const item of dg.items) {
    const key = biogItemKey(item);
    const name = Object.hasOwn(d.biographyItemNames, key) ? d.biographyItemNames[key] : 'Unlisted item';
    if (!name) continue;
    items.set(name, (items.get(name) ?? 0) + 1);
  }
  const rewards = [
    ['Gold', dg.gold > 0 && String(dg.gold)],
    ['Gear', [...items].map(([name, qty]) => qty > 1 ? `${qty} × ${name}` : name).join(', ')],
  ].filter(([, value]) => value);
  const effects = [
    ['Skills', skills.map(([k, v]) => `${k} ${fmt(v)}`).join(', ')],
    ['Reputation', reps.map(([v, i]) => `${SOCIAL_GROUPS[i]} ${fmt(v)}`).join(', ')],
  ].filter(([, value]) => value);
  if (!rewards.length && !effects.length) return h('p', { class: 'cc-note' }, 'This background adds no starting bonuses.');
  if (!compact) return rewardList([...rewards, ...effects]);
  return [
    rewards.length ? rewardList(rewards) : null,
    effects.length ? keptDetails('wizard-review-biography', false, { class: 'cc-details' },
      'Skill and reputation changes', rewardList(effects)) : null,
  ];
}

function rewardList(rows) {
  return h('dl', { class: 'cc-bio-rewards' }, rows.map(([label, value]) => [h('dt', null, label), h('dd', null, value)]));
}

function finalSkill(d, s) {
  const v = d.skills?.[s];
  return v == null ? '—' : Math.max(0, Math.min(R.MAX_SKILL, v + d.bioSkillBonus(s)));
}

function bioSkillNote(d, career) {
  const dg = d.bioDigest();
  if (!dg) return null;
  const outside = Object.entries(dg.skills).filter(([k, v]) => v && !R.skillGroupOf(career, k));
  return outside.length
    ? h('p', { class: 'cc-note' }, `Other biography bonuses: ${outside.map(([k, v]) => `${k} ${fmt(v)}`).join(', ')}.`)
    : null;
}

function customBuilder(d, ctl) {
  const c = d.custom;
  const diff = d.customDifficulty();
  const total = d.customTotal();
  const inRange = diff >= R.CUSTOM.minDifficulty && diff <= R.CUSTOM.maxDifficulty;
  const gaugePct = Number.isFinite(diff) ? ((Math.max(-12, Math.min(40, diff)) + 12) / 52) * 100 : 0;
  const skillButtons = Object.entries(R.SKILL_CATEGORIES).map(([cat, list]) => h('div', { class: 'cc-custom-cat' },
    h('h4', null, cat),
    list.map((s) => {
      const g = d.customSkillGroup(s);
      return h('button', {
        type: 'button', class: `cc-tag${g ? ` is-${g}` : ''}`, 'aria-pressed': String(!!g),
        title: 'Click to cycle: primary → major → minor → none',
        onClick: () => { d.cycleCustomSkill(s); ctl.update(); },
      }, s, g ? h('span', { class: 'cc-tag-group' }, g[0].toUpperCase()) : null);
    })));

  const abilities = (kind, table) => h('div', { class: 'cc-abilities' },
    Object.entries(table).map(([key, def]) => {
      const picked = c[kind === 'advantage' ? 'advantages' : 'disadvantages'].filter((e) => e.key === key);
      const opts = def.options ? Object.entries(def.options) : [[null, def.cost]];
      return h('div', { class: 'cc-ability' },
        h('span', { class: 'cc-ability-name' }, def.label),
        h('span', { class: 'cc-ability-opts' }, opts.map(([opt, cost]) => {
          const on = picked.some((e) => (e.option ?? null) === opt);
          return h('button', {
            type: 'button', class: `cc-tag${on ? ' is-on' : ''}`, 'aria-pressed': String(on),
            onClick: () => { d.toggleAbility(kind, key, opt); ctl.update(); },
          }, opt ?? 'Take', h('span', { class: 'cc-cost' }, ` ${cost > 0 ? '+' : ''}${cost}`));
        })));
    }));

  const nameInput = h('input', {
    type: 'text', class: 'cc-input', maxLength: 16, value: c.name, placeholder: 'Class name', 'aria-label': 'Class name',
    onInput: (e) => { c.name = e.target.value; d.invalidateRoll(); },
    onChange: () => ctl.update(),
    onKeydown: (e) => { if (e.key !== 'Escape') e.stopPropagation(); },
  });

  return h('div', { class: 'cc-custom' },
    h('div', { class: 'cc-custom-top' },
      nameInput,
      spinner({ label: 'Health per level', value: c.hitPointsPerLevel, canUp: c.hitPointsPerLevel < R.CUSTOM.maxHp, canDown: c.hitPointsPerLevel > R.CUSTOM.minHp, onUp: () => { d.customHp(1); ctl.update(); }, onDown: () => { d.customHp(-1); ctl.update(); } }),
      h('div', { class: `cc-gauge${inRange ? '' : ' is-bad'}`, role: 'meter', 'aria-label': 'Advancement difficulty', 'aria-valuemin': -12, 'aria-valuemax': 40, 'aria-valuenow': diff },
        h('span', { class: 'cc-gauge-label' }, 'Difficulty'),
        h('span', { class: 'cc-gauge-track' }, h('span', { class: 'cc-gauge-mark', style: { left: `${gaugePct}%` } })),
        h('span', { class: 'cc-gauge-num' }, Number.isFinite(diff) ? `${diff} · ×${R.advancementMultiplierFor(diff)}` : '—')),
    ),
    h('section', null,
      h('h3', null, 'Attributes ', h('span', { class: `cc-pool-inline${total === R.CUSTOM.statTotal ? '' : ' is-bad'}` }, `${total} / ${R.CUSTOM.statTotal}`)),
      h('div', { class: 'cc-spins cc-spins-4' }, R.ATTRIBUTES.map((a) => spinner({
        label: a, value: c.attributes[a],
        canUp: c.attributes[a] < R.CUSTOM.statMax, canDown: c.attributes[a] > R.CUSTOM.statMin,
        onUp: () => { d.customAttribute(a, 1); ctl.update(); }, onDown: () => { d.customAttribute(a, -1); ctl.update(); },
      })))),
    h('section', null,
      h('h3', null, 'Skills ', h('span', { class: 'cc-pool-inline' }, `primary ${c.primarySkills.length}/3 · major ${c.majorSkills.length}/3 · minor ${c.minorSkills.length}/6`)),
      h('div', { class: 'cc-custom-skills' }, skillButtons)),
    keptDetails('custom-advantages', c.advantages.length > 0, { class: 'cc-details' }, `Special advantages (${c.advantages.length})`, abilities('advantage', R.ADVANTAGES)),
    keptDetails('custom-disadvantages', c.disadvantages.length > 0, { class: 'cc-details' }, `Special disadvantages (${c.disadvantages.length})`, abilities('disadvantage', R.DISADVANTAGES)),
  );
}
