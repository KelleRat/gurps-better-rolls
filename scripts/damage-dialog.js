/**
 * Damage dialog for Basic Thrust and Swing: damage type and modifiers, Effect Modifiers shown,
 * bucket only if ticked. Posts a damage card that can still be dragged and applied.
 */

import {
  bucketSummary,
  formatDamage,
  recordTaggedModifiers,
  resolveDamage,
  signed,
  taggedAutoAdd,
  toEffectRow,
  watchActorChanges,
} from './attack-dialog.js';
import { createDamageCard } from './chat-card.js';
import { fillBucket, rollDamageOtf, withoutRollConfirmation } from './roll-utils.js';

import { MODULE_ID } from './ids.js';
const DIALOG_TEMPLATE = `modules/${MODULE_ID}/templates/damage-dialog.hbs`;
const EFFECTS_TEMPLATE = `modules/${MODULE_ID}/templates/attack-dialog-effects.hbs`;

const renderTpl = (path, data) =>
  (foundry.applications?.handlebars?.renderTemplate ?? globalThis.renderTemplate)(path, data);

/** Damage types the system knows (B379-380); "dmg" is plain damage with no wounding multiplier. */
const DAMAGE_TYPES = ['cr', 'cut', 'imp', 'pi-', 'pi', 'pi+', 'pi++', 'burn', 'cor', 'tox', 'fat', 'dmg'];
const DEFAULT_TYPE = 'cr';

function damageTypes() {
  return DAMAGE_TYPES.map(id => {
    const key = `ACP.damage.types.${id}`;
    return { id, label: game.i18n.has?.(key) ? `${id} – ${game.i18n.localize(key)}` : id, selected: id === DEFAULT_TYPE };
  });
}

/** The Effect Modifiers the system auto-adds to all damage rolls. */
async function effectModifiers(actor) {
  if (!taggedAutoAdd() || !actor?.addTaggedRollModifiers) return [];
  try {
    const recorded = await recordTaggedModifiers(actor, '');
    return recorded.filter(m => m.mod !== 0).map(m => toEffectRow(m));
  } catch (err) {
    console.warn(`${MODULE_ID} | Could not read Effect Modifiers`, err);
    return [];
  }
}

/** Read the chosen modifiers out of the dialog. */
function collectModifiers(root, data) {
  const mods = [];
  root.querySelectorAll('.acp-dlg-custom-row').forEach(rowEl => {
    const mod = parseInt(rowEl.querySelector('input[name="acp-custom"]')?.value, 10) || 0;
    if (mod === 0) return;
    const reason = rowEl.querySelector('input[name="acp-custom-desc"]')?.value?.trim();
    mods.push({ mod, desc: reason || game.i18n.localize('ACP.attack.otherDamageDefault') });
  });
  return {
    mods,
    // Effect Modifiers: added by the system itself, counted here only for the preview.
    systemEffects: (data?.effects ?? []).reduce((sum, e) => sum + e.mod, 0),
    type: data?.fixedType ?? (root.querySelector('select[name="acp-damage-type"]')?.value || DEFAULT_TYPE),
    includeBucket: !!root.querySelector('input[name="acp-bucket"]')?.checked,
  };
}

function updatePreview(root, data) {
  const { mods, systemEffects, type, includeBucket } = collectModifiers(root, data);
  let total = mods.reduce((sum, m) => sum + m.mod, 0) + systemEffects;
  if (includeBucket) total += bucketSummary().sum;
  const damageEl = root.querySelector('[data-acp="damage"]');
  const modEl = root.querySelector('[data-acp="damage-mod"]');
  const resolved = data.resolved;
  const dice = resolved
    ? formatDamage({ ...resolved, add: resolved.add + total })
    : `${data.formula}${total ? ` ${signed(total)}` : ''}`;
  damageEl.textContent = `${dice} ${type}`.trim();
  modEl.textContent = total !== 0 ? `(${signed(total)})` : '';
  modEl.classList.toggle('neg', total < 0);
  modEl.classList.toggle('pos', total > 0);
}

/** Roll `formula type` with exactly `mods` (plus the bucket if ticked in); the bucket is put back unless spent. */
async function performDamageRoll({ actor, event, formula, type, mods, includeBucket, title, mode, fixedRoll }) {
  const otf = `${formula} ${type}`;
  const roll = fixedRoll ?? (() => rollDamageOtf(otf, actor, event));
  const bucket = GURPS.ModifierBucket;
  const stack = bucket?.modifierStack;
  if (!stack) return roll();

  const snapshot = foundry.utils.deepClone(stack.modifierList);
  const originals = includeBucket ? [...stack.modifierList] : [];
  let bucketSpent = false;
  const card = createDamageCard({ title, mode });
  try {
    fillBucket(includeBucket ? stack.modifierList : [], mods);
    const result = await withoutRollConfirmation(roll);
    bucketSpent = originals.length > 0 && !originals.some(m => stack.modifierList.includes(m));
    return result;
  } finally {
    stack.reset(includeBucket && bucketSpent ? [] : snapshot);
    bucket.refresh?.();
    await card.finish();
  }
}

/**
 * Open the damage dialog for Basic Thrust or Swing and roll if confirmed.
 * @param {object} args
 * @param {Actor} args.actor
 * @param {'thrust'|'swing'} args.which
 * @param {string} args.formula  the dice, e.g. "1d-1"
 * @param {Event} [args.event]   the click (Ctrl = blind roll)
 * @param {{name: string, type: string, roll: () => Promise<any>}} [args.fixed]  damage from an OTF
 */
export async function openDamageDialog({ actor, which, formula, event, fixed = null }) {
  const name = fixed?.name ?? game.i18n.localize(which === 'swing' ? 'ACP.damage.swing' : 'ACP.damage.thrust');
  const resolved = resolveDamage(formula, actor);
  const data = {
    name,
    formula,
    resolved,
    base: resolved ? formatDamage(resolved) : formula,
    types: fixed ? [] : damageTypes(),
    fixedType: fixed ? fixed.type ?? '' : null,
    bucket: bucketSummary(),
    effects: await effectModifiers(actor),
  };
  data.effectsHtml = await renderTpl(EFFECTS_TEMPLATE, data);
  const content = await renderTpl(DIALOG_TEMPLATE, data);

  let stopWatching = null;
  let result;
  try {
    result = await foundry.applications.api.DialogV2.wait({
      window: { title: game.i18n.format('ACP.damage.title', { name }), icon: 'fa-solid fa-burst' },
      classes: ['acp-attack-dialog-app'],
      position: { width: 380, height: 'auto' },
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
      render: (ev, dialogArg) => {
        const dialog = dialogArg ?? ev?.target;
        const root = dialog?.element?.querySelector?.('.acp-attack-dialog');
        if (!root) return;
        root.addEventListener('input', () => updatePreview(root, data));
        root.addEventListener('change', () => updatePreview(root, data));

        // "+ another modifier": copies the last row, emptied.
        root.querySelector('[data-acp="add-custom"]')?.addEventListener('click', e => {
          e.preventDefault();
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
        if (!actor) return;
        stopWatching?.();
        stopWatching = watchActorChanges({
          root,
          actor,
          onChange: async () => {
            data.effects = await effectModifiers(actor);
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
  return performDamageRoll({
    ...result,
    actor,
    event,
    formula,
    title: game.i18n.format('ACP.damage.cardTitle', { name }),
    mode: result.type,
    fixedRoll: fixed?.roll ?? null,
  });
}
