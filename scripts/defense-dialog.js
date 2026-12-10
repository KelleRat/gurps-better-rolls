/** Defense dialog for Dodge, Parry and Block, like the attack dialog. */

import {
  bucketSummary,
  loadSystemModules,
  recordTaggedModifiers,
  signed,
  spendFatigue,
  successChance,
  taggedAutoAdd,
  toEffectRow,
  toInt,
  watchActorChanges,
} from './attack-dialog.js';
import { createStrikeCard } from './chat-card.js';
import { defensiveEffects } from './defensive-attack.js';
import { gripParry, hasDefensiveGrip } from './defensive-grip.js';
import { fillBucket, withoutRollConfirmation, withoutTaggedAutoAdd } from './roll-utils.js';

import { MODULE_ID } from './ids.js';
const DIALOG_TEMPLATE = `modules/${MODULE_ID}/templates/defense-dialog.hbs`;
const EFFECTS_TEMPLATE = `modules/${MODULE_ID}/templates/attack-dialog-effects.hbs`;

const renderTpl = (path, data) =>
  (foundry.applications?.handlebars?.renderTemplate ?? globalThis.renderTemplate)(path, data);

/** Left out: shield DB (already in the values) and Defensive (from the Defensive Attack effect). */
const HIDDEN_OPTIONS = ['shieldDB', 'defensiveDefense'];

/** Which defenses each option applies to (B366, B374, B377, B390, MA100, MA124); unlisted: all. */
const OPTION_DEFENSES = {
  dodgeAcrobatic: ['dodge'],
  dodgeAcrobaticFail: ['dodge'],
  dodgeAndDrop: ['dodge'],
  dodgeRetreat: ['dodge'],
  blockRetreat: ['parry', 'block'],
  fencingRetreat: ['parry', 'block'],
  defensiveDefense: ['parry', 'block'],
  riposte: ['parry'],
};

/** Only one of each group can be ticked (you retreat once; an Acrobatic roll succeeds or fails). */
const EXCLUSIVE = [
  ['dodgeRetreat', 'blockRetreat', 'fencingRetreat'],
  ['dodgeAcrobatic', 'dodgeAcrobaticFail'],
];

/** Options with a number: Deceptive Attack -1/level (B369); Riposte -1/point (MA124). */
const LEVELED = {
  deceptiveDefense: { max: 10, title: 'ACP.defense.deceptiveLevels' },
  riposte: { max: 10, title: 'ACP.defense.riposteLevels' },
};

/** Extra effort (B357): Feverish Defense, +2 to one active defense for 1 FP. */
const EXTRA_EFFORT = [{ id: 'feverishDefense', fp: 1, mod: 2 }];

/** Retreat (B377): +3 with a fencing weapon ("F"), else +1. */
const wrongRetreat = (id, defense, fencing) =>
  (defense === 'parry' || defense === 'block') && id === (fencing ? 'blockRetreat' : 'fencingRetreat');

/** opts.fencing: +3 Retreat instead of +1. */
function defenseOptions(Combat, defense, { fencing = false } = {}) {
  let options = [];
  try {
    options = Combat?.enabledOptions('defense') ?? [];
  } catch (err) {
    console.warn(`${MODULE_ID} | Could not read defense options`, err);
  }
  return options
    .filter(option => !HIDDEN_OPTIONS.includes(option.id) && !wrongRetreat(option.id, defense, fencing))
    .filter(option => (OPTION_DEFENSES[option.id] ?? ['dodge', 'parry', 'block']).includes(defense))
    .map(option => {
      const label = game.i18n.localize(`GURPS.modifiers_.${option.id}`);
      const mod = toInt(option.mod);
      const leveled = LEVELED[option.id];
      return {
        id: option.id,
        mod,
        modText: signed(mod),
        modClass: mod < 0 ? 'neg' : 'pos',
        label,
        desc: `${label}${option.suffix ?? ''}`,
        leveled: !!leveled,
        levelMax: leveled?.max,
        levelTitle: leveled ? game.i18n.localize(leveled.title) : '',
      };
    });
}

function effortOptions() {
  return EXTRA_EFFORT.map(e => {
    const name = game.i18n.localize(`ACP.effort.${e.id}.name`);
    return {
      ...e,
      name,
      desc: game.i18n.localize(`ACP.effort.${e.id}.desc`),
      // The system's own wording, e.g. "to defense (Feverish)".
      modDesc: game.i18n.localize(`GURPS.modifiers_.${e.id}`),
      costText: game.i18n.format('ACP.attack.fpCost', { fp: e.fp }),
    };
  });
}

