/** Skill / spell roll dialog, like the attack dialog: task difficulty and other modifiers. */

import {
  bucketSummary,
  recordTaggedModifiers,
  signed,
  successChance,
  taggedAutoAdd,
  toEffectRow,
  toInt,
  watchActorChanges,
} from './attack-dialog.js';
import { createStrikeCard } from './chat-card.js';
import { fillBucket, withoutRollConfirmation } from './roll-utils.js';

import { MODULE_ID } from './ids.js';
const DIALOG_TEMPLATE = `modules/${MODULE_ID}/templates/skill-dialog.hbs`;
const EFFECTS_TEMPLATE = `modules/${MODULE_ID}/templates/attack-dialog-effects.hbs`;

const renderTpl = (path, data) =>
  (foundry.applications?.handlebars?.renderTemplate ?? globalThis.renderTemplate)(path, data);

/** Task difficulty modifiers (B345), worded with the system's own translations. */
const TASK_DIFFICULTY = [
  [10, 'GURPS.modifierAutomatic'],
  [8, 'GURPS.modifierTrivial'],
  [6, 'GURPS.modifierVeryEasy'],
  [4, 'GURPS.modifierEasy'],
  [2, 'GURPS.modifierVeryFavorable'],
  [1, 'GURPS.modifierFavorable'],
  [0, 'ACP.skill.average'],
  [-1, 'GURPS.modifierUnfavorable'],
  [-2, 'GURPS.modifierVeryUnfavorable'],
  [-4, 'GURPS.modifierHard'],
  [-6, 'GURPS.modifierVeryHard'],
  [-8, 'GURPS.modifierDangerous'],
  [-10, 'GURPS.modifierImpossible'],
];

/** Equipment quality (B345): [id, modifier for skills with a TL, modifier for other skills]. */
const EQUIPMENT = [
  ['basic', 0, 0],
  ['improvised', -5, -2],
  ['none', -10, -5],
];

/** Time spent (B346): 2x +1 ... 30x +5; haste -1 per 10% less time, usually to -9. */
const TIME_SPENT = [
  { id: 'normal', mod: 0 },
  { id: 'x2', mod: 1, times: 2 },
  { id: 'x4', mod: 2, times: 4 },
  { id: 'x8', mod: 3, times: 8 },
  { id: 'x15', mod: 4, times: 15 },
  { id: 'x30', mod: 5, times: 30 },
  ...Array.from({ length: 9 }, (_, i) => ({ id: `haste${(i + 1) * 10}`, mod: -(i + 1), cut: (i + 1) * 10 })),
];

/** A skill with a tech level: GCS imports put it in the name, e.g. "Electronics Operation/TL8 (Sensors)". */
const hasTechLevel = name => /\/TL\d*/i.test(name ?? '');

function equipmentOptions() {
  return EQUIPMENT.map(([id, withTL, withoutTL]) => ({
    id,
    withTL,
    withoutTL,
    name: game.i18n.localize(`ACP.skill.equipment.${id}`),
    selected: id === 'basic',
  }));
}

function timeOptions() {
  return TIME_SPENT.map(option => {
    let name;
    if (option.times) name = game.i18n.format('ACP.skill.time.extra', { times: option.times });
    else if (option.cut) name = game.i18n.format('ACP.skill.time.haste', { cut: option.cut });
    else name = game.i18n.localize('ACP.skill.time.normal');
    return { ...option, name, label: option.mod === 0 ? name : `${signed(option.mod)} ${name}`, selected: option.mod === 0 };
  });
}

function difficulties() {
  return TASK_DIFFICULTY.map(([mod, key]) => {
    const name = game.i18n.localize(key);
    return { mod, name, label: mod === 0 ? name : `${signed(mod)} ${name}`, selected: mod === 0 };
  });
}

/**
 * The Effect Modifiers the system will auto-add to this roll.
 * @param {string} otf  the button's roll, e.g. "ST", "Sk:\"Climbing\""
 */
