/**
 * OTF links in chat open the same roll dialogs as the sheet, for the selected character.
 * Alt+click and links not handled here keep the system's behavior.
 */

import { openAttackDialog } from './attack-dialog.js';
import { openDamageDialog } from './damage-dialog.js';
import { openDefenseDialog } from './defense-dialog.js';
import { openSkillDialog } from './skill-dialog.js';
import { eventLike, rollDamageOtf } from './roll-utils.js';

import { MODULE_ID } from './ids.js';
export const SETTING_CHAT_OTF = 'chatOtf';

/** Action types opened in a dialog, and the module setting each one follows. */
const HANDLED = {
  attribute: null, // skill or defense dialog, depending on the attribute
  'skill-spell': 'skillDialog',
  controlroll: 'skillDialog',
  attack: 'attackDialog',
  'weapon-parry': 'defenseDialog',
  'weapon-block': 'defenseDialog',
  damage: 'attackDialog',
  deriveddamage: 'attackDialog',
  attackdamage: 'attackDialog',
};

const SENSE_PATHS = ['vision', 'hearing', 'tastesmell', 'touch'];
const DEFENSE_PATHS = { currentdodge: 'dodge', equippedparry: 'parry', equippedblock: 'block' };

const setting = key => {
  try {
    return !!game.settings.get(MODULE_ID, key);
  } catch {
    return false;
  }
};

/** Base64 (as the system stores a link's action) -> text. */
const atou = b64 => decodeURIComponent(escape(atob(b64)));

/** The action behind a chat link, as the system's own click would read it. */
function readAction(link) {
  try {
    if (link.dataset.action) return JSON.parse(atou(link.dataset.action));
    return GURPS.parselink(link.innerText)?.action ?? (link.dataset.otf ? GURPS.parselink(link.dataset.otf)?.action : null);
  } catch {
    return null;
  }
}

/** Who rolls: the system's last actor, or the link's own actor (an OTF made from a sheet), as the system decides. */
function rollingActor(action) {
  let actor = GURPS.LastActor ?? null;
  if (action.sourceId) {
    const original = game.actors.get(action.sourceId);
    if (original && (!actor || actor.id === original.id)) actor = original;
  }
  return actor;
}

/** The level the system would roll a link against, or null (computed quietly). */
function levelOf(action, actor) {
  try {
    // The actor is already chosen (rollingActor); calcActionLevel refuses links that carry their own.
    const level = GURPS.calcActionLevel?.({ ...action, sourceId: undefined }, actor);
    return Number.isFinite(level) && level > 0 ? level : null;
  } catch {
    return null;
  }
}

/** "Sk:Stealth | DX-5": the option with the best level, as its own link; null if none usable. */
function bestOption(action, actor) {
  let best = null;
  for (let option = action; option; option = option.next) {
    if (!['attribute', 'skill-spell'].includes(option.type)) return null;
    const single = { ...option, next: undefined, overridetxt: action.overridetxt ?? option.overridetxt };
    const level = levelOf(single, actor);
    if (level !== null && (!best || level > best.level)) best = { action: single, level };
  }
  return best;
}

const modOf = action => {
  const n = parseInt(action.mod, 10);
  return Number.isFinite(n) ? n : 0;
};
const cleanName = name => String(name ?? '').replace(/\[.*?\]/g, '').trim();
const quoted = (name, mode) => {
  const text = mode ? `${name} (${mode})` : name;
  return text.includes('"') ? `'${text.replace(/'/g, "\\'")}'` : `"${text}"`;
};

/** Where an attack lives on the actor, e.g. "system.melee.00001" (for Weapon Master and unarmed checks). */
function findAttackKey(actor, attack, section) {
  const same = a =>
    a === attack || (a?.name === attack.name && (a?.mode ?? '') === (attack.mode ?? '') && String(a?.level) === String(attack.level));
  const walk = (list, path) => {
    for (const [key, value] of Object.entries(list ?? {})) {
      const here = `${path}.${key}`;
      if (same(value)) return here;
      const inner = walk(value?.contains, `${here}.contains`) ?? walk(value?.collapsed, `${here}.collapsed`);
      if (inner) return inner;
    }
    return null;
  };
  return walk(actor?.system?.[section], `system.${section}`);
}

