/**
 * Attack dialog (the Combat tab's attack button): this attack's to-hit and damage modifiers.
 * The bucket is used only if ticked; rolls without Roll Confirmation and rolls damage on a hit.
 */

import { createStrikeCard } from './chat-card.js';
import { applyDefensiveAttack } from './defensive-attack.js';
import { fillBucket, withoutRollConfirmation } from './roll-utils.js';
import { requestFeintSecretRoll } from './feint.js';
import { gripAttack, hasDefensiveGrip } from './defensive-grip.js';

import { MODULE_ID, flagUpdate, moduleFlags } from './ids.js';
const DIALOG_TEMPLATE = `modules/${MODULE_ID}/templates/attack-dialog.hbs`;
const RANGE_TEMPLATE = `modules/${MODULE_ID}/templates/attack-dialog-range.hbs`;
const EFFECTS_TEMPLATE = `modules/${MODULE_ID}/templates/attack-dialog-effects.hbs`;
const LIGHT_TEMPLATE = `modules/${MODULE_ID}/templates/attack-dialog-light.hbs`;

const renderTpl = (path, data) =>
  (foundry.applications?.handlebars?.renderTemplate ?? globalThis.renderTemplate)(path, data);

/** "+4", "-2", "–2" (en dash) -> number */
export const toInt = value => parseInt(String(value ?? '0').replace(/[‒-―−]/g, '-'), 10) || 0;
export const signed = n => (n >= 0 ? `+${n}` : `${n}`);

/** The user's first targeted token, or null. */
const firstTarget = () => game.user.targets?.first?.() ?? [...(game.user.targets ?? [])][0] ?? null;

/* -------------------------------------------- */
/*  Modifier sources (taken from the GURPS system so GM settings apply)   */
/* -------------------------------------------- */

let systemModules = null;

/** Lazily import the system's own modules: the same URLs it uses, so we share its instances. */
export async function loadSystemModules() {
  if (systemModules) return systemModules;
  const route = path => foundry.utils.getRoute(path);
  const [combat, hitloc, popout] = await Promise.allSettled([
    import(route('systems/gurps/module/combat/index.js')),
    import(route('systems/gurps/module/hitlocation/hitlocation.js')),
    import(route('systems/gurps/module/actor/effect-modifier-popout.js')),
  ]);
  systemModules = {
    Combat: combat.status === 'fulfilled' ? combat.value.Combat : null,
    hitlocationRolls: hitloc.status === 'fulfilled' ? hitloc.value.hitlocationRolls : null,
    calculateRange: popout.status === 'fulfilled' ? popout.value.calculateRange : null,
    getRangedModifier: popout.status === 'fulfilled' ? popout.value.getRangedModifier : null,
  };
  if (popout.status === 'rejected') console.warn(`${MODULE_ID} | Range calculation unavailable`, popout.reason);
  if (combat.status === 'rejected') console.warn(`${MODULE_ID} | Combat options unavailable`, combat.reason);
  if (hitloc.status === 'rejected') console.warn(`${MODULE_ID} | Hit locations unavailable`, hitloc.reason);
  return systemModules;
}

/** Options that change damage (B365, MA99, MA100); `perDie`: the per-die alternative. */
const DAMAGE_OPTIONS = {
  aoaStrong: { perDie: 1 },
  committedStrong: {},
  defensive: {},
};

/** Options with a number: Deceptive Attack -2/level (B369); Aim: Acc, +1/turn, max +2 (B364). */
const LEVELED = {
  deceptive: {
    max: 10,
    title: 'ACP.attack.deceptiveLevels',
    value: (option, n) => option.mod * n,
    descSuffix: n => (n > 1 ? ` x${n}` : ''),
  },
  aim: {
    max: 3,
    title: 'ACP.attack.aimTurns',
    value: (option, n) => option.mod + (n - 1),
    descSuffix: n => ` [Acc ${n > 1 ? `+${n - 1} ` : ''}${n} turn${n > 1 ? 's' : ''}]`,
  },
};

/**
 * Extra effort (B357, MA131), FP spent after the roll: Mighty Blow, Heroic Charge (no Move and
 * Attack penalty or cap), Flurry of Blows (half Rapid Strike penalty), Rapid Recovery, Giant Step.
 */
const EXTRA_EFFORT = [
  { id: 'rapidRecovery', fp: 1, sections: ['melee'] },
  { id: 'mightyBlow', fp: 1, sections: ['melee'], damage: { mod: 2, perDie: 1 }, regularOnly: true },
  { id: 'flurryOfBlows', fp: 1, sections: ['melee'], requires: 'rapidStrike', halves: 'rapidStrike' },
  { id: 'heroicCharge', fp: 1, sections: ['melee', 'ranged'], ignoresMoveAndAttack: true },
  { id: 'giantStep', fp: 1, sections: ['melee', 'ranged'] },
];

/** Half a penalty, rounded down in size: -6 -> -3, -5 -> -2. */
const halvePenalty = mod => Math.sign(mod) * Math.floor(Math.abs(mod) / 2);

/* Weapon Master (B99): Rapid Strike at -3; ticked per weapon, kept in a flag of weapon names. */
const WEAPON_MASTER_FLAG = 'weaponMaster';

function hasWeaponMaster(actor, weapon) {
  const list = moduleFlags(actor)[WEAPON_MASTER_FLAG];
  return Array.isArray(list) && list.includes(weapon);
}

async function saveWeaponMaster(actor, weapon, on) {
  if (!actor?.isOwner) return;
  const list = new Set(moduleFlags(actor)[WEAPON_MASTER_FLAG] ?? []);
  if (on) list.add(weapon);
  else list.delete(weapon);
  await actor.update(flagUpdate(actor, WEAPON_MASTER_FLAG, [...list]));
}

/** Melee weapon skills (B208-B209, MA): candidates when an attack doesn't say which skill it uses. */
const MELEE_WEAPON_SKILLS = [
  'axe/mace', 'broadsword', 'flail', 'force sword', 'force whip', 'garrote', 'jitte/sai', 'knife', 'kusari',
  'lance', 'main-gauche', 'polearm', 'rapier', 'saber', 'shortsword', 'smallsword', 'spear', 'staff',
  'tonfa', 'two-handed axe/mace', 'two-handed flail', 'two-handed sword', 'whip',
];

/** Unarmed combat skills: a critical miss with them uses the Unarmed Critical Miss Table (B557). */
const UNARMED_SKILLS = ['brawling', 'boxing', 'karate', 'judo', 'wrestling', 'sumo wrestling'];

/** Attack names that are unarmed whatever skill they use (incl. animals' natural weapons). */
const UNARMED_NAMES =
  /\b(punch|kick|bite|claws?|teeth|talons?|head ?butt|slam|grapple|unarmed|fists?|elbow|knee|stomp|horns?|hoof|hooves|tail|tentacles?|jab|uppercut|grab|choke|takedown|trample|beak)\b/i;