async function effectModifiers(actor, otf) {
  if (!taggedAutoAdd() || !actor?.addTaggedRollModifiers || !otf) return [];
  try {
    const action = GURPS.parselink(otf)?.action;
    let obj = action?.obj;
    if (action?.type === 'skill-spell' && !action.target) {
      obj = GURPS.findSkillSpell(actor.system, action.name, !!action.isSkillOnly, !!action.isSpellOnly) ?? obj;
    }
    const chatThing = `[@${actor.id}@${action?.orig ?? otf}]`;
    const recorded = await recordTaggedModifiers(actor, chatThing, obj);
    return recorded.filter(m => m.mod !== 0).map(m => toEffectRow(m));
  } catch (err) {
    console.warn(`${MODULE_ID} | Could not read Effect Modifiers`, err);
    return [];
  }
}

/** The ticked "roll as" option (another module's way to roll this skill), or null. */
function chosenRollAs(root, data) {
  const box = root.querySelector('input[name="acp-roll-as"]:checked');
  return box ? (data.rollAsOptions[Number(box.value)] ?? null) : null;
}

/** Is a section of the dialog in use (not hidden by the ticked "roll as" option)? */
const sectionUsed = (rollAs, name) => !rollAs?.hide?.includes(name);

/** Read the chosen modifiers out of the dialog. */
function collectModifiers(root, data) {
  const mods = [];
  const rollAs = chosenRollAs(root, data);

  if (sectionUsed(rollAs, 'difficulty')) {
    const difficulty = data.difficulties[Number(root.querySelector('select[name="acp-difficulty"]')?.value) || 0];
    if (difficulty && difficulty.mod !== 0) mods.push({ mod: difficulty.mod, desc: difficulty.name });
  }

  // Equipment
  if (sectionUsed(rollAs, 'equipment')) {
    const techLevel = !!root.querySelector('input[name="acp-tl"]')?.checked;
    const equipment = data.equipment.find(e => e.id === root.querySelector('select[name="acp-equipment"]')?.value);
    const equipmentMod = equipment ? (techLevel ? equipment.withTL : equipment.withoutTL) : 0;
    if (equipmentMod !== 0) mods.push({ mod: equipmentMod, desc: equipment.name });
    // Missing items and damage apply only to basic (or better) equipment (B345).
    if (!equipment || equipment.id === 'basic') {
      const missing = Math.max(0, parseInt(root.querySelector('input[name="acp-missing"]')?.value, 10) || 0);
      if (missing > 0) mods.push({ mod: -missing, desc: game.i18n.format('ACP.skill.missingDesc', { count: missing }) });
      if (root.querySelector('input[name="acp-damaged"]')?.checked) {
        mods.push({ mod: -1, desc: game.i18n.localize('ACP.skill.damaged') });
      }
    }
  }

  // Time spent
  if (sectionUsed(rollAs, 'difficulty')) {
    const time = data.time.find(t => t.id === root.querySelector('select[name="acp-time"]')?.value);
    if (time && time.mod !== 0) mods.push({ mod: time.mod, desc: time.name });
  }

  // The "roll as" option's own modifiers (from its controls).
  if (rollAs?.modifiers) {
    try {
      for (const m of rollAs.modifiers(root) ?? []) {
        const mod = toInt(m?.mod);
        if (mod !== 0) mods.push({ mod, desc: String(m.desc ?? '') });
      }
    } catch (err) {
      console.warn(`${MODULE_ID} | A roll option's modifiers failed`, err);
    }
  }

  root.querySelectorAll('.acp-dlg-custom-row').forEach(rowEl => {
    const mod = parseInt(rowEl.querySelector('input[name="acp-custom"]')?.value, 10) || 0;
    if (mod === 0) return;
    const reason = rowEl.querySelector('input[name="acp-custom-desc"]')?.value?.trim();
    mods.push({ mod, desc: reason || game.i18n.localize('ACP.attack.otherDefault') });
  });

  // Effect Modifiers: added by the system itself, counted here only for the preview (a "roll as"
  // option may have its own).
  let systemEffects = 0;
  let maxTotal = null;
  const effects = rollAs ? (data.rollAsEffects[data.rollAsOptions.indexOf(rollAs)] ?? []) : data.effects;
  for (const effect of effects ?? []) {
    systemEffects += effect.mod;
    if (effect.max !== null) maxTotal = maxTotal === null ? effect.max : Math.min(maxTotal, effect.max);
  }

  return {
    mods,
    systemEffects,
    maxTotal,
    includeBucket: !rollAs && !!root.querySelector('input[name="acp-bucket"]')?.checked,
    blind: sectionUsed(rollAs, 'blind') && !!root.querySelector('input[name="acp-blind"]')?.checked,
    rollAs: rollAs ? data.rollAsOptions.indexOf(rollAs) : null,
  };
}

