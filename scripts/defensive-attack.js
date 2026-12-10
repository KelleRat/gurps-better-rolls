/**
 * Defensive Attack (MA100): +1 Parry/Block until your next turn, as a hidden Active Effect. Removed
 * at your next turn, when combat ends, or by a new Defensive Attack.
 */

import { MODULE_ID, moduleFlags } from './ids.js';
const FLAG = 'defensiveAttack';
const ICON = 'icons/svg/shield.svg';

/** This module's Defensive Attack effects on an actor. */
export function defensiveEffects(actor) {
  return (actor?.effects ?? []).filter(e => moduleFlags(e)[FLAG]);
}

/** The modifier text, worded by the system: "to Parry/Block (Defensive)". */
const modifierLabel = () => game.i18n.localize('GURPS.modifiers_.defensiveDefense');

/** Effects being deleted right now: a second request for the same one would fail. */
const deleting = new Set();

async function removeEffects(effects) {
  for (const effect of effects) {
    const actor = effect.parent;
    // Only delete what still exists and isn't already on its way out.
    if (!actor?.effects?.has?.(effect.id) || deleting.has(effect.uuid)) continue;
    deleting.add(effect.uuid);
    try {
      await actor.deleteEmbeddedDocuments('ActiveEffect', [effect.id]);
    } catch (err) {
      if (actor.effects?.has?.(effect.id)) console.warn(`${MODULE_ID} | Could not remove ${effect.name}`, err);
    } finally {
      deleting.delete(effect.uuid);
    }
  }
}

/** Give `actor` the Defensive Attack bonus until its next turn. */
export async function applyDefensiveAttack(actor) {
  if (!actor?.isOwner) return;
  await removeEffects(defensiveEffects(actor)); // never stacks: a new one replaces the old

  const combat = game.combat?.started ? game.combat : null;
  const combatant = combat?.combatants?.find(c => c.actor?.id === actor.id || c.actorId === actor.id) ?? null;
  const id = foundry.utils.randomID();
  const name = game.i18n.localize('ACP.defensive.effect');

  await actor.createEmbeddedDocuments(
    'ActiveEffect',
    [
      {
        _id: id,
        name,
        img: ICON,
        description: game.i18n.localize('ACP.defensive.description'),
        changes: [
          {
            key: 'system.conditions.usermods',
            mode: CONST.ACTIVE_EFFECT_MODES.ADD,
            // @eft:<id> marks it as coming from this effect, as the system expects (it never
            // saves such entries into the character's own list).
            value: `+1 ${modifierLabel()} #parry #block @eft:${id}`,
          },
        ],
        // No duration: an effect with one counts as temporary, which puts its icon on the token and
        // lets Foundry expire it too. This module removes it at the start of the next turn instead.
        flags: {
          [MODULE_ID]: {
            [FLAG]: {
              combatId: combat?.id ?? null,
              combatantId: combatant?.id ?? null,
              round: combat?.round ?? null,
              turn: combat?.turn ?? null,
            },
          },
        },
      },
    ],
    { keepId: true }
  );
}

/** One client removes expired effects: the active GM, or (no GM online) the actor's owner. */
function isResponsible(actor) {
  const gm = game.users.activeGM;
  return gm ? gm.isSelf : !!actor?.isOwner;
}

/** Remove the bonus when its owner's next turn starts, and when the combat ends. */
export function registerDefensiveAttackHooks() {
  Hooks.on('updateCombat', (combat, changes) => {
    if (!('turn' in changes) && !('round' in changes)) return;
    const actor = combat.combatant?.actor;
    if (!actor || !isResponsible(actor)) return;

    const expired = defensiveEffects(actor).filter(effect => {
      const info = moduleFlags(effect)[FLAG] ?? {};
      if (info.combatId !== combat.id || info.round === null) return true; // made outside this combat
      return combat.round > info.round || (combat.round === info.round && combat.turn > info.turn);
    });
    if (expired.length) removeEffects(expired);
  });

  Hooks.on('deleteCombat', combat => {
    for (const combatant of combat.combatants ?? []) {
      const actor = combatant.actor;
      if (!actor || !isResponsible(actor)) continue;
      const ended = defensiveEffects(actor).filter(e => moduleFlags(e)[FLAG]?.combatId === combat.id);
      if (ended.length) removeEffects(ended);
    }
  });
}