/** Unarmed melee attack (B557)? By unarmed skill, plain attribute, or name. */
function isUnarmedAttack(attack, weapon, mode) {
  const otf = String(attack?.otf ?? '').replace(/^\s*\[|\]\s*$/g, '').trim();
  if (otf) {
    try {
      const action = GURPS.parselink(otf)?.action;
      if (action?.type === 'skill-spell' && UNARMED_SKILLS.includes(baseSkillName(action.name))) return true;
      if (action?.type === 'attribute' && /^(DX|ST)$/i.test(String(action.attrkey ?? action.name ?? ''))) return true;
    } catch {
      // unreadable formula: fall back to the name
    }
  }
  return UNARMED_NAMES.test(`${weapon ?? ''} ${mode ?? ''} ${attack?.name ?? ''}`);
}

/** "Two-Handed Sword/TL3 (Katana)" -> "two-handed sword" */
const baseSkillName = name => String(name ?? '').replace(/\(.*\)/, '').replace(/\/TL\d*/i, '').trim().toLowerCase();

function allSkills(actor) {
  const out = [];
  const walk = list => {
    for (const skill of Object.values(list ?? {})) {
      if (!skill || typeof skill !== 'object') continue;
      if (skill.name) out.push(skill);
      walk(skill.contains);
      walk(skill.collapsed);
    }
  };
  walk(actor?.system?.skills);
  return out;
}

/**
 * The skill an attack is rolled with: the one in its formula, else a weapon skill at exactly its
 * level (preferring the weapon's name), else just the level.
 * @returns {{name: string|null, level: number}}
 */
function findWeaponSkill(actor, attack, attackLevel, weapon) {
  const otf = String(attack?.otf ?? '').replace(/^\s*\[|\]\s*$/g, '').trim();
  if (otf) {
    try {
      const action = GURPS.parselink(otf)?.action;
      if (action?.type === 'skill-spell' && action.name) {
        const skill = GURPS.findSkillSpell(actor, action.name, true, false);
        if (skill) return { name: skill.name, level: toInt(skill.level) };
      }
    } catch (err) {
      console.warn(`${MODULE_ID} | Could not read the attack's skill formula`, err);
    }
  }

  const candidates = allSkills(actor).filter(
    s => MELEE_WEAPON_SKILLS.includes(baseSkillName(s.name)) && toInt(s.level) === attackLevel
  );
  const weaponName = String(weapon ?? '').toLowerCase();
  const best = candidates.find(s => weaponName.includes(baseSkillName(s.name))) ?? candidates[0];
  return best ? { name: best.name, level: toInt(best.level) } : { name: null, level: attackLevel };
}

/** A technique (B229): GCS imports and the skill buy menu mark them with type "TECHNIQUE". */
const isTechnique = entry => String(entry?.type ?? '').trim().toUpperCase() === 'TECHNIQUE';

/**
 * Skills a technique may be based on: its relative level, then each bracketed part of its name.
 * @returns {Array<{base: string, mod: number|null}>}
 */
function techniqueBases(technique) {
  const out = [];
  const relative = String(technique?.relativelevel ?? '')
    .replace(/[‒-―−]/g, '-')
    .match(/^\s*(?:S(?:k)?:)?\s*(.*?[^\s+-])\s*(?:([+-])\s*(\d+))?\s*$/i);
  if (relative?.[1] && !/^[\d\s+-]*$/.test(relative[1]) && !/^(ST|DX|IQ|HT|Will|Per)$/i.test(relative[1])) {
    const mod = relative[3] ? (relative[2] === '-' ? -1 : 1) * Number(relative[3]) : 0;
    out.push({ base: relative[1], mod });
  }
  for (const part of String(technique?.name ?? '').matchAll(/\(([^()]*(?:\([^()]*\))?[^()]*)\)/g)) {
    if (part[1].trim()) out.push({ base: part[1].trim(), mod: null });
  }
  return out;
}

/**
 * The character's techniques for this attack's skill (B229-B233), each with its mod (technique
 * level - skill level). Without a known skill, every skill at the attack's level counts.
 */