/** Show the ticked "roll as" option's controls and Effect Modifiers; hide the sections it doesn't use. */
async function showRollAs(root, data) {
  const rollAs = chosenRollAs(root, data);
  const index = rollAs ? data.rollAsOptions.indexOf(rollAs) : -1;
  root.querySelectorAll('[data-acp-roll-as]').forEach(el => el.classList.toggle('acp-hidden', Number(el.dataset.acpRollAs) !== index));
  root.querySelectorAll('[data-acp-section]').forEach(el =>
    el.classList.toggle('acp-hidden', !sectionUsed(rollAs, el.dataset.acpSection))
  );
  root.querySelector('section.acp-dlg-bucket')?.classList.toggle('acp-hidden', !!rollAs);
  const slot = root.querySelector('[data-acp="effects-slot"]');
  if (slot) slot.innerHTML = await renderTpl(EFFECTS_TEMPLATE, { effects: rollAs ? data.rollAsEffects[index] : data.effects });
}

function updatePreview(root, data) {
  const { mods, systemEffects, maxTotal, includeBucket, blind } = collectModifiers(root, data);

  // The Roll button says when the roll is blind.
  const rollButton = root.closest('.application, .app')?.querySelector('button[data-action="roll"]');
  if (rollButton) {
    rollButton.querySelector('i')?.setAttribute('class', blind ? 'fa-solid fa-eye-slash' : 'fa-solid fa-dice');
    const label = rollButton.querySelector('span');
    if (label) label.textContent = game.i18n.localize(blind ? 'GURPS.blindRoll' : 'ACP.attack.roll');
  }

  // Equipment labels follow the TL checkbox; item rows only count for basic equipment.
  const techLevel = !!root.querySelector('input[name="acp-tl"]')?.checked;
  root.querySelectorAll('select[name="acp-equipment"] option').forEach(option => {
    const equipment = data.equipment.find(e => e.id === option.value);
    if (!equipment) return;
    const mod = techLevel ? equipment.withTL : equipment.withoutTL;
    option.textContent = mod === 0 ? equipment.name : `${signed(mod)} ${equipment.name}`;
  });
  const notBasic = root.querySelector('select[name="acp-equipment"]')?.value !== 'basic';
  root.querySelector('.acp-dlg-equipment-extra')?.classList.toggle('acp-disabled', notBasic);

  let total = mods.reduce((sum, m) => sum + m.mod, 0) + systemEffects;
  if (includeBucket) total += bucketSummary().sum;
  let effective = data.level + total;
  if (maxTotal !== null) effective = Math.min(effective, maxTotal);
  root.querySelector('[data-acp="mods"]').textContent = signed(total);
  root.querySelector('[data-acp="effective"]').textContent = effective;
  root.querySelector('[data-acp="chance"]').textContent = `${successChance(effective)}%`;
  const maxEl = root.querySelector('[data-acp="max"]');
  maxEl?.classList.toggle('acp-hidden', maxTotal === null);
  if (maxEl && maxTotal !== null) maxEl.textContent = game.i18n.format('ACP.attack.maxNote', { max: maxTotal });
}

