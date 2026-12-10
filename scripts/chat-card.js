/**
 * Strike chat card: the attack roll and (on a hit) its damage in one message. The system's own
 * messages are held back and rebuilt into it; the damage part keeps the system's flags and
 * drag/Apply markup.
 */

import { rollDamageOtf, withOnlyModifiers } from './roll-utils.js';
import { rollCriticalTable } from './critical-tables.js';

import { MODULE_ID, moduleFlags } from './ids.js';
const CARD_TEMPLATE = `modules/${MODULE_ID}/templates/chat-card.hbs`;

const renderTpl = (path, data) =>
  (foundry.applications?.handlebars?.renderTemplate ?? globalThis.renderTemplate)(path, data);

const timeout = ms => new Promise(resolve => {
  setTimeout(() => resolve(false), ms);
});
const signed = n => (n >= 0 ? `+${n}` : `${n}`);

/** A roll from a message's data, in whatever shape it arrives (Roll, JSON string, plain data). */
function toRoll(value) {
  try {
    if (!value) return null;
    if (value instanceof Roll) return value;
    if (typeof value === 'string') return Roll.fromJSON(value);
    if (typeof value === 'object') return Roll.fromData(value);
  } catch (err) {
    console.warn(`${MODULE_ID} | Could not read roll`, err);
  }
  return null;
}

async function tooltipOf(roll) {
  try {
    return roll ? await roll.getTooltip() : '';
  } catch {
    return '';
  }
}