function levelsOf(root, option) {
  const config = LEVELED[option.id];
  if (!config) return 1;
  const n = parseInt(root.querySelector(`input[name="acp-level-${option.id}"]`)?.value, 10) || 1;
  return Math.min(Math.max(n, 1), config.max);
}

/** A modifier in the button's own OTF ("Dodge +2 DB"), shown and counted with the Effect Modifiers. */
function buttonModifiers(otf) {
  const m = String(otf ?? '').match(/^\s*\[?\s*Dodge\s*([+-]\d+)\s*(.*?)\s*\]?\s*$/i);
  if (!m) return [];
  const mod = toInt(m[1]);
  if (!mod) return [];
  const label = /^DB$/i.test(m[2]) ? game.i18n.localize('GURPS.modifiers_.shieldDB') : m[2] || otf;
  return [toEffectRow({ mod, desc: label }, { icon: 'fa-shield-halved' })];
}

/** The roll as the system names it for Effect Modifiers ("[@id@Dodge]", "[@id@P:\"Sword (Swing)\"]"). */
function defenseRef(actor, defense, otf, weapon) {
  const aid = `@${actor.id}@`;
  if (defense === 'dodge') return `[${aid}Dodge]`;
  const prefix = defense === 'parry' ? 'P' : 'B';
  const named = String(otf ?? '').trim().match(/^\[?\s*[PB]\s*:\s*(.+?)\s*\]?$/i)?.[1];
  const name = named ?? `"${String(weapon || (defense === 'parry' ? 'Parry' : 'Block')).replace(/"/g, '')}"`;
  return `[${aid}${prefix}:${name}]`;
}

/** This defense's Effect Modifiers, added by the dialog (`ours`) with the system's auto-add off. */
async function effectModifiers(actor, otf, defense, weapon = '') {
  const fixed = buttonModifiers(otf);
  if (!taggedAutoAdd()) {
    // The system adds no Effect Modifiers by itself, so the Defensive Attack bonus (MA100) is added
    // by this dialog instead (marked `ours`).
    if ((defense === 'parry' || defense === 'block') && defensiveEffects(actor).length) {
      const desc = game.i18n.localize('GURPS.modifiers_.defensiveDefense');
      fixed.push(toEffectRow({ mod: 1, desc }, { icon: 'fa-shield', ours: true, desc }));
    }
    return fixed;
  }
  if (!actor?.addTaggedRollModifiers || !otf) return fixed;
  try {
    const recorded = await recordTaggedModifiers(actor, defenseRef(actor, defense, otf, weapon));
    return [...fixed, ...recorded.filter(m => m.mod !== 0).map(m => toEffectRow(m, { ours: true, desc: m.desc }))];
  } catch (err) {
    console.warn(`${MODULE_ID} | Could not read Effect Modifiers`, err);
    return fixed;
  }
}

/** Read the chosen modifiers out of the dialog. */
function collectModifiers(root, data) {
  const mods = [];
  let maxTotal = null;

  root.querySelectorAll('input[name="acp-option"]:checked').forEach(input => {
    const option = data.options.find(o => o.id === input.value);
    if (!option) return;
    const n = levelsOf(root, option);
    mods.push({ mod: option.mod * n, desc: n > 1 ? `${option.desc} x${n}` : option.desc });
    const max = option.desc.match(/\*Max:(\d+)/i)?.[1];
    if (max) maxTotal = maxTotal === null ? Number(max) : Math.min(maxTotal, Number(max));
  });

  const effort = [...root.querySelectorAll('input[name="acp-effort"]:checked')]
    .map(input => data.effort.find(e => e.id === input.value))
    .filter(Boolean);
  for (const e of effort) mods.push({ mod: e.mod, desc: e.modDesc });

  root.querySelectorAll('.acp-dlg-custom-row').forEach(rowEl => {
    const mod = parseInt(rowEl.querySelector('input[name="acp-custom"]')?.value, 10) || 0;
    if (mod === 0) return;
    const reason = rowEl.querySelector('input[name="acp-custom-desc"]')?.value?.trim();
    mods.push({ mod, desc: reason || game.i18n.localize('ACP.attack.otherDefault') });
  });

  // Defensive Grip: +1 to Parry from the front, -1 from the side (the side option, or its own box).
  if (data.grip) mods.push(gripParry(gripSide(root)));

  // Effect Modifiers: added by the system itself, counted here only for the preview.
  let systemEffects = 0;
  for (const effect of data.effects ?? []) {
    if (effect.ours) mods.push({ mod: effect.mod, desc: effect.desc }); // added by this dialog
    else systemEffects += effect.mod; // added by the system itself
    if (effect.max !== null) maxTotal = maxTotal === null ? effect.max : Math.min(maxTotal, effect.max);
  }

  return {
    mods,
    effort: effort.map(e => ({ id: e.id, name: e.name, fp: e.fp })),
    systemEffects,
    maxTotal,
    includeBucket: !!root.querySelector('input[name="acp-bucket"]')?.checked,
  };
}