/** Roll with exactly `mods` (plus the bucket if ticked in); the bucket is put back unless spent. */
async function performSkillRoll({ mods, includeBucket, blind, roll, cardInfo }) {
  const bucket = GURPS.ModifierBucket;
  const stack = bucket?.modifierStack;
  if (!stack) return roll();

  const snapshot = foundry.utils.deepClone(stack.modifierList);
  const originals = includeBucket ? [...stack.modifierList] : [];
  let bucketSpent = false;
  const card = createStrikeCard(cardInfo);

  let rolled = false;
  try {
    fillBucket(includeBucket ? stack.modifierList : [], mods);
    const previousRoll = GURPS.lastTargetedRoll;
    const success = await withoutRollConfirmation(() => roll({ blind }));
    bucketSpent = originals.length > 0 && !originals.some(m => stack.modifierList.includes(m));
    rolled = GURPS.lastTargetedRoll !== previousRoll;
    if (rolled) card.setRollData(GURPS.lastTargetedRoll);
    return success;
  } finally {
    stack.reset(includeBucket && bucketSpent ? [] : snapshot);
    bucket.refresh?.();
    // No dice rolled (cancelled, or an error): no attack message is coming, so don't hold
    // the chat back for it.
    if (rolled) await card.waitForAttack();
    await card.finish();
  }
}

/**
 * Other ways to roll a skill, offered by other modules: each module's handler of the hook
 * "acpSkillRollOptions" may push to `options` an object
 *   { label, icon, hint,                 the tick box ("Influence roll"), its Font Awesome class, tooltip
 *     html,                              controls shown while ticked (names prefixed to stay unique)
 *     hide: ['difficulty', 'equipment', 'blind'],   sections of this window not used then
 *     effects: async () => [{mod, desc}],           Effect Modifiers shown and counted instead of the roll's own
 *     modifiers: root => [{mod, desc}],             modifiers read from its controls
 *     roll: async ({ mods, effects, level, blind }) => ... }   rolls instead of the system
 * The hook gets { kind, name, level, actor, otf, options }.
 */
async function skillRollOptions(context) {
  const options = [];
  try {
    Hooks.callAll('acpSkillRollOptions', { ...context, options });
  } catch (err) {
    console.warn(`${MODULE_ID} | An acpSkillRollOptions hook failed`, err);
  }
  return options.filter(o => o && typeof o.roll === 'function' && o.label);
}

async function rollAsEffects(options) {
  return Promise.all(
    options.map(async o => {
      try {
        const list = (await o.effects?.()) ?? [];
        return list.filter(m => toInt(m?.mod) !== 0).map(m => toEffectRow({ mod: toInt(m.mod), desc: String(m.desc ?? '') }));
      } catch (err) {
        console.warn(`${MODULE_ID} | A roll option's Effect Modifiers failed`, err);
        return [];
      }
    })
  );
}

/** Window title and icon per kind of roll, and which sections it shows. */
const KINDS = {
  skill: { title: 'ACP.skill.title', icon: 'fa-solid fa-graduation-cap', equipment: true, time: true },
  spell: { title: 'ACP.skill.titleSpell', icon: 'fa-solid fa-hat-wizard', equipment: true, time: true },
  attribute: { title: 'ACP.skill.titleAttribute', icon: 'fa-solid fa-user', equipment: false, time: true },
  sense: { title: 'ACP.skill.titleSense', icon: 'fa-solid fa-eye', equipment: false, time: true },
  // Self-control roll (B121): taking more time doesn't help resist a disadvantage.
  control: { title: 'ACP.skill.titleControl', icon: 'fa-solid fa-scale-balanced', equipment: false, time: false },
};

/**
 * Open the dialog for a skill, spell, attribute or sense and roll if confirmed.
 * @param {object} args
 * @param {'skill'|'spell'|'attribute'|'sense'|'control'} args.kind
 * @param {string} args.name
 * @param {number|string} args.level
 * @param {() => Promise<boolean>} args.roll  the system's roll; true on a success
 * @param {Actor} [args.actor]
 * @param {string} [args.otf]     e.g. "ST" or "Sk:\"Climbing\""
 * @param {boolean} [args.blind]  start with "Blind roll" ticked
 */