/** Open the right dialog for this action. Resolves false when it can't (the system then rolls instead). */
async function openFor(clicked, actor, link, event) {
  const linkText = link.innerText?.trim() || clicked.orig;
  let action = clicked;
  let chosenLevel = null;
  // Attribute and skill links may offer options ("Sk:Stealth | DX-5"): use the one the system would.
  if (clicked.type === 'attribute' || clicked.type === 'skill-spell') {
    const best = bestOption(clicked, actor);
    if (!best) return false; // nothing usable: the system says so
    ({ action, level: chosenLevel } = best);
  }
  // A skill the character lacks, rolled at its attribute default: name it after the skill.
  const defaultFor = action !== clicked && action.type === 'attribute' && clicked.type === 'skill-spell'
    ? `${cleanName(clicked.name)} (${action.orig})`
    : null;

  const blind = !!(clicked.blindroll || event.ctrlKey || event.metaKey);
  const ev = eventLike(event);
  // The system's own roll of this link (the dialog may make it blind).
  const roll = ({ blind: asBlind } = {}) =>
    GURPS.performAction({ ...action, blindroll: !!(clicked.blindroll || asBlind) }, actor, ev);

  switch (action.type) {
    case 'attribute': {
      const path = String(action.path ?? '');
      const defense = DEFENSE_PATHS[path];
      if (defense) {
        if (!setting('defenseDialog')) return false;
        const level = chosenLevel;
        // Dodge's own modifier ("Dodge -2 ...") is shown as a row by the dialog, so its level is without it.
        const dodge = defense === 'dodge';
        return openDefenseDialog({
          actor,
          defense,
          level: dodge ? level - modOf(action) : level,
          otf: dodge ? action.orig : defense === 'parry' ? 'Parry' : 'Block',
          roll,
        }).then(() => true);
      }
      if (!setting('skillDialog')) return false;
      const level = chosenLevel;
      const sense = SENSE_PATHS.includes(path);
      const attr = path.match(/^attributes\.(\w+)\./)?.[1];
      const key = attr ? `GURPS.attributes${attr}` : null;
      const name =
        defaultFor ?? (key && game.i18n.has?.(key) ? game.i18n.localize(key) : action.attribute || action.name || linkText);
      return openSkillDialog({
        kind: sense ? 'sense' : 'attribute',
        name,
        level,
        roll,
        actor,
        otf: action.orig,
        blind: blind || (sense && setting('blindSenses')),
      }).then(() => true);
    }

    case 'skill-spell': {
      if (!setting('skillDialog')) return false;
      const level = chosenLevel;
      const found = action.target ? null : GURPS.findSkillSpell(actor.system, action.name, !!action.isSkillOnly, !!action.isSpellOnly);
      const isSpell = !!action.isSpellOnly || (!!found && ('college' in found || found.type === 'SPELL'));
      return openSkillDialog({
        kind: isSpell ? 'spell' : 'skill',
        name: cleanName(found?.name ?? action.name),
        level,
        roll,
        actor,
        otf: action.orig,
        blind,
      }).then(() => true);
    }

    case 'controlroll':
      return openSkillDialog({
        kind: 'control',
        name: action.desc || 'CR',
        level: action.target,
        roll,
        actor,
        otf: action.orig,
        blind,
      }).then(() => true);

    case 'attack': {
      const attack = GURPS.findAttack(actor.system, action.name, !!action.isMelee, !!action.isRanged);
      if (!attack || !parseInt(attack.level, 10)) return false;
      let section = action.isRanged && !action.isMelee ? 'ranged' : 'melee';
      let attackKey = findAttackKey(actor, attack, section);
      if (!attackKey && !action.isMelee && !action.isRanged) {
        section = 'ranged';
        attackKey = findAttackKey(actor, attack, section);
      }
      const weapon = cleanName(attack.name ?? attack.item?.name);
      const name = quoted(weapon, attack.mode);
      const damageOtf = attack.damage ? `D:${name}` : null;
      return openAttackDialog({
        actor,
        section,
        weapon,
        mode: attack.mode ?? '',
        twoHanded: /two[\s-]?hand|\b2h\b/i.test(attack.mode ?? ''),
        twoHandedWeapon: /two[\s-]?hand|\b2h\b/i.test(attack.mode ?? '') || /[†‡]/.test(String(attack.st ?? '')),
        level: parseInt(attack.level, 10) + modOf(action),
        attackKey,
        attackOtf: `${section === 'ranged' ? 'R' : 'M'}:${name}`,
        acc: attack.acc,
        damageText: attack.damage,
        damageOtf,
        attackRoll: roll,
        damageRoll: damageOtf ? () => rollDamageOtf(damageOtf, actor, event) : null,
      }).then(() => true);
    }

    case 'weapon-parry':
    case 'weapon-block': {
      const defense = action.type === 'weapon-parry' ? 'parry' : 'block';
      const attack = GURPS.findAttack(actor.system, action.name, !!action.isMelee, false);
      const value = String(attack?.[defense] ?? '');
      const base = parseInt(value, 10);
      if (!attack || !base) return false;
      const fencing = /\d\s*F(?![a-z])/i.test(value) ? 'F' : '';
      return openDefenseDialog({
        actor,
        defense,
        weapon: cleanName(attack.name),
        mode: attack.mode ?? '',
        level: `${base + modOf(action)}${fencing}`,
        otf: `${defense === 'parry' ? 'P' : 'B'}:${quoted(cleanName(attack.name), attack.mode)}`,
        roll,
      }).then(() => true);
    }

    case 'damage':
    case 'deriveddamage':
    case 'attackdamage': {
      if (action.accumulate) return false; // "+2d cr": adds to the accumulator, nothing to roll
      let formula;
      let type;
      if (action.type === 'attackdamage') {
        const attack = GURPS.findAttack(actor.system, action.name, !!action.isMelee, !!action.isRanged);
        if (!attack?.damage) return false;
        const [dice, ...rest] = String(attack.damage).trim().split(/\s+/);
        formula = dice;
        type = rest.join(' ');
      } else if (action.type === 'deriveddamage') {
        formula = `${action.derivedformula}${action.formula ?? ''}`;
        type = [action.damagetype, action.extdamagetype].filter(Boolean).join(' ');
      } else {
        formula = action.formula;
        type = [action.damagetype, action.extdamagetype].filter(Boolean).join(' ');
      }
      return openDamageDialog({
        actor,
        formula,
        event,
        fixed: { name: linkText, type: type && type !== 'dmg' ? type : '', roll: () => roll({ blind }) },
      }).then(() => true);
    }
  }
  return false;
}

