/**
 * Defensive Grip (MA109): a per-weapon toggle (flag `defensiveGrip`). Parry +1 from the front (-1
 * from the side); one-handed -2 to hit, +1 damage; two-handed swings -2 damage or -1/die.
 */

import { flagUpdate, moduleFlags } from './ids.js';
const FLAG = 'defensiveGrip';

/** ST of a weapon that needs two hands: "11†", "12‡" (B270). */
export const TWO_HANDED_ST = /[†‡]/;

const norm = text => String(text ?? '').trim().toLowerCase();

/** Weapon names Defensive Grip is on for. */
export function gripWeapons(actor) {
  const list = moduleFlags(actor)[FLAG];
  return Array.isArray(list) ? list : [];
}

/** Is Defensive Grip on for `weapon`? Also matches "Longsword - Swing" or "Longsword (Swing)". */
export function hasDefensiveGrip(actor, weapon) {
  const w = norm(weapon);
  if (!w) return false;
  return gripWeapons(actor)
    .map(norm)
    .some(n => n && (w === n || w.startsWith(`${n} -`) || w.startsWith(`${n} (`)));
}

export async function setDefensiveGrip(actor, weapon, on) {
  if (!actor?.isOwner || !weapon) return;
  const others = gripWeapons(actor).filter(n => norm(n) !== norm(weapon));
  await actor.update(flagUpdate(actor, FLAG, on ? [...others, weapon] : others));
}

const label = () => game.i18n.localize('ACP.grip.defensive');
const signed = n => (n >= 0 ? `+${n}` : `${n}`);
const row = (mod, text) => ({ mod, modText: signed(mod), modClass: mod < 0 ? 'neg' : 'pos', label: text });

/** What Defensive Grip does to an attack. args: { twoHanded, swing, dice? }; returns { hit, damage, rows }. */
export function gripAttack({ twoHanded, swing, dice = 0 }) {
  const desc = label();
  if (!twoHanded) {
    return {
      hit: [{ mod: -2, desc }],
      damage: [{ mod: 1, desc }],
      rows: [row(-2, game.i18n.localize('ACP.grip.toHit')), row(1, game.i18n.localize('ACP.grip.toDamage'))],
    };
  }
  if (swing) {
    const mod = Math.min(-2, -Math.max(0, Number(dice) || 0));
    return { hit: [], damage: [{ mod, desc }], rows: [row(mod, game.i18n.localize('ACP.grip.swingDamage'))] };
  }
  return { hit: [], damage: [], rows: [{ mod: 0, modText: '±0', modClass: '', label: game.i18n.localize('ACP.grip.noAttackChange') }] };
}

/** Parry with Defensive Grip: +1 from the front, -1 from the side. */
export function gripParry(side) {
  return side
    ? { mod: -1, desc: `${label()} (${game.i18n.localize('ACP.grip.fromSide')})` }
    : { mod: 1, desc: label() };
}
