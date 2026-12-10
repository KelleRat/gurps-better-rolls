import { openAttackDialog, resolveDamage } from './attack-dialog.js';
import { registerChatCardHooks } from './chat-card.js';
import { registerChatOtfHooks, SETTING_CHAT_OTF } from './chat-otf.js';
import { registerDefensiveAttackHooks } from './defensive-attack.js';
import { registerFeintHooks } from './feint.js';
import { hasDefensiveGrip, setDefensiveGrip, TWO_HANDED_ST } from './defensive-grip.js';
import { openSkillDialog } from './skill-dialog.js';
import { openDefenseDialog } from './defense-dialog.js';
import { openDamageDialog } from './damage-dialog.js';
import { eventLike, rollDamageOtf, rollOtf } from './roll-utils.js';

import { MODULE_ID } from './ids.js';
import { registerMigration } from './migration.js';
import { registerCriticalTables } from './critical-tables.js';
const SETTING_ENABLED = 'enabled';
const SETTING_ATTACK_DIALOG = 'attackDialog';
const SETTING_SKILL_DIALOG = 'skillDialog';
const SETTING_DEFENSE_DIALOG = 'defenseDialog';
const SETTING_BLIND_SENSES = 'blindSenses';

/** Partials: `tab-combat` (Modern Combat tab) and `attack-table` (NPC/mini attack tables). */
const PARTIALS = {
  'tab-combat': `modules/${MODULE_ID}/templates/tab-combat.hbs`,
  'acp-attack-table': `modules/${MODULE_ID}/templates/acp-attack-table.hbs`,
  'attack-table': `modules/${MODULE_ID}/templates/npc-attack-table.hbs`,
};

const isEnabled = () => game.settings.get(MODULE_ID, SETTING_ENABLED);

/* -------------------------------------------- */
/*  Attack grouping                             */
/* -------------------------------------------- */

/** Flatten attacks as the system does, keeping each key path ("00001.contains.00000"). */
function flattenAttacks(context, items) {
  const flat = Handlebars.helpers.attackflatlist.call(context, items);
  return Object.entries(flat ?? {});
}

/** The weapon name without a mode in it ("Longsword - Swing - One Handed" -> "Longsword"). */
function baseWeaponName(item) {
  const name = (item.name ?? '').trim();
  const mode = (item.mode ?? '').trim();
  if (!mode) return name;
  const suffix = ` - ${mode}`.toLowerCase();
  if (name.toLowerCase().endsWith(suffix) && name.length > suffix.length) {
    return name.slice(0, name.length - suffix.length).trim();
  }
  return name;
}

/** Recognised grip wordings: "One Handed", "One-Handed", "1 Hand", "1H", "Two Hands", "2H", ... */
const GRIP_PATTERNS = {
  '1h': /^(one|1)[\s-]*hand(ed|s)?$|^1h$/i,
  '2h': /^(two|2)[\s-]*hand(ed|s)?$|^2h$/i,
};

function gripOf(text) {
  const t = text.trim();
  return Object.keys(GRIP_PATTERNS).find(grip => GRIP_PATTERNS[grip].test(t)) ?? '';
}

/** Split a mode: "Swing - One Handed" -> { action: "Swing", grip: "1h" }. */
function parseMode(mode) {
  let text = (mode ?? '').trim();
  let grip = '';

  const paren = text.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
  if (paren && gripOf(paren[2])) {
    grip = gripOf(paren[2]);
    text = paren[1];
  }

  const parts = text.split(/\s+-\s+/).filter(part => {
    const g = gripOf(part);
    if (g && !grip) grip = g;
    return !g;
  });

  return { action: parts.join(' - ') || text || (mode ?? ''), grip };
}