function findTechniques(actor, skill, attackLevel) {
  const entries = allSkills(actor);
  const techniques = entries.filter(isTechnique);
  if (!techniques.length) return [];

  const skills = entries.filter(s => !isTechnique(s));
  const bases = skill?.name
    ? [{ name: skill.name, level: skill.level }]
    : skills.filter(s => toInt(s.level) === attackLevel).map(s => ({ name: s.name, level: toInt(s.level) }));
  if (!bases.length) return [];

  const same = (a, b) => {
    const x = String(a ?? '').trim().toLowerCase();
    const y = String(b ?? '').trim().toLowerCase();
    return x === y || baseSkillName(x) === baseSkillName(y);
  };

  const out = [];
  for (const technique of techniques) {
    let base = null;
    let info = null;
    for (const candidate of techniqueBases(technique)) {
      base = bases.find(b => same(b.name, candidate.base));
      if (base) {
        info = candidate;
        break;
      }
    }
    if (!base) continue;
    // Its own level, or the skill's level plus its modifier if it has none yet.
    let level = toInt(technique.level);
    if (!level && info.mod !== null) level = base.level + info.mod;
    if (!level) continue;
    const mod = level - base.level;
    out.push({
      name: String(technique.name),
      skill: base.name,
      level,
      mod,
      modText: signed(mod),
      modClass: mod < 0 ? 'neg' : mod > 0 ? 'pos' : '',
      notes: String(technique.notes ?? '').replace(/<[^>]*>/g, '').trim(),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Weapon Master damage (B99): +1/die at DX+1, +2/die at DX+2, thrust or swing. */
function weaponMasterDamage(actor, skill, resolved) {
  const dx = toInt(actor?.system?.attributes?.DX?.value);
  const perDie = skill.level >= dx + 2 ? 2 : skill.level >= dx + 1 ? 1 : 0;
  return { dx, perDie, mod: resolved ? perDie * resolved.dice : 0 };
}

/** Names of what halves this option's penalty: Weapon Master (Rapid Strike), Flurry of Blows, ... */
function halvedBy(root, data, optionId, effort) {
  const names = [];
  if (optionId === 'rapidStrike' && root.querySelector('input[name="acp-weapon-master"]')?.checked) {
    names.push(game.i18n.localize('ACP.attack.weaponMaster'));
  }
  for (const e of effort) {
    const config = data.effort.find(x => x.id === e.id);
    if (config?.halves === optionId) names.push(config.name);
  }
  return names;
}

/** Attack options that make an attack something other than a Regular Attack. */
const NOT_REGULAR = /^(aoa|allOut|committed|moveAndAttack)/i;

function effortOptions(section) {
  return EXTRA_EFFORT.filter(e => e.sections.includes(section)).map(e => ({
    ...e,
    name: game.i18n.localize(`ACP.effort.${e.id}.name`),
    desc: game.i18n.localize(`ACP.effort.${e.id}.desc`),
    costText: game.i18n.format('ACP.attack.fpCost', { fp: e.fp }),
  }));
}

/** "+2, or +N per die if better" (for penalties: whichever is larger in size). */
function perDieMod(mod, perDie, resolved) {
  if (!perDie || !resolved) return mod;
  const alt = Math.sign(mod) * perDie * resolved.dice;
  return Math.abs(alt) > Math.abs(mod) ? alt : mod;
}

/** "3" -> 3, "2+1" (Acc + scope) -> 3, "" -> null */
function parseAcc(acc) {
  const parts = String(acc ?? '').match(/[+-]?\d+/g);
  return parts ? parts.reduce((sum, p) => sum + toInt(p), 0) : null;
}

/** Number typed next to an option (levels / turns), clamped to its range. */
function levelsOf(root, option) {
  const config = LEVELED[option.id];
  if (!config) return 1;
  const n = parseInt(root.querySelector(`input[name="acp-level-${option.id}"]`)?.value, 10) || 1;
  return Math.min(Math.max(n, 1), config.max);
}

/** "-4" -> -4 (a weapon's Bulk); "" or "-" -> null */
function parseBulk(bulk) {
  const n = parseInt(String(bulk ?? '').replace(/[‒-―−]/g, '-'), 10);
  return Number.isNaN(n) ? null : -Math.abs(n);
}

/** Ranged Move and Attack (B365): -2 or Bulk, whichever is worse; no skill cap. */
function rangedMoveAndAttack(bulk) {
  const mod = Math.min(-2, bulk ?? -2);
  const label = game.i18n.localize('GURPS.modifiers_.moveAndAttack');
  return {
    id: 'moveAndAttackRanged',
    mod,
    modText: signed(mod),
    modClass: 'neg',
    label,
    note: '',
    // As the system words it when it adds this for the maneuver.
    desc: mod === -2 ? label : game.i18n.localize('GURPS.modifiers_.moveAndAttackBulkPenaltyApplied'),
    leveled: false,
    affectsDamage: false,
    perDie: 0,
  };
}

/** Attack options (AoA, Telegraphic, Deceptive, ...) the GM has left in play for melee or ranged. */
export function attackOptions(Combat, section, { acc = null, bulk = null } = {}) {
  let options = [];
  let moveAndAttack = false;
  try {
    options = Combat?.enabledOptions(section) ?? [];
    moveAndAttack = section === 'ranged' && (Combat?.enabledOptions('melee') ?? []).some(o => o.id === 'moveAndAttack');
  } catch (err) {
    console.warn(`${MODULE_ID} | Could not read combat options`, err);
  }
  const list = options.map(option => {
    const label = game.i18n.localize(`GURPS.modifiers_.${option.id}`);
    const max = option.suffix?.match(/\*Max:(\d+)/i)?.[1];
    // Aim is worth the weapon's Acc, not the flat +1 the bucket lists.
    const mod = option.id === 'aim' && acc !== null ? acc : toInt(option.mod);
    const damage = DAMAGE_OPTIONS[option.id];
    const leveled = LEVELED[option.id];
    return {
      id: option.id,
      mod,
      modText: signed(mod),
      modClass: mod < 0 ? 'neg' : 'pos',
      label,
      note: max ? game.i18n.format('ACP.attack.maxNote', { max }) : damage?.perDie ? game.i18n.localize('ACP.attack.perDieNote') : '',
      // The description is what the system reads: keep its wording and the "*Max:9" suffix.
      desc: `${label}${option.suffix ?? ''}`,
      leveled: !!leveled,
      levelMax: leveled?.max,
      levelTitle: leveled ? game.i18n.localize(leveled.title) : '',
      affectsDamage: !!damage,
      perDie: damage?.perDie ?? 0,
    };
  });
  if (moveAndAttack) {
    // After Pop-up Attack (the ranged list's other penalty), before the All-Out and Committed ones.
    const after = list.findIndex(o => o.id === 'popup');
    list.splice(after >= 0 ? after + 1 : list.length, 0, rangedMoveAndAttack(bulk));
  }
  return list;
}

const FALLBACK_HIT_LOCATIONS = {
  Torso: { penalty: 0 },
  Vitals: { penalty: -3 },
  Skull: { penalty: -7 },
  Eyes: { penalty: -9 },
  Face: { penalty: -5 },
  Neck: { penalty: -5 },
  Groin: { penalty: -3 },
  Arm: { penalty: -2 },
  Leg: { penalty: -2 },
  Hand: { penalty: -4 },
  Foot: { penalty: -4 },
};

function hitLocations(hitlocationRolls) {
  const table = hitlocationRolls ?? FALLBACK_HIT_LOCATIONS;
  const toHit = game.i18n.localize('GURPS.modifierToHit');
  return Object.entries(table)
    .filter(([, hit]) => !hit.skip)
    .map(([key, hit]) => {
      const i18nKey = `GURPS.hitLocation${key}`;
      const name = game.i18n.has?.(i18nKey) ? game.i18n.localize(i18nKey) : key;
      const extra = (hit.desc ?? []).map(d => game.i18n.localize(d)).join(', ');
      const mod = toInt(hit.penalty);
      return {
        key,
        mod,
        label: `${signed(mod)} ${name}${extra ? ` [${extra}]` : ''}`,
        desc: `${toHit} ${name}`,
        selected: key === 'Torso',
      };
    })
    .sort((a, b) => b.mod - a.mod);
}

/* -------------------------------------------- */
/*  Range (ranged attacks)                      */
/* -------------------------------------------- */

/** Basic Set Size and Speed/Range Table, used only if the system's own calculation is unavailable. */
const SSRT_FALLBACK = [[2, 0], [3, -1], [5, -2], [7, -3], [10, -4], [15, -5], [20, -6], [30, -7], [50, -8],
  [70, -9], [100, -10], [150, -11], [200, -12], [300, -13], [500, -14], [700, -15], [1000, -16]];

/** Range penalty for a distance in yards, using the range rules chosen in the world's GURPS settings. */
function rangePenalty(yards) {
  try {
    const ruler = new CONFIG.Canvas.rulerClass(game.user);
    if (typeof ruler.yardsToRangePenalty === 'function') return ruler.yardsToRangePenalty(yards);
  } catch {
    /* fall through to the table */
  }
  for (const [max, penalty] of SSRT_FALLBACK) if (yards <= max) return penalty;
  return SSRT_FALLBACK.at(-1)[1];
}

/** Distance and penalty from the attacker's token to the first targeted token. */
function rangeInfo(actor, calculateRange) {
  const token = actor?.getActiveTokens?.()[0] ?? null;
  const target = firstTarget();
  let measured = null;
  if (token && target && calculateRange) {
    try {
      measured = calculateRange(token, target) ?? null;
    } catch (err) {
      console.warn(`${MODULE_ID} | Could not measure range`, err);
    }
  }
  const yards = measured?.yards ?? 0;
  const modifier = measured ? measured.modifier : rangePenalty(yards);
  return {
    measured: !!measured,
    targetName: target?.name ?? null,
    yards,
    modifier,
    modText: signed(modifier),
    modClass: modifier < 0 ? 'neg' : 'pos',
    units: canvas?.scene?.grid?.units || 'yd',
    // The system adds it on its own (Use Tagged Modifiers: auto-add); we only show it (and count it in the preview).
    auto: !!measured && taggedAutoAdd(),
  };
}

/* -------------------------------------------- */
/*  Darkness (illumination at the target)       */
/* -------------------------------------------- */

/** GURPS: Light's API, when that module is active: it works out the illumination. */
const lightApi = () => {
  const module = game.modules.get('gurps-light');
  return module?.active ? (module.api ?? null) : null;
};

/** The Darkness row from GURPS: Light (target's hex, else own), minus Dark/Night Vision; null if n/a. */
function lightInfo(actor) {
  const darkness = lightApi()?.darknessFor?.(actor, firstTarget());
  if (!darkness) return null;
  const { penalty, base, label, note } = darkness;
  return {
    penalty,
    base,
    modText: signed(penalty),
    modClass: penalty < 0 ? 'neg' : 'pos',
    label,
    note,
    checked: penalty < 0,
  };
}

/* -------------------------------------------- */
/*  Effect Modifiers (tagged modifiers)         */
/* -------------------------------------------- */

/** The description the system gives a tagged modifier: "-2 to hit (Shock) #hit @eft:x" -> "to hit (Shock)". */
const taggedDesc = text => String(text ?? '').match(/^[+-]\d+(.*?)(?=[#@])/)?.[1]?.trim() ?? '';

/** True when the system adds Effect Modifiers to rolls by itself (Use Tagged Modifiers: auto-add). */
export function taggedAutoAdd() {
  try {
    return !!game.settings.get('gurps', 'use-tagged-modifiers')?.autoAdd;
  } catch {
    return false; // setting missing
  }
}

/** A recorded Effect Modifier as a dialog row. */
export function toEffectRow(m, extra = {}) {
  const max = m.desc.match(/\*Max:(\d+)/i)?.[1];
  return {
    mod: m.mod,
    modText: signed(m.mod),
    modClass: m.mod < 0 ? 'neg' : 'pos',
    label: m.desc.replace(/\*\s*(Max|Costs?)\s*:?\s*\S+/gi, '').trim() || m.desc,
    max: max ? Number(max) : null,
    ...extra,
  };
}

/**
 * The Effect Modifiers the system would add to a roll, recorded without adding them.
 * @param {string} chatThing  e.g. "[@id@M:\"Sword (Swing)\"]", "[@id@Dodge]"
 * @param {object} [obj]      the attack/skill, when the system passes one
 */
export async function recordTaggedModifiers(actor, chatThing, obj) {
  const bucket = GURPS.ModifierBucket;
  const recorded = [];
  const hadOwn = Object.hasOwn(bucket, 'addModifier');
  const original = bucket.addModifier;
  bucket.addModifier = (mod, desc) => {
    recorded.push({ mod: toInt(mod), desc: String(desc ?? '') });
  };
  try {
    await actor.addTaggedRollModifiers(chatThing, obj ? { obj } : {});
  } finally {
    if (hadOwn) bucket.addModifier = original;
    else delete bucket.addModifier;
  }
  return recorded;
}

/** This attack's auto-added Effect Modifiers, without range (own row); Move and Attack ones marked. */
async function effectModifiers(actor, attackOtf, getRangedModifier) {
  if (!taggedAutoAdd() || !actor?.addTaggedRollModifiers || !attackOtf) return [];

  try {
    const action = GURPS.parselink(attackOtf)?.action;
    if (!action?.name) return [];
    const attack = GURPS.findAttack(actor.system, action.name, !!action.isMelee, !!action.isRanged);
    if (!attack) return [];
    const chatThing = `[@${actor.id}@${attackOtf.replace(/^\[|\]$/g, '')}]`;

    const all = await recordTaggedModifiers(actor, chatThing, attack);
    const withoutManeuver = await withoutMoveAndAttack(actor, () => recordTaggedModifiers(actor, chatThing, attack));

    // Range to target: shown in the Range row instead.
    let rangeDesc = null;
    try {
      const token = actor.getActiveTokens?.()[0];
      const target = firstTarget();
      if (token && target && getRangedModifier) rangeDesc = taggedDesc(getRangedModifier(token, target));
    } catch {
      /* no range */
    }

    const remaining = [...withoutManeuver];
    return all
      .filter(m => m.mod !== 0 && !(rangeDesc && m.desc === rangeDesc))
      .map(m => {
        const index = remaining.findIndex(r => r.mod === m.mod && r.desc === m.desc);
        if (index >= 0) remaining.splice(index, 1);
        return toEffectRow(m, { moveAndAttack: index < 0 }); // not there without the maneuver's modifiers
      });
  } catch (err) {
    console.warn(`${MODULE_ID} | Could not read Effect Modifiers`, err);
    return [];
  }
}

/** Show the "Include Modifier Bucket" option in the roll windows? Off by default: the bucket is then never used. */
export function showBucketOption() {
  try {
    return !!game.settings.get(MODULE_ID, 'showBucket');
  } catch {
    return false;
  }
}

export function bucketSummary() {
  const stack = GURPS.ModifierBucket?.modifierStack;
  const list = stack?.modifierList ?? [];
  return {
    show: showBucketOption(),
    sum: stack?.currentSum ?? 0,
    sumText: signed(stack?.currentSum ?? 0),
    items: list.map(m => `${m.mod} ${m.desc}`),
    empty: list.length === 0,
  };
}

/* -------------------------------------------- */
/*  Damage text                                 */
/* -------------------------------------------- */

/** "2d-1" -> { dice: 2, add: -1 } */
function parseDice(text) {
  const m = String(text ?? '').trim().match(/^(\d+)d6?\s*([+-]\s*\d+)?/i);
  return m ? { dice: Number(m[1]), add: m[2] ? toInt(m[2].replace(/\s/g, '')) : 0, length: m[0].length } : null;
}

/**
 * Resolve damage text: "sw+1 cut" with Swing 2d-1 -> 2d cut.
 * @returns {{dice:number, add:number, rest:string} | null}  null if not plain dice
 */
export function resolveDamage(text, actor) {
  let source = String(text ?? '').trim();
  const derived = source.match(/^(sw|thr)\b\s*([+-]\s*\d+)?/i);
  if (derived) {
    const base = parseDice(/^sw/i.test(derived[1]) ? actor?.system?.swing : actor?.system?.thrust);
    if (!base) return null;
    const extra = derived[2] ? toInt(derived[2].replace(/\s/g, '')) : 0;
    return { dice: base.dice, add: base.add + extra, rest: source.slice(derived[0].length) };
  }
  const plain = parseDice(source);
  if (!plain) return null;
  return { dice: plain.dice, add: plain.add, rest: source.slice(plain.length) };
}

/** Format dice + adds the way the system will roll them (incl. its "convert adds to dice" setting). */
export function formatDamage({ dice, add, rest }) {
  let d = dice;
  let a = add;
  let convert = false;
  try {
    convert = !!game.settings.get('gurps', 'modify-dice-plus-adds');
  } catch {
    /* setting missing in this system version */
  }
  if (convert) {
    while (a >= 7) { a -= 7; d += 2; }
    while (a >= 4) { a -= 4; d += 1; }
  }
  const addText = a === 0 ? '' : signed(a);
  return `${d}d${addText}${rest}`.trim();
}

/* -------------------------------------------- */
/*  Reading the dialog                          */
/* -------------------------------------------- */

/** Chance to succeed on 3d6 against `skill` (3-4 always succeed, 17-18 always fail). */
const WAYS_3D6 = [0, 0, 0, 1, 3, 6, 10, 15, 21, 25, 27, 27, 25, 21, 15, 10, 6, 3, 1];
export function successChance(skill) {
  const limit = Math.min(Math.max(skill, 4), 16);
  let ways = 0;
  for (let total = 3; total <= limit; total++) ways += WAYS_3D6[total];
  return Math.round((ways / 216) * 1000) / 10;
}

/** Read the chosen modifiers out of the dialog. */
function collectModifiers(root, data) {
  const hitMods = [];
  const damageMods = [];
  let maxTotal = null;

  // A technique: rolled at its level instead of the skill's.
  const techniqueIndex = root.querySelector('input[name="acp-technique"]:checked')?.value;
  const technique = techniqueIndex !== undefined ? data.techniques?.[Number(techniqueIndex)] : null;
  if (technique) {
    hitMods.push({ mod: technique.mod, desc: game.i18n.format('ACP.attack.techniqueDesc', { name: technique.name }) });
  }

  // Extra effort (FP). Disabled boxes (e.g. Mighty Blow next to an All-Out Attack) don't count.
  const effort = [...root.querySelectorAll('input[name="acp-effort"]:checked:not(:disabled)')]
    .map(input => data.effort.find(e => e.id === input.value))
    .filter(Boolean);
  const ignoreMoveAndAttack = effort.some(e => e.ignoresMoveAndAttack);

  // Weapon Master: damage bonus per die, from the weapon's skill against DX.
  if (data.weaponMasterInfo?.damage.mod && root.querySelector('input[name="acp-weapon-master"]')?.checked) {
    damageMods.push({ mod: data.weaponMasterInfo.damage.mod, desc: `damage (${game.i18n.localize('ACP.attack.weaponMaster')})` });
  }
  for (const e of effort) {
    if (e.damage) {
      damageMods.push({ mod: perDieMod(e.damage.mod, e.damage.perDie, data.damage.resolved), desc: `damage (${e.name})` });
    }
  }

  root.querySelectorAll('input[name="acp-option"]:checked').forEach(input => {
    const option = data.options.find(o => o.id === input.value);
    if (!option) return;
    if (/^moveAndAttack/.test(option.id) && ignoreMoveAndAttack) return; // Heroic Charge

    // Weapon Master and/or Flurry of Blows: the Rapid Strike penalty is halved (each one halves it).
    const halvers = halvedBy(root, data, option.id, effort);
    if (halvers.length) {
      const mod = halvers.reduce(value => halvePenalty(value), option.mod);
      hitMods.push({ mod, desc: `${option.desc} [${halvers.join(', ')}]` });
      return;
    }

    if (option.affectsDamage) {
      damageMods.push({ mod: perDieMod(option.mod, option.perDie, data.damage.resolved), desc: option.desc });
      return;
    }

    const config = LEVELED[option.id];
    if (config) {
      const n = levelsOf(root, option);
      hitMods.push({ mod: config.value(option, n), desc: `${option.desc}${config.descSuffix(n)}` });
    } else {
      hitMods.push({ mod: option.mod, desc: option.desc });
    }
    const max = option.desc.match(/\*Max:(\d+)/i)?.[1];
    if (max) maxTotal = maxTotal === null ? Number(max) : Math.min(maxTotal, Number(max));
  });

  // Effect Modifiers: the system adds them itself; they only count in the preview here.
  // Heroic Charge drops the Move and Attack maneuver's ones (and their skill cap).
  let systemEffects = 0;
  for (const effect of data.effects ?? []) {
    if (effect.moveAndAttack && ignoreMoveAndAttack) continue;
    systemEffects += effect.mod;
    if (effect.max !== null) maxTotal = maxTotal === null ? effect.max : Math.min(maxTotal, effect.max);
  }

  // Range: ours to add unless the system adds it by itself (then it only counts in the preview).
  let systemRange = 0;
  if (data.range) {
    if (data.range.auto) {
      systemRange = data.range.modifier;
    } else if (root.querySelector('input[name="acp-range"]')?.checked) {
      const yards = Math.max(0, parseFloat(root.querySelector('input[name="acp-range-yards"]')?.value) || 0);
      const mod = rangePenalty(yards);
      if (mod !== 0) hitMods.push({ mod, desc: game.i18n.format('ACP.attack.rangeDesc', { yards }) });
    }
  }

  // Darkness at the target (B394): ours to add.
  if (data.light && root.querySelector('input[name="acp-dark"]')?.checked) {
    const value = Math.max(-10, Math.min(0, parseInt(root.querySelector('input[name="acp-dark-value"]')?.value, 10) || 0));
    if (value !== 0) hitMods.push({ mod: value, desc: game.i18n.localize('ACP.light.desc') });
  }

  // Defensive Grip on this weapon: works like an effect, always applied.
  if (data.grip) {
    hitMods.push(...data.grip.hit);
    damageMods.push(...data.grip.damage);
  }

  const loc = data.locations.find(l => l.key === root.querySelector('select[name="acp-hitloc"]')?.value);
  if (loc && loc.mod !== 0) hitMods.push({ mod: loc.mod, desc: loc.desc });

  const custom = parseInt(root.querySelector('input[name="acp-custom"]')?.value, 10) || 0;
  if (custom !== 0) {
    const reason = root.querySelector('input[name="acp-custom-desc"]')?.value?.trim();
    hitMods.push({ mod: custom, desc: reason || game.i18n.localize('ACP.attack.otherDefault') });
  }

  const customDamage = parseInt(root.querySelector('input[name="acp-custom-dmg"]')?.value, 10) || 0;
  if (customDamage !== 0) {
    damageMods.push({ mod: customDamage, desc: game.i18n.localize('ACP.attack.otherDamageDefault') });
  }

  return {
    hitMods,
    damageMods,
    effort: effort.map(e => ({ id: e.id, name: e.name, fp: e.fp })),
    ignoreMoveAndAttack,
    // Defensive Attack: +1 to Parry/Block until the next turn, given once the attack is rolled.
    defensive: !!root.querySelector('input[name="acp-option"][value="defensive"]:checked'),
    systemRange,
    systemEffects,
    maxTotal,
    includeBucket: !!root.querySelector('input[name="acp-bucket"]')?.checked,
    rollDamage: !!root.querySelector('input[name="acp-roll-damage"]')?.checked,
    feint: !!root.querySelector('input[name="acp-feint"]')?.checked,
    technique: technique?.name ?? null,
  };
}

/** Grey out Mighty Blow outside Regular Attack, and Flurry of Blows without Rapid Strike. */
function updateEffortAvailability(root, data) {
  const checked = [...root.querySelectorAll('input[name="acp-option"]:checked')].map(input => input.value);
  const notRegular = checked.some(id => NOT_REGULAR.test(id));
  for (const e of data.effort) {
    if (!e.regularOnly && !e.requires) continue;
    const box = root.querySelector(`input[name="acp-effort"][value="${e.id}"]`);
    if (!box) continue;
    const unavailable = (e.regularOnly && notRegular) || (!!e.requires && !checked.includes(e.requires));
    box.disabled = unavailable;
    box.closest('.acp-dlg-option')?.classList.toggle('acp-disabled', unavailable);
  }
}

function updatePreview(root, data) {
  updateEffortAvailability(root, data);
  const { hitMods, damageMods, effort, ignoreMoveAndAttack, systemRange, systemEffects, maxTotal, includeBucket, feint } =
    collectModifiers(root, data);

  // A feint does no damage.
  root.querySelector('.acp-dlg-damage')?.classList.toggle('acp-feint-off', feint);

  // Effect Modifiers cancelled by Heroic Charge are struck through.
  root.querySelectorAll('[data-acp-effect-mna]').forEach(el => el.classList.toggle('acp-cancelled', ignoreMoveAndAttack));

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

  // Darkness penalty as typed in.
  const darkEl = root.querySelector('[data-acp="dark-mod"]');
  if (darkEl) {
    const value = Math.max(-10, Math.min(0, parseInt(root.querySelector('input[name="acp-dark-value"]')?.value, 10) || 0));
    darkEl.textContent = signed(value);
    darkEl.classList.toggle('neg', value < 0);
    darkEl.classList.toggle('pos', value >= 0);
  }

  // Range penalty for the distance typed in.
  const rangeEl = root.querySelector('[data-acp="range-mod"]');
  if (rangeEl && data.range && !data.range.auto) {
    const yards = Math.max(0, parseFloat(root.querySelector('input[name="acp-range-yards"]')?.value) || 0);
    const mod = rangePenalty(yards);
    rangeEl.textContent = signed(mod);
    rangeEl.classList.toggle('neg', mod < 0);
    rangeEl.classList.toggle('pos', mod >= 0);
  }

  // Options with a number: show what they are worth at that number (e.g. Aim 2 turns, Acc 3 -> +4).
  // Halved options (Rapid Strike with Weapon Master / Flurry of Blows) show the halved penalty.
  for (const option of data.options) {
    const config = LEVELED[option.id];
    const el = root.querySelector(`[data-acp-modfor="${option.id}"]`);
    const halvers = halvedBy(root, data, option.id, effort);
    if (!el || (!config && option.id !== 'rapidStrike')) continue;
    let value = config ? config.value(option, levelsOf(root, option)) : option.mod;
    for (const _ of halvers) value = halvePenalty(value);
    el.textContent = signed(value);
    el.classList.toggle('neg', value < 0);
    el.classList.toggle('pos', value >= 0);
  }

  // To hit
  let total = hitMods.reduce((sum, m) => sum + m.mod, 0) + systemRange + systemEffects;
  if (includeBucket) total += bucketSummary().sum;
  let effective = data.level + total;
  if (maxTotal !== null) effective = Math.min(effective, maxTotal);
  root.querySelector('[data-acp="mods"]').textContent = signed(total);
  root.querySelector('[data-acp="effective"]').textContent = effective;
  root.querySelector('[data-acp="chance"]').textContent = `${successChance(effective)}%`;
  const maxEl = root.querySelector('[data-acp="max"]');
  maxEl.classList.toggle('acp-hidden', maxTotal === null);
  if (maxTotal !== null) maxEl.textContent = game.i18n.format('ACP.attack.maxNote', { max: maxTotal });

  // Damage
  const damageEl = root.querySelector('[data-acp="damage"]');
  const damageModEl = root.querySelector('[data-acp="damage-mod"]');
  if (!damageEl) return;
  const dmgTotal = damageMods.reduce((sum, m) => sum + m.mod, 0);
  const resolved = data.damage.resolved;
  damageEl.textContent = resolved ? formatDamage({ ...resolved, add: resolved.add + dmgTotal }) : data.damage.text;
  damageModEl.textContent = dmgTotal !== 0 ? `(${signed(dmgTotal)})` : '';
  damageModEl.classList.toggle('neg', dmgTotal < 0);
  damageModEl.classList.toggle('pos', dmgTotal > 0);
}

/* -------------------------------------------- */
/*  Rolling                                     */
/* -------------------------------------------- */

/** Run `fn` with Move and Attack modifiers set aside in memory (Heroic Charge). */
async function withoutMoveAndAttack(actor, fn) {
  const conditions = actor?.system?.conditions;
  const original = conditions?.usermods;
  if (!Array.isArray(original)) return fn();
  try {
    conditions.usermods = original.filter(m => !String(m).includes('@man:move_and_attack'));
    return await fn();
  } finally {
    conditions.usermods = original;
  }
}

/** Pay for extra effort. Going below 0 FP is allowed (B426); the GM deals with the consequences. */
export async function spendFatigue(actor, fp) {
  const current = Number(actor?.system?.FP?.value);
  if (!fp || !Number.isFinite(current)) return;
  await actor.update({ 'system.FP.value': current - fp });
}

/** What the GM's secret feint roll is shown with: who feints, at whom, and how the attack roll went. */
function feintInfo(actor, cardInfo, rollData) {
  const target = firstTarget();
  return {
    speaker: ChatMessage.getSpeaker({ actor }),
    attacker: actor?.name ?? '',
    weapon: cardInfo.weapon,
    mode: cardInfo.mode,
    target: target?.name ?? null,
    attack: rollData
      ? {
          target: rollData.finaltarget,
          rolled: rollData.rtotal,
          margin: Number(rollData.margin) || 0,
          success: !rollData.failure,
          crit: rollData.isCritSuccess
            ? game.i18n.localize('ACP.card.critHit')
            : rollData.isCritFailure
              ? game.i18n.localize('ACP.card.critMiss')
              : null,
        }
      : null,
  };
}

/** Attack with `hitMods`, damage on a hit with `damageMods`; bucket for the attack only if `includeBucket`. */
async function performAttack({ actor, hitMods, damageMods, effort = [], ignoreMoveAndAttack, defensive = false, includeBucket, rollDamage, feint = false, attackRoll, damageRoll, cardInfo }) {
  const bucket = GURPS.ModifierBucket;
  const stack = bucket?.modifierStack;
  if (!stack) return attackRoll();
  // A feint does no damage.
  if (feint) damageRoll = null;
  let feintRoll = null;

  const snapshot = foundry.utils.deepClone(stack.modifierList);
  const originals = includeBucket ? [...stack.modifierList] : [];
  let bucketSpent = false;
  const fpCost = effort.reduce((sum, e) => sum + e.fp, 0);
  const card = createStrikeCard({
    ...cardInfo,
    feint,
    damageOtf: feint ? null : cardInfo.damageOtf,
    effort: effort.length ? { names: effort.map(e => e.name), fp: fpCost } : null,
  });

  let rolled = false;
  try {
    // 1. Attack
    fillBucket(includeBucket ? stack.modifierList : [], hitMods);
    const previousRoll = GURPS.lastTargetedRoll;
    const roll = () => withoutRollConfirmation(attackRoll);
    const hit = await (ignoreMoveAndAttack ? withoutMoveAndAttack(actor, roll) : roll());
    bucketSpent = originals.length > 0 && !originals.some(m => stack.modifierList.includes(m));
    // The system records every targeted roll's result here (a new object per roll).
    rolled = GURPS.lastTargetedRoll !== previousRoll;
    if (rolled) card.setRollData(GURPS.lastTargetedRoll);
    if (rolled && feint) feintRoll = feintInfo(actor, cardInfo, GURPS.lastTargetedRoll);
    // Defensive Attack: the defense bonus comes with the attack, hit or miss.
    if (rolled && defensive) {
      try {
        await applyDefensiveAttack(actor);
      } catch (err) {
        console.error(`${MODULE_ID} | Could not add the Defensive Attack effect`, err);
      }
    }
    // Extra effort is paid once the dice have been rolled, hit or miss.
    if (rolled && fpCost) {
      try {
        await spendFatigue(actor, fpCost);
      } catch (err) {
        console.error(`${MODULE_ID} | Could not spend FP`, err);
      }
    }

    // 2. Damage, only on a hit
    if (hit && rollDamage && damageRoll) {
      await card.waitForAttack();
      card.expectDamage();
      fillBucket([], damageMods);
      await withoutRollConfirmation(damageRoll);
    } else if (hit && damageRoll && cardInfo.damageOtf && !feint) {
      // Not rolled now: the card gets a "Roll damage" button that rolls it later, same modifiers.
      card.setPendingDamage({ otf: cardInfo.damageOtf, mods: damageMods });
    }
    return hit;
  } finally {
    stack.reset(includeBucket && bucketSpent ? [] : snapshot);
    bucket.refresh?.();
    // The attack message is created just after the roll resolves. No dice rolled (cancelled,
    // or an error): none is coming, so don't hold the chat back for it.
    if (rolled) await card.waitForAttack();
    await card.finish();
    // Feint: the GM's secret 3d roll, after the strike card.
    if (feintRoll) {
      try {
        await requestFeintSecretRoll(feintRoll);
      } catch (err) {
        console.error(`${MODULE_ID} | Could not make the secret feint roll`, err);
      }
    }
  }
}

/* -------------------------------------------- */
/*  Live refresh while the dialog is open       */
/* -------------------------------------------- */

/**
 * Call `onChange` (debounced) when the roll's inputs change: modifiers, effects, targets, tokens,
 * combat. Stops once `root` leaves the page.
 * @returns {() => void} stops watching
 */
export function watchActorChanges({ root, actor, onChange }) {
  let timer = null;
  let running = false;
  let again = false;
  const hooks = [];

  const targets = () => [...(game.user.targets ?? [])];
  const own = doc => !!actor && (doc.actorId === actor.id || doc.actor?.id === actor.id);
  const isRelevantActor = a => !!a && (a.id === actor?.id || targets().some(t => t.actor?.id === a.id));
  const isRelevantToken = doc => !!doc && (own(doc) || targets().some(t => t.id === doc.id));

  function stop() {
    clearTimeout(timer);
    for (const [name, id] of hooks) Hooks.off(name, id);
    hooks.length = 0;
  }

  async function refresh() {
    if (!root.isConnected) return stop();
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      await onChange();
    } catch (err) {
      console.warn(`${MODULE_ID} | Could not refresh the dialog`, err);
    } finally {
      running = false;
      if (again) {
        again = false;
        schedule();
      }
    }
  }

  // Several changes often arrive together (e.g. an effect and the actor update it causes).
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(refresh, 150);
  }

  const watch = (name, test) => hooks.push([name, Hooks.on(name, (...args) => test(...args) && schedule())]);
  watch('updateActor', a => isRelevantActor(a));
  watch('createActiveEffect', e => isRelevantActor(e.parent));
  watch('updateActiveEffect', e => isRelevantActor(e.parent));
  watch('deleteActiveEffect', e => isRelevantActor(e.parent));
  watch('targetToken', user => user?.id === game.user.id);
  watch('updateToken', doc => isRelevantToken(doc)); // moved, or an unlinked token's own modifiers
  watch('updateCombat', () => true);
  watch('createCombatant', () => true);
  watch('deleteCombatant', () => true);
  watch('deleteCombat', () => true);
  // Lighting (the Darkness row): lights placed, moved or switched; a token carrying a light moving;
  // the scene's darkness changing.
  watch('createAmbientLight', () => true);
  watch('updateAmbientLight', () => true);
  watch('deleteAmbientLight', () => true);
  watch('updateToken', doc => !isRelevantToken(doc) && !!(doc?.light?.dim || doc?.light?.bright));
  watch('updateScene', doc => doc?.id === canvas?.scene?.id);

  return stop;
}

/** Keep Range and Effect Modifiers up to date while the dialog is open; returns a stop function. */
function watchForChanges({ root, dialog, data, actor, section, attackOtf, calculateRange, getRangedModifier }) {
  return watchActorChanges({
    root,
    actor,
    onChange: async () => {
      if (section === 'ranged') {
        // A distance the player typed in is kept (unless the range is now measured automatically).
        const typed = root.dataset.acpRangeEdited
          ? {
              yards: root.querySelector('input[name="acp-range-yards"]')?.value,
              checked: !!root.querySelector('input[name="acp-range"]')?.checked,
            }
          : null;
        data.range = rangeInfo(actor, calculateRange);
        const html = await renderTpl(RANGE_TEMPLATE, data);
        const slot = root.querySelector('[data-acp="range-slot"]');
        if (slot) slot.innerHTML = html;
        if (typed && !data.range.auto) {
          const yards = root.querySelector('input[name="acp-range-yards"]');
          const box = root.querySelector('input[name="acp-range"]');
          if (yards && typed.yards !== undefined) yards.value = typed.yards;
          if (box) box.checked = typed.checked;
        } else {
          delete root.dataset.acpRangeEdited;
        }
      }

      // Darkness follows the target and the lights, unless the player changed it.
      if (!root.dataset.acpDarkEdited) {
        await lightApi()?.lightingSettled?.(); // read the lights where the tokens end up, not halfway there
        if (!root.isConnected) return;
        data.light = lightInfo(actor);
        const slot = root.querySelector('[data-acp="light-slot"]');
        if (slot) slot.innerHTML = await renderTpl(LIGHT_TEMPLATE, data);
      }

      data.effects = await effectModifiers(actor, attackOtf, getRangedModifier);
      const html = await renderTpl(EFFECTS_TEMPLATE, data);
      const slot = root.querySelector('[data-acp="effects-slot"]');
      if (slot) slot.innerHTML = html;

      if (!root.isConnected) return;
      updatePreview(root, data);
      dialog.setPosition?.({ height: 'auto' });
    },
  });
}

/**
 * Open the dialog for one attack row and roll if the player confirms.
 * @param {object} args
 * @param {Actor} args.actor
 * @param {'melee'|'ranged'} args.section
 * @param {string} args.weapon       weapon name shown in the header
 * @param {string} args.mode         mode shown in the header
 * @param {boolean} args.twoHanded
 * @param {number|string} args.level base skill level
 * @param {string} [args.acc]        ranged weapon Acc as shown on the sheet, e.g. "3" or "2+1"
 * @param {string} args.damageText   damage as shown on the sheet, e.g. "sw+1 cut"
 * @param {string} [args.damageOtf]  the damage button's OTF, kept on the card for a later "Roll damage"
 * @param {() => Promise<boolean>} args.attackRoll   the system's attack roll; resolves true on a hit
 * @param {(() => Promise<any>) | null} args.damageRoll  the system's damage roll for this attack
 */
export async function openAttackDialog({ actor, section, weapon, mode, twoHanded, twoHandedWeapon = twoHanded, level, attackKey, attackOtf, acc, damageText, damageOtf, attackRoll, damageRoll }) {
  const { Combat, hitlocationRolls, calculateRange, getRangedModifier } = await loadSystemModules();
  const resolved = resolveDamage(damageText, actor);
  // The attack's own entry on the character (its Bulk, skill formula, ...).
  const attack = attackKey ? foundry.utils.getProperty(actor, attackKey) : null;
  const data = {
    weapon,
    mode,
    level: toInt(level),
    twoHanded,
    options: attackOptions(Combat, section === 'ranged' ? 'ranged' : 'melee', {
      acc: parseAcc(acc),
      bulk: section === 'ranged' ? parseBulk(attack?.bulk) : null,
    }),
    locations: hitLocations(hitlocationRolls),
    range: section === 'ranged' ? rangeInfo(actor, calculateRange) : null,
    effects: await effectModifiers(actor, attackOtf, getRangedModifier),
    light: lightInfo(actor),
    bucket: bucketSummary(),
    damage: {
      text: damageText,
      resolved,
      base: resolved ? formatDamage(resolved) : damageText,
      canRoll: !!damageRoll && !!damageText,
    },
  };
  // Defensive Grip (melee): one-handed -2 to hit / +1 damage; two-handed swings lose damage.
  data.grip =
    section !== 'ranged' && hasDefensiveGrip(actor, weapon)
      ? gripAttack({
          twoHanded: !!twoHandedWeapon,
          swing: /swing/i.test(mode ?? '') || /^\s*sw\b/i.test(damageText ?? ''),
          dice: resolved?.dice,
        })
      : null;
  data.hitOptions = data.options.filter(o => !o.affectsDamage);
  data.damageOptions = data.options.filter(o => o.affectsDamage);
  data.effort = effortOptions(section === 'ranged' ? 'ranged' : 'melee');
  // Weapon Master: only where Rapid Strike is offered (melee).
  const skill = findWeaponSkill(actor, attack, data.level, weapon);
  // Techniques for this attack's skill: pick one to roll at its level instead.
  data.techniques = findTechniques(actor, skill, data.level);
  data.weaponMasterAvailable = data.options.some(o => o.id === 'rapidStrike');
  data.weaponMaster = data.weaponMasterAvailable && hasWeaponMaster(actor, weapon);
  if (data.weaponMasterAvailable) {
    const damage = weaponMasterDamage(actor, skill, resolved);
    data.weaponMasterInfo = {
      skill,
      damage,
      modText: damage.mod ? signed(damage.mod) : damage.perDie ? `+${damage.perDie}/d` : '+0',
      modClass: damage.perDie ? 'pos' : '',
      hint: game.i18n.format('ACP.attack.weaponMasterHint', {
        skill: skill.name ?? weapon,
        level: skill.level,
        dx: damage.dx,
        perDie: damage.perDie,
      }),
    };
  }
  data.showExtra = data.effort.length > 0 || data.weaponMasterAvailable;
  data.showOptions = true; // Feint is always offered
  const fp = actor?.system?.FP;
  data.fp = fp && Number.isFinite(Number(fp.value)) ? { value: Number(fp.value), max: fp.max } : null;

  data.rangeHtml = await renderTpl(RANGE_TEMPLATE, data);
  data.lightHtml = await renderTpl(LIGHT_TEMPLATE, data);
  data.effectsHtml = await renderTpl(EFFECTS_TEMPLATE, data);
  const content = await renderTpl(DIALOG_TEMPLATE, data);
  const DialogV2 = foundry.applications.api.DialogV2;

  let stopWatching = null;
  let result;
  try {
    result = await DialogV2.wait({
      window: { title: game.i18n.format('ACP.attack.title', { weapon }), icon: 'fa-solid fa-swords' },
      classes: ['acp-attack-dialog-app'],
      position: { width: 440, height: 'auto' },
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
        // Typing a distance ticks the range option (and keeps it through refreshes).
        root.addEventListener('input', ev => {
          if (ev.target?.name !== 'acp-range-yards') return;
          const box = root.querySelector('input[name="acp-range"]');
          if (box) box.checked = true;
          root.dataset.acpRangeEdited = '1';
        });
        root.addEventListener('change', ev => {
          if (ev.target?.name === 'acp-range') root.dataset.acpRangeEdited = '1';
          if (ev.target?.name === 'acp-dark') root.dataset.acpDarkEdited = '1';
        });
        // Typing a darkness penalty ticks the row (and keeps it through refreshes).
        root.addEventListener('input', ev => {
          if (ev.target?.name !== 'acp-dark-value') return;
          const box = root.querySelector('input[name="acp-dark"]');
          if (box) box.checked = true;
          root.dataset.acpDarkEdited = '1';
        });
        root.addEventListener('input', () => updatePreview(root, data));
        root.addEventListener('change', () => updatePreview(root, data));
        // Typing a deceptive level ticks the option.
        root.querySelectorAll('input[name^="acp-level-"]').forEach(input =>
          input.addEventListener('input', () => {
            const box = root.querySelector(`input[name="acp-option"][value="${input.dataset.option}"]`);
            if (box) box.checked = true;
          })
        );
        // "Show Additional": the extra effort maneuvers.
        root.querySelector('[data-acp="toggle-extra"]')?.addEventListener('click', ev => {
          ev.preventDefault();
          const extra = root.querySelector('[data-acp="extra"]');
          const open = extra.classList.toggle('acp-hidden') === false;
          ev.currentTarget.classList.toggle('open', open);
          root.querySelector('[data-acp="toggle-extra-label"]').textContent =
            game.i18n.localize(open ? 'ACP.attack.hideAdditional' : 'ACP.attack.showAdditional');
          dialog.setPosition?.({ height: 'auto' });
        });
        // Techniques: folded away like "Show Additional"; only one can be used at a time.
        root.querySelector('[data-acp="toggle-tech"]')?.addEventListener('click', ev => {
          ev.preventDefault();
          const list = root.querySelector('[data-acp="techniques"]');
          const open = list.classList.toggle('acp-hidden') === false;
          ev.currentTarget.classList.toggle('open', open);
          root.querySelector('[data-acp="toggle-tech-label"]').textContent = open
            ? game.i18n.localize('ACP.attack.hideTechniques')
            : game.i18n.format('ACP.attack.showTechniques', { count: data.techniques.length });
          dialog.setPosition?.({ height: 'auto' });
        });
        root.querySelectorAll('input[name="acp-technique"]').forEach(box =>
          box.addEventListener('change', ev => {
            if (!ev.currentTarget.checked) return;
            root.querySelectorAll('input[name="acp-technique"]').forEach(other => {
              if (other !== ev.currentTarget) other.checked = false;
            });
          })
        );
        // Weapon Master is remembered for this weapon as soon as it's (un)ticked.
        root.querySelector('input[name="acp-weapon-master"]')?.addEventListener('change', ev => {
          saveWeaponMaster(actor, weapon, ev.currentTarget.checked).catch(err =>
            console.warn(`${MODULE_ID} | Could not save Weapon Master`, err)
          );
        });
        updatePreview(root, data);
        // Range and Effect Modifiers follow changes made while the dialog is open.
        stopWatching?.();
        stopWatching = watchForChanges({ root, dialog, data, actor, section, attackOtf, calculateRange, getRangedModifier });
      },
    });
  } finally {
    stopWatching?.();
  }

  if (!result || result === 'cancel' || !Array.isArray(result.hitMods)) return;
  return performAttack({
    ...result,
    actor,
    attackRoll,
    damageRoll: data.damage.canRoll ? damageRoll : null,
    cardInfo: {
      weapon,
      mode,
      twoHanded,
      defensiveGrip: !!data.grip,
      section,
      level: data.level,
      damageOtf: data.damage.canRoll ? damageOtf : null,
      // A critical miss with an unarmed attack uses the Unarmed Critical Miss Table.
      unarmed: section !== 'ranged' && isUnarmedAttack(attack, weapon, mode),
    },
  });
}