/** "+4 to hit (Telegraphic Attack) #maneuver *Max:9" -> chip { label, value } */
function chip(mod, desc) {
  const n = parseInt(String(mod).replace(/[‒-―−]/g, '-'), 10) || 0;
  const label = String(desc ?? '')
    .replace(/\*\s*(Max|Costs?)\s*:?\s*[^\s]+/gi, '')
    .replace(/#\S+/g, '')
    .replace(/^to hit\s*/i, '')
    .replace(/^to (defen[cs]e|dodge|parry|block)(\/(parry|block))?\s*/i, '')
    .replace(/^damage\s*/i, '')
    .replace(/^\((.*)\)$/, '$1')
    .trim();
  return { label: label || desc || '', value: signed(n), cls: n < 0 ? 'neg' : n > 0 ? 'pos' : '' };
}

function tokenName(tokenId) {
  if (!tokenId) return null;
  return canvas?.tokens?.get(tokenId)?.name ?? null;
}

/* -------------------------------------------- */

/** A skill, spell, attribute, sense or defense roll (not an attack): Success / Failure, no target line. */
const isCheck = info => ['skill', 'spell', 'attribute', 'sense', 'control', 'defense'].includes(info.kind);

function cardTitle(info) {
  if (info.kind === 'defense') return info.title ?? info.weapon;
  const key = info.kind === 'skill' ? 'ACP.card.skillRoll'
    : info.kind === 'spell' ? 'ACP.card.spellRoll'
    : info.kind === 'attribute' ? 'ACP.card.attributeRoll'
    : info.kind === 'sense' ? 'ACP.card.senseRoll'
    : info.kind === 'control' ? 'ACP.card.controlRoll'
    : info.section === 'ranged' ? 'ACP.card.rangedStrike'
    : 'ACP.card.meleeStrike';
  return game.i18n.format(key, { weapon: info.weapon });
}

/** Build the card's attack part from the system's roll data (GURPS.lastTargetedRoll). */
async function attackPart(info, rollData, attackSource) {
  const roll = toRoll(attackSource?.rolls?.[0]);
  const hit = !rollData.failure;
  // Attacks say Hit / Miss; skill and spell rolls say Success / Failure.
  const words = isCheck(info)
    ? { critHit: 'ACP.card.critSuccess', critMiss: 'ACP.card.critFailure', hit: 'ACP.card.success', miss: 'ACP.card.failure' }
    : { critHit: 'ACP.card.critHit', critMiss: 'ACP.card.critMiss', hit: 'ACP.card.hit', miss: 'ACP.card.miss' };
  let result;
  if (rollData.isCritSuccess) result = { label: game.i18n.localize(words.critHit), cls: 'crit-hit' };
  else if (rollData.isCritFailure) result = { label: game.i18n.localize(words.critMiss), cls: 'crit-miss' };
  else if (hit) result = { label: game.i18n.localize(words.hit), cls: 'hit' };
  else result = { label: game.i18n.localize(words.miss), cls: 'miss' };
  result.margin = Math.abs(Number(rollData.margin) || 0);
  result.autoFail = !!rollData.seventeen && !rollData.isCritFailure;

  const baseLabel = {
    defense: 'ACP.card.baseDefense',
    attribute: 'ACP.card.baseAttribute',
    sense: 'ACP.card.baseSense',
    control: 'ACP.card.baseControl',
  }[info.kind] ?? 'ACP.card.base';
  const chips = [{ label: game.i18n.localize(baseLabel), value: String(rollData.origtarget ?? info.level), cls: 'base' }];
  for (const m of rollData.targetmods ?? []) chips.push(chip(m.mod ?? m.modint, m.desc));

  return {
    result,
    chips,
    formula: `3d6 ≤ ${rollData.finaltarget}`,
    tooltip: await tooltipOf(roll),
    total: rollData.rtotal ?? roll?.total ?? '?',
    totalCls: result.cls,
  };
}

/** Build the card's damage part from the system's damage message data. */
async function damagePart(damageSource) {
  const transfer = damageSource?.flags?.gurps?.transfer;
  const payload = transfer?.payload ?? [];
  if (!payload.length) return null;

  // Damage modifiers as the system listed them in its own message.
  const doc = new DOMParser().parseFromString(damageSource.content ?? '', 'text/html');
  const chips = [...doc.querySelectorAll('.modifier-list li')].map(li => {
    const text = li.textContent.trim();
    const m = text.match(/^([+\-−]?\d+)\s*(.*)$/);
    return m ? chip(m[1], m[2]) : { label: text, value: '', cls: '' };
  });

  const entries = [];
  for (const entry of payload) {
    const type = entry.damageType && entry.damageType !== 'dmg' ? entry.damageType : '';
    const divisor = entry.armorDivisor && Number(entry.armorDivisor) !== 1 ? `(${entry.armorDivisor})` : '';
    const ext = entry.damageModifier ?? '';
    entries.push({
      formula: [`${entry.dice ?? ''}${divisor}`, type, ext].filter(Boolean).join(' '),
      tooltip: await tooltipOf(toRoll(entry.roll)),
      total: entry.damage,
      type: [type, ext].filter(Boolean).join(' '),
      target: entry.target,
      explain: [entry.explainLineOne, entry.explainLineTwo].filter(Boolean),
      isB378: !!entry.isB378,
    });
  }

  return {
    chips,
    entries,
    multi: entries.length > 1,
    location: payload[0]?.hitlocation ?? null,
    userTarget: tokenName(transfer?.userTarget),
  };
}

/* -------------------------------------------- */
/*  Critical hits and misses                    */
/* -------------------------------------------- */

/** A hit to the head: aimed there (a hit-location modifier) or landed there (the damage's location). */
function isHeadHit(rollData, location) {
  const head = /\b(skull|face|eyes?|brain)\b/i;
  if (location && head.test(location)) return true;
  return (rollData.targetmods ?? []).some(m => head.test(String(m.desc ?? '')));
}

/** A made-up miss for a feint that hit (3d6 above the target, not a crit, B348), or null. */
async function feintMask(rollData) {
  const target = Number(rollData?.finaltarget);
  if (!Number.isFinite(target)) return null;
  const plainMiss = t => t > target && t <= 17 && !(t === 17 && target <= 15) && t - target < 10;
  const combos = [];
  for (let a = 1; a <= 6; a++)
    for (let b = 1; b <= 6; b++) for (let c = 1; c <= 6; c++) if (plainMiss(a + b + c)) combos.push([a, b, c]);
  if (!combos.length) return null;
  const dice = combos[Math.floor(Math.random() * combos.length)];
  const data = (await new Roll('3d6').evaluate()).toJSON();
  data.terms[0].results = dice.map(result => ({ result, active: true }));
  data.total = dice[0] + dice[1] + dice[2];
  const roll = Roll.fromData(data);
  return { roll: data, total: data.total, margin: data.total - target, tooltip: await roll.getTooltip() };
}

/** The critical table for a strike (head blow for skull/face/eye, unarmed miss), or null. */
async function criticalPart(info, rollData, location) {
  if (isCheck(info)) return null;
  if (rollData.isCritSuccess) return rollCriticalTable(isHeadHit(rollData, location) ? 'head' : 'hit', tooltipOf);
  if (rollData.isCritFailure) return rollCriticalTable(info.unarmed ? 'unarmed' : 'miss', tooltipOf);
  return null;
}

/* -------------------------------------------- */

/** Hold back the system's attack/damage messages and post them as one strike card. info: { weapon, mode, twoHanded, section, level } */
export function createStrikeCard(info) {
  let attack = null;
  let damage = null;
  let expectDamage = false;
  let rollData = null;
  let pendingDamage = null;
  let onAttack;
  let onDamage;
  const attackCaptured = new Promise(resolve => {
    onAttack = resolve;
  });
  const damageCaptured = new Promise(resolve => {
    onDamage = resolve;
  });
  const targetToken = game.user.targets?.first?.() ?? [...(game.user.targets ?? [])][0] ?? null;

  const hookId = Hooks.on('preCreateChatMessage', (doc, _data, options, userId) => {
    if (userId && userId !== game.user.id) return;
    const content = doc.content ?? '';
    const isDamage = content.includes('damage-chat-message');

    if (!attack && !isDamage && doc.rolls?.length) {
      attack = { source: doc.toObject(), options: { ...options } };
      onAttack(true);
      return false;
    }
    if (expectDamage && attack && !damage && isDamage) {
      damage = { source: doc.toObject(), options: { ...options } };
      onDamage(true);
      return false;
    }
  });

  return {
    /** Wait until the attack message has been held back (it is created just after the roll resolves). */
    waitForAttack: () => Promise.race([attackCaptured, timeout(2000)]),
    /** Remember the system's result for the attack roll that was just made. */
    setRollData: data => {
      rollData = data ? foundry.utils.deepClone(data) : null;
    },
    expectDamage: () => {
      expectDamage = true;
    },
    /** Damage was not rolled: give the card a "Roll damage" button. @param {{otf:string, mods:object[]}} pending */
    setPendingDamage: pending => {
      pendingDamage = pending;
    },

    /** Post the card (or, if anything is missing, the system's own messages unchanged). */
    async finish() {
      if (expectDamage && !damage) await Promise.race([damageCaptured, timeout(3000)]);
      Hooks.off('preCreateChatMessage', hookId);
      if (!attack) {
        if (damage) await ChatMessage.create(damage.source, damage.options);
        return;
      }

      try {
        if (!rollData) throw new Error('no attack roll data');
        const damageData = damage ? await damagePart(damage.source) : null;
        // A critical hit or miss rolls on the GM's table for it (critical-tables.js).
        // A feint does no damage, so no Critical Hit Table for it (a critical miss is still one).
        const critical = info.feint && rollData.isCritSuccess ? null : await criticalPart(info, rollData, damageData?.location);
        const data = {
          title: cardTitle(info),
          feint: !!info.feint,
          mode: info.mode,
          twoHanded: info.twoHanded,
          defensiveGrip: !!info.defensiveGrip,
          target: isCheck(info) ? null : targetToken?.name ?? null,
          // Extra effort maneuvers used (and the FP they cost), e.g. "Heroic Charge, Giant Step (2 FP)".
          effort: info.effort?.names?.length
            ? { names: info.effort.names.join(', '), fp: game.i18n.format('ACP.attack.fpCost', { fp: info.effort.fp }) }
            : null,
          attack: await attackPart(info, rollData, attack.source),
          damageTitle: game.i18n.format('ACP.card.damage', { weapon: info.weapon }),
          crit: critical?.data ?? null,
          damage: damageData,
        };
        if (damage && !data.damage) throw new Error('unreadable damage data');
        data.pendingDamage = !damage && !!pendingDamage;

        const source = foundry.utils.deepClone(attack.source);
        delete source._id;
        source.content = await renderTpl(CARD_TEMPLATE, data);
        // Keep what is needed to re-render the card and roll its damage later.
        const { damage: _damage, pendingDamage: _pending, ...card } = data;
        source.flags = foundry.utils.mergeObject(source.flags ?? {}, {
          [MODULE_ID]: {
            card,
            pending: data.pendingDamage ? { ...pendingDamage, done: false } : null,
            // Feint: false when the roll missed anyway (shown as it was), else the miss to show instead.
            ...(info.feint ? { feintMask: rollData.failure ? false : await feintMask(rollData) } : {}),
          },
        }, { inplace: false });
        if (damage) {
          // Damage roll first: the system and other modules read rolls[0] of a damage message.
          source.rolls = [...(damage.source.rolls ?? []), ...(attack.source.rolls ?? [])];
          source.flags = foundry.utils.mergeObject(source.flags, damage.source.flags ?? {}, { inplace: false });
        }
        // The critical table roll goes last, so rolls[0] stays what it was.
        if (critical) source.rolls = [...(source.rolls ?? []), critical.roll.toJSON()];
        await ChatMessage.create(source, attack.options);
      } catch (err) {
        console.error(`${MODULE_ID} | Could not build the strike card; posting the original messages`, err);
        const original = { ...attack.source };
        delete original._id;
        await ChatMessage.create(original, attack.options);
        if (damage) {
          const dmg = { ...damage.source };
          delete dmg._id;
          await ChatMessage.create(dmg, damage.options);
        }
      }
    },
  };
}

/* -------------------------------------------- */
/*  Damage-only card (Basic Thrust / Swing)     */
/* -------------------------------------------- */

/** Post the next damage message as a damage-only card. Call, roll, then `finish()`. info: { title, mode? } */
export function createDamageCard(info) {
  const capture = captureDamageMessage();
  return {
    async finish() {
      let damage = null;
      try {
        damage = await capture.wait(3000);
      } finally {
        capture.stop();
      }
      if (!damage) return; // nothing was rolled (the system will have said why)

      try {
        const damageData = await damagePart(damage.source);
        if (!damageData) throw new Error('unreadable damage data');
        const source = foundry.utils.deepClone(damage.source);
        delete source._id;
        source.content = await renderTpl(CARD_TEMPLATE, {
          damageOnly: true,
          damageTitle: info.title,
          mode: info.mode ?? '',
          damage: damageData,
        });
        await ChatMessage.create(source, damage.options);
      } catch (err) {
        console.error(`${MODULE_ID} | Could not build the damage card; posting the original message`, err);
        const original = { ...damage.source };
        delete original._id;
        await ChatMessage.create(original, damage.options);
      }
    },
  };
}

/* -------------------------------------------- */
/*  "Roll damage" button on a card              */
/* -------------------------------------------- */

/** Hold back the next damage message the system creates, and hand its data over. */
function captureDamageMessage() {
  let onCaptured;
  const captured = new Promise(resolve => {
    onCaptured = resolve;
  });
  const hookId = Hooks.on('preCreateChatMessage', (doc, _data, options, userId) => {
    if (userId && userId !== game.user.id) return;
    if (!(doc.content ?? '').includes('damage-chat-message')) return;
    Hooks.off('preCreateChatMessage', hookId);
    onCaptured({ source: doc.toObject(), options: { ...options } });
    return false;
  });
  return {
    wait: ms => Promise.race([captured, timeout(ms)]),
    stop: () => Hooks.off('preCreateChatMessage', hookId),
  };
}

/** Roll a card's postponed damage and add it to the same message. */
async function rollPendingDamage(message, event) {
  // Cards posted under the module's old id keep their flags there (moduleFlags reads both).
  const flags = moduleFlags(message);
  const pending = flags.pending;
  if (!pending || pending.done) return;

  const actor = ChatMessage.getSpeakerActor(message.speaker);
  if (!actor) {
    ui.notifications?.warn(game.i18n.localize('ACP.card.noActor'));
    return;
  }

  const capture = captureDamageMessage();
  let damage = null;
  try {
    await withOnlyModifiers(pending.mods ?? [], () => rollDamageOtf(pending.otf, actor, event, !!message.blind));
    damage = await capture.wait(3000);
  } finally {
    capture.stop();
  }
  if (!damage) return; // nothing was rolled (the system will have said why)

  try {
    const damageData = await damagePart(damage.source);
    if (!damageData) throw new Error('unreadable damage data');
    const content = await renderTpl(CARD_TEMPLATE, { ...flags.card, damage: damageData, pendingDamage: false });
    await message.update({
      content,
      // Damage roll first: the system and other modules read rolls[0] of a damage message.
      rolls: [...(damage.source.rolls ?? []), ...(message._source.rolls ?? [])],
      'flags.gurps': damage.source.flags?.gurps ?? {},
      [`flags.${MODULE_ID}.pending.done`]: true,
    });
    // Updating a message doesn't animate its dice; show the damage dice like a new roll would.
    const roll = toRoll(damage.source.rolls?.[0]);
    if (roll && game.dice3d) game.dice3d.showForRoll(roll, game.user, true, message.whisper, message.blind);
  } catch (err) {
    console.error(`${MODULE_ID} | Could not add damage to the card; posting it separately`, err);
    const source = { ...damage.source };
    delete source._id;
    await ChatMessage.create(source, damage.options);
  }
}

/* -------------------------------------------- */
/*  Hidden roll details                         */
/* -------------------------------------------- */

const hideSetting = () => {
  try {
    return !!game.settings.get(MODULE_ID, 'hideRollDetails');
  } catch {
    return false;
  }
};

/** Outcome only for users below Observer on the roller (GM and roller see everything). */
function cannotObserve(message, { noActor = false } = {}) {
  if (game.user.isGM || message.isAuthor) return false;
  const actor = ChatMessage.getSpeakerActor(message.speaker);
  if (!actor) return noActor;
  return !actor.testUserPermission(game.user, 'OBSERVER');
}

function seesOnlyOutcome(message) {
  return hideSetting() && cannotObserve(message);
}

const isFeint = message => !!moduleFlags(message).card?.feint;

/** A feint always shows as a miss to non-Observers; a real critical miss still shows. */
function feintHiddenFrom(message) {
  return isFeint(message) && cannotObserve(message, { noActor: true });
}

const feintMaskOf = message => moduleFlags(message).feintMask;

/** Make a feint's card look like an ordinary miss (no badge; a made-up roll if it hit). */
function showAsMiss(card, mask) {
  card.querySelectorAll('.acp-card-feint').forEach(el => el.remove());
  card.querySelectorAll('.acp-card-result').forEach(result => {
    if (result.classList.contains('crit-miss')) return;
    result.textContent = game.i18n.localize('ACP.card.miss');
    result.className = 'acp-card-result miss';
  });
  card.querySelectorAll('.acp-card-crit:not(.crit-miss), .acp-card-damage, .acp-roll-damage').forEach(el => el.remove());
  if (!mask) return;
  card.querySelectorAll('.acp-card-margin').forEach(el => (el.textContent = String(mask.margin)));
  card.querySelectorAll('.acp-card-note').forEach(el => el.remove());
  const roll = [...card.querySelectorAll('.acp-card-roll')].find(el => !el.closest('.acp-card-damage, .acp-card-crit'));
  if (!roll) return;
  const total = roll.querySelector('.dice-total');
  if (total) {
    total.textContent = String(mask.total);
    total.className = 'dice-total acp-total-miss';
  }
  const tooltip = roll.querySelector('.dice-tooltip');
  if (tooltip && mask.tooltip) tooltip.outerHTML = mask.tooltip;
}

/** For a non-observer: hide the roll's details, as on any card, or when they're shown, show the masked roll. */
function disguiseFeint(card, message) {
  const mask = feintMaskOf(message);
  showAsMiss(card, mask);
  // Details shown only when the setting allows it and there's a miss to show (the real one or the mask).
  if (hideSetting() || mask == null) hideRollDetails(card);
}

const isCardMessage = message =>
  !!moduleFlags(message).card || /class=['"]acp-card(?![-\w])/.test(message?.content ?? '');

/** Leave only the outcome: result, target, critical result and damage taken. */
function hideRollDetails(card) {
  card.classList.add('acp-card-secret');
  card.querySelectorAll('.acp-card-chips, .acp-card-note').forEach(el => el.remove());
  // "Result: Hit by 3" -> "Result: Hit"
  card.querySelectorAll('.acp-card-result').forEach(result => {
    for (let node = result.nextSibling; node; ) {
      const next = node.nextSibling;
      node.remove();
      node = next;
    }
  });
  // The attack / check roll and the critical table roll.
  card.querySelectorAll('.acp-card-roll').forEach(roll => {
    if (!roll.closest('.acp-card-damage')) roll.remove();
  });
  // Damage: its total and type only.
  card
    .querySelectorAll('.acp-card-damage .dice-formula, .acp-card-damage .dice-tooltip, .acp-card-damage .acp-card-explain')
    .forEach(el => el.remove());
  card.querySelectorAll('.acp-card-damage [data-action="expandRoll"]').forEach(el => el.removeAttribute('data-action'));
}

/** Wire the "Roll damage" button on strike cards. */
export function registerChatCardHooks() {
  // Players without Observer permission on the roller see only the outcome...
  Hooks.on('renderChatMessageHTML', (message, html) => {
    const element = html instanceof HTMLElement ? html : html?.[0];
    const card = element?.querySelector?.('.acp-card:not(.acp-otf-card):not(.acp-feint-secret)');
    if (!card) return;
    try {
      if (feintHiddenFrom(message)) {
        disguiseFeint(card, message);
      } else if (seesOnlyOutcome(message)) {
        hideRollDetails(card);
      }
    } catch (err) {
      console.warn(`${MODULE_ID} | Could not hide the roll details`, err);
    }
  });
  // ...and no 3D dice (Dice So Nice), which would show the numbers.
  Hooks.on('diceSoNiceRollStart', (messageId, context) => {
    const message = messageId ? game.messages.get(messageId) : null;
    if (!message || !context || !isCardMessage(message)) return;
    if (feintHiddenFrom(message)) {
      const mask = feintMaskOf(message);
      if (hideSetting() || mask == null) context.blind = true;
      else if (mask) context.dsnRoll = Roll.fromData(mask.roll); // the missing roll's dice, not the real ones
      return;
    }
    if (seesOnlyOutcome(message)) context.blind = true;
  });

  Hooks.on('renderChatMessageHTML', (message, html) => {
    const element = html instanceof HTMLElement ? html : html?.[0];
    const button = element?.querySelector?.('.acp-roll-damage');
    if (!button) return;

    // Only someone who can change the message can add damage to it.
    const pending = moduleFlags(message).pending;
    if (!pending || pending.done || !(message.isAuthor || game.user.isGM)) {
      button.remove();
      return;
    }

    button.addEventListener('click', async event => {
      event.preventDefault();
      event.stopPropagation();
      if (button.disabled) return;
      button.disabled = true;
      try {
        await rollPendingDamage(message, event);
      } catch (err) {
        console.error(`${MODULE_ID} | Roll damage failed`, err);
        ui.notifications?.error(game.i18n.localize('ACP.errors.rollDamage'));
      } finally {
        button.disabled = false;
      }
    });
  });
}