/** Group the flat attack list by weapon name, preserving the original order. */
function groupAttacks(context, items, { otfPrefix = 'M', path = '', ...rest } = {}) {
  const quoted = Handlebars.helpers.quotedAttackName;
  const groups = new Map();

  for (const [key, item] of flattenAttacks(context, items)) {
    const name = baseWeaponName(item);
    const { action, grip } = parseMode(item.mode);
    if (!groups.has(name)) groups.set(name, { name, modes: [], ...rest });
    groups.get(name).modes.push({
      ...item,
      acpKey: `${path}.${key}`,
      acpAction: action,
      acpGrip: grip,
      acpTwoHanded: grip === '2h',
      acpOtf: {
        attack: quoted(otfPrefix, item),
        damage: quoted('D', item),
        parry: quoted('P', item),
        block: quoted('B', item),
      },
    });
  }

  /*
   * Other modules can add modes to the weapons here (e.g. GURPS Grappling: Grapple, Bind), by pushing
   * to a group's `modes` objects shaped like the ones above (name, mode, level, damage, reach, parry,
   * block, st, acc, acpKey, acpAction, acpGrip, acpTwoHanded, acpOtf: {attack, damage, parry, block}),
   * plus, for a mode that is not one of the character's entries:
   * - acpVirtual: true      no edit / delete buttons, no Defensive Grip button;
   * - acpVirtualHint        the tooltip where those buttons would be;
   * - acpPlainParry: true   its Parry OTF is a plain roll against a number: the Parry dialog adds
   *                         Parry's Effect Modifiers to it itself.
   */
  const system = context?.system ?? context?.actor?.system ?? context?.document?.system;
  try {
    Hooks.callAll('acpAttackGroups', { groups: [...groups.values()], system, context, isMelee: !!rest.isMelee, path });
  } catch (err) {
    console.warn(`${MODULE_ID} | An acpAttackGroups hook failed`, err);
  }

  return [...groups.values()].map(group => {
    // Distinct actions, in order, for the menu (preview values from the first variant of each).
    const actions = new Map();
    for (const mode of group.modes) {
      if (!actions.has(mode.acpAction)) {
        actions.set(mode.acpAction, { label: mode.acpAction, level: mode.level, damage: mode.damage });
      }
    }
    // An action offers the two-hands button only if it exists both with and without two hands.
    for (const mode of group.modes) {
      const grips = new Set(group.modes.filter(m => m.acpAction === mode.acpAction).map(m => m.acpTwoHanded));
      mode.acpGripChoice = grips.size > 1;
    }
    return { ...group, actions: [...actions.values()], multiAction: actions.size > 1 };
  });
}

/* -------------------------------------------- */
/*  Selected mode memory (per user, per actor)  */
/* -------------------------------------------- */

const storageKey = (actorId, section, weapon) => `${MODULE_ID}.mode.${actorId}.${section}.${weapon}`;

/** @returns {{action: string, twoHanded: boolean} | null} */
function loadChoice(actorId, section, weapon) {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(actorId, section, weapon)));
    return value && typeof value.action === 'string' ? value : null;
  } catch {
    return null; // nothing stored, older format, or storage unavailable
  }
}

function saveChoice(actorId, section, weapon, choice) {
  try {
    localStorage.setItem(storageKey(actorId, section, weapon), JSON.stringify(choice));
  } catch {
    /* storage unavailable: selection just won't persist */
  }
}

const rowsOf = groupEl => [...groupEl.querySelectorAll(':scope > .acp-mode-row')];
const isTwoHandedRow = row => row.dataset.acpGrip === '2h';

/** The row for an action + grip, falling back to the action's other grip, then to the first row. */
function findRow(groupEl, action, twoHanded) {
  const rows = rowsOf(groupEl);
  const sameAction = rows.filter(row => row.dataset.acpAction === action);
  const candidates = sameAction.length ? sameAction : rows;
  return candidates.find(row => isTwoHandedRow(row) === twoHanded) ?? candidates[0];
}

/** Show only `target` in its weapon group. */
function showRow(groupEl, target) {
  rowsOf(groupEl).forEach(row => row.classList.toggle('acp-hidden', row !== target));
}

const visibleRow = groupEl => rowsOf(groupEl).find(row => !row.classList.contains('acp-hidden'));

/* -------------------------------------------- */
/*  Hooks                                       */
/* -------------------------------------------- */