const gripSide = root =>
  !!root.querySelector('input[name="acp-option"][value="defenseSide"]:checked, input[name="acp-grip-side"]:checked');

function updatePreview(root, data) {
  const { mods, effort, systemEffects, maxTotal, includeBucket } = collectModifiers(root, data);

  // Defensive Grip's row follows "attacked from the side".
  const gripEl = root.querySelector('[data-acp="grip-mod"]');
  if (gripEl) {
    const side = gripSide(root);
    gripEl.textContent = side ? '-1' : '+1';
    gripEl.classList.toggle('neg', side);
    gripEl.classList.toggle('pos', !side);
    const labelEl = root.querySelector('[data-acp="grip-label"]');
    if (labelEl) labelEl.textContent = game.i18n.localize(side ? 'ACP.grip.parrySide' : 'ACP.grip.parryFront');
  }

  // Options with a number: show what they are worth at that number.
  for (const option of data.options) {
    if (!LEVELED[option.id]) continue;
    const el = root.querySelector(`[data-acp-modfor="${option.id}"]`);
    if (!el) continue;
    const value = option.mod * levelsOf(root, option);
    el.textContent = signed(value);
    el.classList.toggle('neg', value < 0);
    el.classList.toggle('pos', value >= 0);
  }

  // FP to be spent
  const fpEl = root.querySelector('[data-acp="fp-spend"]');
  if (fpEl) {
    const cost = effort.reduce((sum, e) => sum + e.fp, 0);
    const after = data.fp ? data.fp.value - cost : null;
    fpEl.textContent = cost
      ? game.i18n.format('ACP.attack.fpSpend', { fp: cost }) + (after !== null ? ` → FP ${after}` : '')
      : '';
    fpEl.classList.toggle('neg', after !== null && after < 0);
  }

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
async function performDefenseRoll({ actor, mods, effort = [], includeBucket, roll, cardInfo }) {
  const bucket = GURPS.ModifierBucket;
  const stack = bucket?.modifierStack;
  if (!stack) return roll();

  const snapshot = foundry.utils.deepClone(stack.modifierList);
  const originals = includeBucket ? [...stack.modifierList] : [];
  let bucketSpent = false;
  const fpCost = effort.reduce((sum, e) => sum + e.fp, 0);
  const card = createStrikeCard({ ...cardInfo, effort: effort.length ? { names: effort.map(e => e.name), fp: fpCost } : null });

  let rolled = false;
  try {
    fillBucket(includeBucket ? stack.modifierList : [], mods);
    const previousRoll = GURPS.lastTargetedRoll;
    // The dialog's Effect Modifiers are in the bucket already: the system adds none of its own.
    const success = await withoutRollConfirmation(() => (taggedAutoAdd() ? withoutTaggedAutoAdd(roll) : roll()));
    bucketSpent = originals.length > 0 && !originals.some(m => stack.modifierList.includes(m));
    rolled = GURPS.lastTargetedRoll !== previousRoll;
    if (rolled) card.setRollData(GURPS.lastTargetedRoll);
    // Feverish Defense is paid once the dice have been rolled.
    if (rolled && fpCost) {
      try {
        await spendFatigue(actor, fpCost);
      } catch (err) {
        console.error(`${MODULE_ID} | Could not spend FP`, err);
      }
    }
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
 * Open the dialog for a Dodge, Parry or Block and roll if the player confirms.
 * @param {object} args
 * @param {Actor} args.actor
 * @param {'dodge'|'parry'|'block'} args.defense
 * @param {string} [args.weapon]      the weapon or shield parrying/blocking (none for Dodge)
 * @param {string} [args.mode]        its mode, e.g. "Swing"
 * @param {number|string} args.level  the defense's value
 * @param {string} args.otf           the button's OTF ("Dodge", 'P:"Sword (Swing)"', ...)
 * @param {() => Promise<boolean>} args.roll  the system's roll; resolves true on a success
 */
export async function openDefenseDialog({ actor, defense, weapon = '', mode = '', level, otf, effectsOtf = null, roll }) {
  // The Effect Modifiers of `effectsOtf` ("Parry") when the roll itself (`otf`) gets none from the system.
  const effectsOf = () => effectModifiers(actor, effectsOtf ?? otf, defense, weapon);
  // "11F": a fencing weapon (B269), whose Retreat is worth +3.
  const fencing = /\d\s*F(?![a-z])/i.test(String(level ?? ''));
  const { Combat } = await loadSystemModules();
  const name = game.i18n.localize(`ACP.defense.${defense}`);
  const title = weapon ? game.i18n.format('ACP.defense.titleWith', { defense: name, weapon }) : name;

  const data = {
    defense,
    name,
    weapon,
    mode,
    level: toInt(level),
    options: defenseOptions(Combat, defense, { fencing }),
    effort: effortOptions(),
    effects: await effectsOf(),
    bucket: bucketSummary(),
  };
  data.showOptions = data.options.length > 0 || data.effort.length > 0;
  // Defensive Grip on the parrying weapon.
  data.grip =
    defense === 'parry' && weapon && !effectsOtf && hasDefensiveGrip(actor, weapon)
      ? { sideOption: data.options.some(o => o.id === 'defenseSide') }
      : null;
  const fp = actor?.system?.FP;
  data.fp = fp && Number.isFinite(Number(fp.value)) ? { value: Number(fp.value), max: fp.max } : null;
  data.effectsHtml = await renderTpl(EFFECTS_TEMPLATE, data);
  const content = await renderTpl(DIALOG_TEMPLATE, data);

  let stopWatching = null;
  let result;
  try {
    result = await foundry.applications.api.DialogV2.wait({
      window: { title, icon: defense === 'dodge' ? 'fa-solid fa-person-running' : 'fa-solid fa-shield-halved' },
      classes: ['acp-attack-dialog-app'],
      position: { width: 420, height: 'auto' },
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

        root.addEventListener('change', ev => {
          // Exclusive options: ticking one unticks the others of its group.
          const id = ev.target?.name === 'acp-option' && ev.target.checked ? ev.target.value : null;
          const group = id && EXCLUSIVE.find(g => g.includes(id));
          if (group) {
            for (const other of group) {
              if (other === id) continue;
              const box = root.querySelector(`input[name="acp-option"][value="${other}"]`);
              if (box) box.checked = false;
            }
          }
        });
        root.addEventListener('input', () => updatePreview(root, data));
        root.addEventListener('change', () => updatePreview(root, data));

        // Typing a level ticks the option.
        root.querySelectorAll('input[name^="acp-level-"]').forEach(input =>
          input.addEventListener('input', () => {
            const box = root.querySelector(`input[name="acp-option"][value="${input.dataset.option}"]`);
            if (box) box.checked = true;
          })
        );

        // "Show Additional": extra effort.
        root.querySelector('[data-acp="toggle-extra"]')?.addEventListener('click', ev => {
          ev.preventDefault();
          const extra = root.querySelector('[data-acp="extra"]');
          const open = extra.classList.toggle('acp-hidden') === false;
          ev.currentTarget.classList.toggle('open', open);
          root.querySelector('[data-acp="toggle-extra-label"]').textContent =
            game.i18n.localize(open ? 'ACP.attack.hideAdditional' : 'ACP.attack.showAdditional');
          dialog.setPosition?.({ height: 'auto' });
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

        // Effect Modifiers follow changes made while the dialog is open.
        stopWatching?.();
        stopWatching = watchActorChanges({
          root,
          actor,
          onChange: async () => {
            data.effects = await effectsOf();
            const slot = root.querySelector('[data-acp="effects-slot"]');
            if (slot) slot.innerHTML = await renderTpl(EFFECTS_TEMPLATE, data);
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
  return performDefenseRoll({
    ...result,
    actor,
    roll,
    cardInfo: { kind: 'defense', title, weapon: name, mode, twoHanded: false, level: data.level },
  });
}