async function onChatLinkClick(event) {
  if (event.button !== 0 || event.altKey) return; // Alt+click: the system's roll
  const link = event.target?.closest?.('.gurpslink');
  if (!link || !link.closest('.chat-message, .message, #chat-log, .chat-log, .chat-popout')) return;
  if (!setting(SETTING_CHAT_OTF) || !setting('enabled')) return;

  const action = readAction(link);
  if (!action || !(action.type in HANDLED)) return;
  // Follow-on rolls ("2d cut, 1d burn", "... then ...") stay with the system; attribute and skill
  // options ("Sk:Stealth | DX-5") are handled here.
  if (action.next && !['attribute', 'skill-spell'].includes(action.type)) return;
  const needs = HANDLED[action.type];
  if (needs && !setting(needs)) return;
  const actor = rollingActor(action);
  if (!actor) return; // the system says "select a character"

  // From here on this module handles the click.
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();

  try {
    const opened = await openFor(action, actor, link, event);
    if (!opened) await GURPS.performAction(action, actor, eventLike(event));
  } catch (err) {
    console.error(`${MODULE_ID} | Chat OTF dialog failed`, err);
    ui.notifications?.error(game.i18n.localize('ACP.errors.dialog'));
  }
}

/* -------------------------------------------- */
/*  OTF messages in the card style              */
/* -------------------------------------------- */