Hooks.once('init', () => {
  // Chat cards are wired up regardless of the setting, so cards already in the log keep working.
  registerChatCardHooks();
  registerFeintHooks();
  registerDefensiveAttackHooks();
  registerChatOtfHooks();
  registerMigration();
  registerCriticalTables();

  game.settings.register(MODULE_ID, SETTING_ENABLED, {
    name: 'ACP.settings.enabled.name',
    hint: 'ACP.settings.enabled.hint',
    scope: 'world',
    config: true,
    type: Boolean,
    default: true,
    requiresReload: true,
  });

  game.settings.register(MODULE_ID, SETTING_SKILL_DIALOG, {
    name: 'ACP.settings.skillDialog.name',
    hint: 'ACP.settings.skillDialog.hint',
    scope: 'client',
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(MODULE_ID, 'showBucket', {
    name: 'ACP.settings.showBucket.name',
    hint: 'ACP.settings.showBucket.hint',
    scope: 'world',
    config: true,
    type: Boolean,
    default: false,
  });

  game.settings.register(MODULE_ID, 'hideRollDetails', {
    name: 'ACP.settings.hideRollDetails.name',
    hint: 'ACP.settings.hideRollDetails.hint',
    scope: 'world',
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(MODULE_ID, SETTING_CHAT_OTF, {
    name: 'ACP.settings.chatOtf.name',
    hint: 'ACP.settings.chatOtf.hint',
    scope: 'client',
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(MODULE_ID, SETTING_BLIND_SENSES, {
    name: 'ACP.settings.blindSenses.name',
    hint: 'ACP.settings.blindSenses.hint',
    scope: 'world',
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(MODULE_ID, SETTING_DEFENSE_DIALOG, {
    name: 'ACP.settings.defenseDialog.name',
    hint: 'ACP.settings.defenseDialog.hint',
    scope: 'client',
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(MODULE_ID, SETTING_ATTACK_DIALOG, {
    name: 'ACP.settings.attackDialog.name',
    hint: 'ACP.settings.attackDialog.hint',
    scope: 'client',
    config: true,
    type: Boolean,
    default: true,
  });

  Handlebars.registerHelper('acpAttackGroups', function (items, options) {
    return groupAttacks(this, items, options?.hash);
  });

  Handlebars.registerHelper('acpAttackCount', function (items) {
    return new Set(flattenAttacks(this, items).map(([, item]) => baseWeaponName(item))).size;
  });
});

/** Registered on 'ready' so ours override the system's (fetched at startup). */
Hooks.once('ready', async () => {
  if (game.system.id !== 'gurps' || !isEnabled()) return;

  try {
    await Promise.all(
      Object.entries(PARTIALS).map(async ([name, path]) => {
        const response = await fetch(path);
        if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
        Handlebars.registerPartial(name, await response.text());
      })
    );
    console.log(`${MODULE_ID} | Combat tab partials registered`);
  } catch (err) {
    console.error(`${MODULE_ID} | Failed to load templates`, err);
    ui.notifications?.error(game.i18n.localize('ACP.errors.templateLoad'));
  }
});

/** Skills and Spells roll buttons open the skill dialog (Alt+click: the system's way). */
function wireSkillButtons(app, html) {
  if (!game.settings.get(MODULE_ID, SETTING_SKILL_DIALOG)) return;
  const element = html[0] ?? html;
  const buttons = element.querySelectorAll?.(
    '.ms-skills-row .ms-col-level .ms-use-button, .ms-spells-row .ms-col-level .ms-use-button'
  );
  buttons?.forEach(button => {
    $(button).off('click'); // remove the system's direct roll (bound with jQuery in activateListeners)
    button.addEventListener('click', async event => {
      event.preventDefault();
      event.stopPropagation();
      // The dialog may ask for a blind roll (only the GM sees it).
      const systemRoll = ({ blind } = {}) =>
        blind
          ? rollOtf(button.dataset.otf, app.actor, event, true)
          : GURPS.handleRoll({ ...eventLike(event), currentTarget: button }, app.actor, {});
      if (event.altKey) return systemRoll();

      const row = button.closest('.ms-skills-row, .ms-spells-row');
      try {
        await openSkillDialog({
          kind: row?.classList.contains('ms-spells-row') ? 'spell' : 'skill',
          name: row?.querySelector('.ms-col-name-text')?.textContent?.trim() ?? '',
          level: button.querySelector('.ms-btn-level')?.textContent?.trim(),
          roll: systemRoll,
          actor: app.actor,
          otf: button.dataset.otf,
          blind: !!(event.ctrlKey || event.metaKey),
        });
      } catch (err) {
        console.error(`${MODULE_ID} | Skill dialog failed`, err);
        ui.notifications?.error(game.i18n.localize('ACP.errors.skillDialog'));
      }
    });
  });
}

/** Dodge, Parry and Block buttons open the defense dialog (Alt+click: the system's way). */
function wireDefenseButtons(app, html) {
  if (!game.settings.get(MODULE_ID, SETTING_DEFENSE_DIALOG)) return;
  const element = html[0] ?? html;
  const buttons = [
    // "Dodge", and "Dodge +2 DB" (the shield's DB, next to Dodge in the encumbrance table)
    ...(element.querySelectorAll?.('.ms-use-button[data-otf^="Dodge"]') ?? []),
    ...(element.querySelectorAll?.('.acp-mode-row .ms-attack-parry .ms-use-button') ?? []),
    ...(element.querySelectorAll?.('.acp-mode-row .ms-attack-block .ms-use-button') ?? []),
  ];
  for (const button of buttons) {
    $(button).off('click'); // remove the system's direct roll (bound with jQuery in activateListeners)
    button.addEventListener('click', async event => {
      event.preventDefault();
      event.stopPropagation();
      const systemRoll = () => GURPS.handleRoll({ ...eventLike(event), currentTarget: button }, app.actor, {});
      if (event.altKey) return systemRoll();

      const otf = button.dataset.otf ?? '';
      const row = button.closest('.acp-mode-row');
      const defense = !row ? 'dodge' : button.closest('.ms-attack-parry') ? 'parry' : 'block';
      const shown = button.querySelector('.ms-btn-level, .ms-btn-text')?.textContent?.trim();
      try {
        await openDefenseDialog({
          actor: app.actor,
          defense,
          weapon: row?.closest('.acp-attack-group')?.dataset.acpGroup ?? '',
          mode: row?.dataset.acpAction ?? '',
          // The DB button shows only the bonus: Dodge's own value comes from the character.
          level: defense === 'dodge' ? (app.actor?.system?.currentdodge ?? shown) : shown,
          otf,
          // A mode whose parry is a plain roll against a number: the dialog adds Parry's Effect Modifiers.
          effectsOtf: row?.dataset.acpPlainParry ? 'Parry' : null,
          roll: systemRoll,
        });
      } catch (err) {
        console.error(`${MODULE_ID} | Defense dialog failed`, err);
        ui.notifications?.error(game.i18n.localize('ACP.errors.defenseDialog'));
      }
    });
  }
}

/** Senses on the Modern sheet (secondary stats). Fright Check is a Will roll: it counts as an attribute. */
const SENSES = ['Vision', 'Hearing', 'Taste/Smell', 'Touch'];

/** Header rolls: attributes and senses, Basic Thrust/Swing, plain Parry (Alt+click: the system's way). */
function wireStatButtons(app, html) {
  const element = html[0] ?? html;
  const actor = app.actor;

  /** Replace the system's click on `el` by `open`, keeping Alt+click for the system's roll. */
  const takeOver = (el, open, { skip } = {}) => {
    $(el).off('click'); // remove the system's direct roll (bound with jQuery in activateListeners)
    el.addEventListener('click', async event => {
      event.stopPropagation(); // keeps the sheet's delegated roll handler out of it
      if (skip?.(event)) return; // e.g. an attribute badge being edited: leave the click to its input
      event.preventDefault();
      // The dialog may ask for a blind roll (only the GM sees it).
      const systemRoll = ({ blind } = {}) =>
        blind && el.dataset.otf
          ? rollOtf(el.dataset.otf, actor, event, true)
          : GURPS.handleRoll({ ...eventLike(event), currentTarget: el }, actor, {});
      if (event.altKey) return systemRoll();
      try {
        await open(event, systemRoll);
      } catch (err) {
        console.error(`${MODULE_ID} | Dialog failed`, err);
        ui.notifications?.error(game.i18n.localize('ACP.errors.dialog'));
      }
    });
  };
  const levelOf = el => el.querySelector('.ms-btn-level, .ms-attr-value')?.textContent?.trim();
  const labelOf = el => el.closest('.ms-stat')?.querySelector('.ms-stat-label')?.textContent?.trim();

  if (game.settings.get(MODULE_ID, SETTING_SKILL_DIALOG)) {
    // Attributes. While a badge is being edited (pen button), clicks stay with the input.
    element.querySelectorAll?.('.ms-attr-badge.rollable[data-otf]').forEach(badge => {
      takeOver(badge, (event, roll) => openSkillDialog({
        kind: 'attribute',
        name: game.i18n.localize(`GURPS.attributes${badge.dataset.attr ?? badge.dataset.otf}`),
        level: levelOf(badge),
        roll,
        actor,
        otf: badge.dataset.otf,
        blind: !!(event.ctrlKey || event.metaKey),
      }), { skip: event => badge.classList.contains('editing') || event.target.closest('input') });
    });
    // Self-control rolls in the traits table ("CR:12 Bad Temper"): like an attribute roll, no time spent.
    element.querySelectorAll?.('.ms-traits-row .ms-col-otf .ms-use-button[data-otf]').forEach(button => {
      let action;
      try {
        action = GURPS.parselink(button.dataset.otf)?.action;
      } catch {
        return;
      }
      if (action?.type !== 'controlroll') return;
      const traitName = button.closest('.ms-traits-row')?.querySelector('.ms-col-name-text')?.textContent?.trim();
      takeOver(button, (event, roll) => openSkillDialog({
        kind: 'control',
        name: action.desc || traitName || 'CR',
        level: action.target,
        roll,
        actor,
        otf: button.dataset.otf,
        blind: !!(event.ctrlKey || event.metaKey),
      }));
    });
    // Senses and Fright Check.
    for (const otf of [...SENSES, 'Fright Check']) {
      element.querySelectorAll?.(`.ms-secondary-stats .ms-use-button[data-otf="${otf}"]`).forEach(button => {
        takeOver(button, (event, roll) => openSkillDialog({
          kind: SENSES.includes(otf) ? 'sense' : 'attribute',
          name: labelOf(button) ?? otf,
          level: levelOf(button),
          roll,
          actor,
          otf,
          // Senses are blind by default (setting): the GM sees what the character notices.
          blind:
            !!(event.ctrlKey || event.metaKey) ||
            (SENSES.includes(otf) && game.settings.get(MODULE_ID, SETTING_BLIND_SENSES)),
        }));
      });
    }
  }

  if (game.settings.get(MODULE_ID, SETTING_ATTACK_DIALOG)) {
    // Basic Thrust / Swing: found by the input next to them (both buttons can read the same, e.g. 1d-2).
    for (const which of ['thrust', 'swing']) {
      element.querySelectorAll?.(`.ms-secondary-stats input[name="system.${which}"]`).forEach(input => {
        const button = input.closest('.ms-stat')?.querySelector('.ms-use-button');
        if (!button) return;
        takeOver(button, event => openDamageDialog({
          actor,
          which,
          formula: actor?.system?.[which] ?? String(button.dataset.otf ?? '').replace(/\s*dmg\s*$/i, ''),
          event,
        }));
      });
    }
  }

  if (game.settings.get(MODULE_ID, SETTING_DEFENSE_DIALOG)) {
    // The combat box's plain Parry (best parry, no weapon named).
    element.querySelectorAll?.('.ms-secondary-stats .ms-use-button[data-otf="Parry"]').forEach(button => {
      takeOver(button, (_event, roll) => openDefenseDialog({
        actor,
        defense: 'parry',
        level: levelOf(button),
        otf: 'Parry',
        roll,
      }));
    });
  }
}

/** Wire up the roll buttons, mode menus and grip buttons each time a Modern sheet renders. `html` is jQuery. */
Hooks.on('renderGurpsActorModernSheet', (app, html) => {
  if (!isEnabled()) return;
  wireSkillButtons(app, html);
  wireDefenseButtons(app, html);
  wireStatButtons(app, html);
  // The Modern sheet has one combat area (its Combat tab); the NPC/mini sheet (a Modern sheet too,
  // so this hook runs for it) has one per attack table. Everything below works on the whole sheet.
  const root = html[0] ?? html.get?.(0);
  if (!root?.querySelector?.('.acp-combat')) return;
  const actorId = app.actor?.id ?? 'unknown';
  const sectionOf = el => el.closest('.ms-section')?.dataset.section ?? '';

  /** Switch a weapon to action + grip and remember the choice. */
  const choose = (groupEl, action, twoHanded) => {
    const row = findRow(groupEl, action, twoHanded);
    if (!row) return;
    showRow(groupEl, row);
    saveChoice(actorId, sectionOf(groupEl), groupEl.dataset.acpGroup, {
      action: row.dataset.acpAction,
      twoHanded: isTwoHandedRow(row),
    });
  };

  // Restore each weapon's last choice.
  root.querySelectorAll('.acp-attack-group').forEach(groupEl => {
    if (rowsOf(groupEl).length < 2) return;
    const saved = loadChoice(actorId, sectionOf(groupEl), groupEl.dataset.acpGroup);
    if (saved) showRow(groupEl, findRow(groupEl, saved.action, !!saved.twoHanded));
  });

  const closeAll = except => {
    root.querySelectorAll('.acp-mode-dropdown.open').forEach(d => {
      if (d !== except) d.classList.remove('open', 'acp-drop-up');
    });
  };

  // Open / close the action menu.
  root.querySelectorAll('.acp-mode-selected').forEach(toggle => {
    toggle.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      const dropdown = toggle.closest('.acp-mode-dropdown');
      closeAll(dropdown);
      const opening = !dropdown.classList.contains('open');
      dropdown.classList.toggle('open', opening);
      if (!opening) return dropdown.classList.remove('acp-drop-up');

      // Preview each action's level and damage with the grip currently in use.
      const groupEl = dropdown.closest('.acp-attack-group');
      const twoHanded = isTwoHandedRow(visibleRow(groupEl));
      dropdown.querySelectorAll('.acp-mode-option').forEach(option => {
        const row = findRow(groupEl, option.dataset.acpAction, twoHanded);
        if (!row) return;
        option.querySelector('.acp-opt-level').textContent = row.dataset.acpLevel ?? '';
        option.querySelector('.acp-opt-damage').textContent = row.dataset.acpDamage ?? '';
      });

      // Open upwards if the menu would run past the bottom of the sheet's scroll area.
      const menu = dropdown.querySelector('.acp-mode-options');
      const scroller = dropdown.closest('.ms-body, .ms-npc-body') ?? document.body;
      const bottomLimit = scroller.getBoundingClientRect().bottom;
      dropdown.classList.toggle('acp-drop-up', menu.getBoundingClientRect().bottom > bottomLimit);
    });
  });

  // Choose an action, keeping the current grip when the action has it.
  root.querySelectorAll('.acp-mode-option').forEach(option => {
    option.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      const groupEl = option.closest('.acp-attack-group');
      closeAll();
      choose(groupEl, option.dataset.acpAction, isTwoHandedRow(visibleRow(groupEl)));
    });
  });

  // Two-hands button: switch grip for the current action.
  root.querySelectorAll('.acp-grip-toggle:not(.acp-dg-toggle)').forEach(button => {
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      const groupEl = button.closest('.acp-attack-group');
      const row = button.closest('.acp-mode-row');
      closeAll();
      choose(groupEl, row.dataset.acpAction, !isTwoHandedRow(row));
    });
  });

  // Defensive Grip button: on/off per weapon, saved on the character (owners only).
  root.querySelectorAll('.acp-dg-toggle').forEach(button => {
    const actor = app.actor;
    const weapon = button.closest('.acp-attack-group')?.dataset.acpGroup ?? '';
    const show = on => {
      button.classList.toggle('active', on);
      button.title = game.i18n.localize(on ? 'ACP.grip.defensiveOn' : 'ACP.grip.defensiveOff');
    };
    show(hasDefensiveGrip(actor, weapon));
    if (!actor?.isOwner) button.classList.add('acp-disabled');
    button.addEventListener('click', async event => {
      event.preventDefault();
      event.stopPropagation();
      closeAll();
      if (!actor?.isOwner) return;
      const on = !hasDefensiveGrip(actor, weapon);
      show(on);
      try {
        await setDefensiveGrip(actor, weapon, on);
      } catch (err) {
        console.error(`${MODULE_ID} | Could not change Defensive Grip`, err);
        show(!on);
      }
    });
  });

  // Attack roll button: open the modifier dialog instead of rolling straight away.
  // Alt+click (or the setting turned off) rolls the system's usual way, bucket included.
  if (game.settings.get(MODULE_ID, SETTING_ATTACK_DIALOG)) {
    root.querySelectorAll('.acp-mode-row .ms-attack-name > .ms-use-button').forEach(button => {
      $(button).off('click'); // remove the system's direct roll (bound with jQuery in activateListeners)
      button.addEventListener('click', async event => {
        event.preventDefault();
        event.stopPropagation();
                // Awaiting GURPS.handleRoll lasts through the roll (and its confirmation), so the bucket can be restored.
        const systemRoll = () => GURPS.handleRoll({ ...eventLike(event), currentTarget: button }, app.actor, {});
        if (event.altKey) return systemRoll();

        const row = button.closest('.acp-mode-row');
        const groupEl = button.closest('.acp-attack-group');
        const damageOtf = row.querySelector('.ms-attack-damage .ms-use-button')?.dataset.otf;
        try {
          await openAttackDialog({
            actor: app.actor,
            section: sectionOf(groupEl),
            weapon: groupEl.dataset.acpGroup,
            mode: row.dataset.acpAction,
            twoHanded: isTwoHandedRow(row),
            // For Defensive Grip: used two-handed (this grip, or a weapon that needs both hands).
            twoHandedWeapon: isTwoHandedRow(row) || TWO_HANDED_ST.test(row.dataset.acpSt ?? ''),
            level: row.dataset.acpLevel,
            attackKey: row.dataset.acpKey,
            attackOtf: button.dataset.otf,
            acc: row.dataset.acpAcc,
            damageText: row.dataset.acpDamage,
            damageOtf,
            attackRoll: systemRoll,
            damageRoll: damageOtf ? () => rollDamageOtf(damageOtf, app.actor, event) : null,
          });
        } catch (err) {
          console.error(`${MODULE_ID} | Attack dialog failed`, err);
          ui.notifications?.error(game.i18n.localize('ACP.errors.attackDialog'));
        }
      });
    });

    // Damage button: the damage dialog, the weapon's dice and damage type fixed (like a damage
    // link in chat); its modifiers are picked there. Alt+click rolls the system's usual way.
    root.querySelectorAll('.acp-mode-row .ms-attack-damage .ms-use-button[data-otf]').forEach(button => {
      $(button).off('click'); // remove the system's direct roll (bound with jQuery in activateListeners)
      button.addEventListener('click', async event => {
        event.preventDefault();
        event.stopPropagation();
        const systemRoll = () => GURPS.handleRoll({ ...eventLike(event), currentTarget: button }, app.actor, {});
        if (event.altKey) return systemRoll();

        const row = button.closest('.acp-mode-row');
        const weapon = button.closest('.acp-attack-group')?.dataset.acpGroup ?? '';
        const mode = row?.dataset.acpAction ?? '';
        // "2d+1 cut", "sw+2 cut": the dice, then the damage type. Anything else ("spec."): the usual roll.
        const text = String(row?.dataset.acpDamage ?? '').trim();
        const resolved = resolveDamage(text, app.actor);
        if (!resolved) return systemRoll();
        const formula = text.slice(0, text.length - resolved.rest.length).trim();
        const type = resolved.rest.trim();
        try {
          await openDamageDialog({
            actor: app.actor,
            formula,
            event,
            fixed: {
              name: mode ? `${weapon} (${mode})` : weapon,
              type: type && type !== 'dmg' ? type : '',
              roll: () => rollDamageOtf(button.dataset.otf, app.actor, event),
            },
          });
        } catch (err) {
          console.error(`${MODULE_ID} | Damage dialog failed`, err);
          ui.notifications?.error(game.i18n.localize('ACP.errors.dialog'));
        }
      });
    });
  }

  // Click anywhere else closes the menus (the sheet's content is new on each render: no listeners pile up).
  root.addEventListener('click', event => {
    if (!event.target.closest?.('.acp-mode-dropdown')) closeAll();
  });
});