export async function openSkillDialog({ kind, name, level, roll, actor, otf, blind = false }) {
  const rollAsOptions = await skillRollOptions({ kind, name, level: toInt(level), actor, otf });
  const data = {
    kind,
    name,
    level: toInt(level),
    difficulties: difficulties(),
    equipment: equipmentOptions(),
    time: timeOptions(),
    techLevel: hasTechLevel(name),
    showEquipment: (KINDS[kind] ?? KINDS.skill).equipment,
    showTime: (KINDS[kind] ?? KINDS.skill).time,
    bucket: bucketSummary(),
    effects: await effectModifiers(actor, otf),
    blind,
    rollAsOptions,
    rollAs: rollAsOptions.map((o, index) => ({ index, label: o.label, icon: o.icon ?? 'fa-solid fa-dice', hint: o.hint ?? '', html: o.html ?? '' })),
    rollAsEffects: await rollAsEffects(rollAsOptions),
  };
  data.effectsHtml = await renderTpl(EFFECTS_TEMPLATE, data);

  const content = await renderTpl(DIALOG_TEMPLATE, data);
  let stopWatching = null;
  let result;
  try {
    result = await foundry.applications.api.DialogV2.wait({
      window: {
        title: game.i18n.format((KINDS[kind] ?? KINDS.skill).title, { name }),
        icon: (KINDS[kind] ?? KINDS.skill).icon,
      },
      classes: ['acp-attack-dialog-app'],
      position: { width: 400, height: 'auto' },
      content,
      rejectClose: false,
      buttons: [
        {
          action: 'roll',
          label: game.i18n.localize('ACP.attack.roll'),
          icon: 'fa-solid fa-dice',
          default: true,
          callback: (_event, _button, dialog) => collectModifiers(dialog.element, data),
        },
        { action: 'cancel', label: game.i18n.localize('GURPS.cancel'), icon: 'fa-solid fa-xmark' },
      ],
      render: (event, dialogArg) => {
        const dialog = dialogArg ?? event?.target;
        const root = dialog?.element?.querySelector?.('.acp-attack-dialog');
        if (!root) return;
        root.addEventListener('input', () => updatePreview(root, data));
        root.addEventListener('change', () => updatePreview(root, data));

        // "Roll as" options: one at a time; their controls, sections and Effect Modifiers follow.
        root.querySelectorAll('input[name="acp-roll-as"]').forEach(box => {
          box.addEventListener('change', async () => {
            if (box.checked) {
              root.querySelectorAll('input[name="acp-roll-as"]').forEach(other => {
                if (other !== box) other.checked = false;
              });
            }
            await showRollAs(root, data);
            updatePreview(root, data);
            dialog.setPosition?.({ height: 'auto' });
          });
        });

        // "+ another modifier": copies the last row, emptied.
        root.querySelector('[data-acp="add-custom"]')?.addEventListener('click', ev => {
          ev.preventDefault();
          const rows = root.querySelectorAll('.acp-dlg-custom-row');
          const copy = rows[rows.length - 1].cloneNode(true);
          copy.querySelector('input[name="acp-custom"]').value = '0';
          copy.querySelector('input[name="acp-custom-desc"]').value = '';
          rows[rows.length - 1].after(copy);
          copy.querySelector('input[name="acp-custom"]').focus();
          dialog.setPosition?.({ height: 'auto' });
        });

        updatePreview(root, data);
        root.querySelector('select[name="acp-difficulty"]')?.focus();

        // Effect Modifiers follow changes made while the dialog is open.
        if (!actor) return;
        stopWatching?.();
        stopWatching = watchActorChanges({
          root,
          actor,
          onChange: async () => {
            data.effects = await effectModifiers(actor, otf);
            data.rollAsEffects = await rollAsEffects(data.rollAsOptions);
            await showRollAs(root, data);
            if (!root.isConnected) return;
            updatePreview(root, data);
            dialog.setPosition?.({ height: 'auto' });
          },
        });
      },
    });
  } finally {
    stopWatching?.();
  }

  if (!result || result === 'cancel' || !Array.isArray(result.mods)) return;

  // Rolled another module's way: it gets the modifiers chosen, its Effect Modifiers apart.
  if (result.rollAs !== null && result.rollAs !== undefined) {
    const option = data.rollAsOptions[result.rollAs];
    const effects = (data.rollAsEffects[result.rollAs] ?? []).map(e => ({ mod: e.mod, desc: e.label }));
    return option.roll({ mods: result.mods, effects, level: data.level, blind: result.blind });
  }

  return performSkillRoll({
    ...result,
    roll,
    cardInfo: { kind, weapon: name, mode: '', twoHanded: false, level: data.level },
  });
}