/** What a link rolls: its icon and the card title for a message with just this link. */
function linkKind(action) {
  switch (action?.type) {
    case 'attribute': {
      const path = String(action.path ?? '');
      if (DEFENSE_PATHS[path]) return { icon: 'fa-shield-halved', title: 'ACP.otfCard.defense' };
      if (SENSE_PATHS.includes(path)) return { icon: 'fa-eye', title: 'ACP.otfCard.sense' };
      return { icon: 'fa-user', title: 'ACP.otfCard.attribute' };
    }
    case 'skill-spell':
      return action.isSpellOnly
        ? { icon: 'fa-hat-wizard', title: 'ACP.otfCard.spell' }
        : { icon: 'fa-graduation-cap', title: 'ACP.otfCard.skill' };
    case 'controlroll':
      return { icon: 'fa-scale-balanced', title: 'ACP.otfCard.control' };
    case 'attack':
      return { icon: 'fa-hand-fist', title: 'ACP.otfCard.attack' };
    case 'weapon-parry':
    case 'weapon-block':
      return { icon: 'fa-shield-halved', title: 'ACP.otfCard.defense' };
    case 'damage':
    case 'deriveddamage':
    case 'attackdamage':
      return { icon: 'fa-burst', title: 'ACP.otfCard.damage' };
    default:
      return { icon: 'fa-dice', title: 'ACP.otfCard.title' };
  }
}

/** Chat messages with OTF links are shown as cards with roll buttons (display only). */
function styleOtfMessage(message, html) {
  if (!setting(SETTING_CHAT_OTF) || !setting('enabled')) return;
  if (message.rolls?.length) return; // a roll's result, not a request
  const element = html instanceof HTMLElement ? html : html?.[0];
  const content = element?.querySelector?.('.message-content');
  if (!content || content.querySelector('.acp-card, .acp-otf-card')) return;
  const links = [...content.querySelectorAll('.gurpslink')];
  if (!links.length || links.length > 12 || content.textContent.length > 600) return; // long texts (help, notes) stay as they are

  const actions = links.map(readAction);
  let blind = false;
  links.forEach((link, i) => {
    const kind = linkKind(actions[i]);
    link.classList.add('acp-otf-link');
    const icon = document.createElement('i');
    icon.className = `fa-solid ${kind.icon}`;
    link.prepend(icon);
    if (actions[i]?.blindroll) {
      blind = true;
      const eye = document.createElement('i');
      eye.className = 'fa-solid fa-eye-slash acp-otf-blind';
      eye.title = game.i18n.localize('GURPS.blindRoll');
      link.append(eye);
    }
  });

  // Only links (and separators) in the message: one button per line.
  const textOutside = [...content.childNodes]
    .filter(node => !(node.nodeType === Node.ELEMENT_NODE && node.classList.contains('gurpslink')))
    .map(node => node.textContent)
    .join('')
    .replace(/[\s,;|&]+/g, '');

  const card = document.createElement('div');
  card.className = 'acp-card acp-otf-card';
  const kinds = new Set(actions.map(a => linkKind(a).title));
  const title = kinds.size === 1 ? [...kinds][0] : 'ACP.otfCard.title';
  card.innerHTML = `
    <header class='acp-card-title'>
      <h3>${foundry.utils.escapeHTML?.(game.i18n.localize(title)) ?? game.i18n.localize(title)}</h3>
      ${blind ? `<span class='acp-card-mode'><i class='fa-solid fa-eye-slash'></i> ${game.i18n.localize('GURPS.blindRoll')}</span>` : ''}
    </header>
    <div class='acp-otf-body${textOutside ? '' : ' acp-otf-only'}'></div>
    <div class='acp-card-explain'>${game.i18n.localize('ACP.otfCard.hint')}</div>`;
  // Move (not copy) the original nodes, so the system's listeners on the links stay attached.
  const body = card.querySelector('.acp-otf-body');
  while (content.firstChild) body.appendChild(content.firstChild);
  if (!textOutside) {
    // Drop the separators between the buttons.
    [...body.childNodes].forEach(node => {
      if (node.nodeType === Node.TEXT_NODE) node.remove();
    });
  }
  content.appendChild(card);
}

/** Listen (before the system's own link handlers) for left clicks on OTF links in chat. */
export function registerChatOtfHooks() {
  document.addEventListener('click', onChatLinkClick, true);
  Hooks.on('renderChatMessageHTML', (message, html) => {
    try {
      styleOtfMessage(message, html);
    } catch (err) {
      console.warn(`${MODULE_ID} | Could not restyle an OTF message`, err);
    }
  });
}
