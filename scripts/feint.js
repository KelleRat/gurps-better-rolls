/**
 * Feint: non-Observers always see the attack as a miss (chat-card.js), and the GM gets a secret
 * 3d6, rolled on the GM's client and whispered with no roll attached.
 */

import { MODULE_ID, moduleFlags } from './ids.js';
const SOCKET = `module.${MODULE_ID}`;
const SECRET_TEMPLATE = `modules/${MODULE_ID}/templates/feint-secret.hbs`;

const renderTpl = (path, data) =>
  (foundry.applications?.handlebars?.renderTemplate ?? globalThis.renderTemplate)(path, data);

/** Ask for the GM's secret feint roll. info: { speaker, attacker, weapon, mode?, target?, attack? } */
export async function requestFeintSecretRoll(info) {
  const gm = game.users.activeGM;
  // The GM rolls it themselves; with no GM connected it is rolled here (and hidden from players).
  if (game.user.isGM || !gm) return postFeintSecretRoll(info);
  game.socket.emit(SOCKET, { type: 'feintSecret', info });
}

async function postFeintSecretRoll(info) {
  const roll = await new Roll('3d6').evaluate();
  const gmIds = game.users.filter(u => u.isGM).map(u => u.id);
  const attack = info.attack;
  const content = await renderTpl(SECRET_TEMPLATE, {
    ...info,
    total: roll.total,
    rollHtml: await roll.render(),
    attackText: attack
      ? game.i18n.format(attack.success ? 'ACP.feint.attackMade' : 'ACP.feint.attackFailed', {
          target: attack.target,
          rolled: attack.rolled,
          margin: Math.abs(attack.margin),
        }) + (attack.crit ? ` (${attack.crit})` : '')
      : null,
  });
  // 3D dice for the GM only, never sent to anyone else.
  if (game.user.isGM) {
    try {
      await game.dice3d?.showForRoll(roll, game.user, false, [game.user.id]);
    } catch (err) {
      console.warn(`${MODULE_ID} | Dice So Nice could not show the feint roll`, err);
    }
  }
  await ChatMessage.create({
    speaker: info.speaker ?? ChatMessage.getSpeaker(),
    content,
    whisper: gmIds,
    // No `rolls`: a whispered message with a roll is listed for every player as a private roll.
    flags: { [MODULE_ID]: { feintSecret: { total: roll.total, roll: roll.toJSON() } } },
  });
}

export function registerFeintHooks() {
  Hooks.once('ready', () => {
    game.socket.on(SOCKET, data => {
      if (data?.type !== 'feintSecret' || !game.users.activeGM?.isSelf) return;
      postFeintSecretRoll(data.info ?? {}).catch(err => console.error(`${MODULE_ID} | Feint roll failed`, err));
    });
  });
  // Only GMs ever see the secret roll (a player only has it when no GM was connected to roll it).
  Hooks.on('renderChatMessageHTML', (message, html) => {
    if (!moduleFlags(message).feintSecret || game.user.isGM) return;
    const element = html instanceof HTMLElement ? html : html?.[0];
    if (!element) return;
    element.hidden = true;
    element.style.display = 'none';
  });
}
