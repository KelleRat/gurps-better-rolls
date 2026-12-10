/**
 * Moves data from the old id ("alternative-combat-page"): per user, their settings and chosen
 * attack modes; once by the GM, world settings and characters' flags and effects. Illumination
 * is moved by GURPS: Light.
 */

import { MODULE_ID, OLD_MODULE_ID, flagDeletion } from './ids.js';

const WORLD_SETTINGS = ['enabled', 'showBucket', 'hideRollDetails', 'blindSenses'];
const CLIENT_SETTINGS = ['skillDialog', 'chatOtf', 'defenseDialog', 'attackDialog'];
const MODE_PREFIX = '.mode.';

function parsed(value) {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value; // a plain string
  }
}

const storedWorld = key => game.settings.storage.get('world')?.find?.(s => s.key === key);

async function moveWorldSettings() {
  let count = 0;
  for (const key of WORLD_SETTINGS) {
    const old = storedWorld(`${OLD_MODULE_ID}.${key}`);
    if (!old || storedWorld(`${MODULE_ID}.${key}`)) continue;
    await game.settings.set(MODULE_ID, key, parsed(old.value));
    count++;
  }
  return count;
}

// The user's own settings and choices, kept in this browser.
async function moveClientData() {
  for (const key of CLIENT_SETTINGS) {
    const old = localStorage.getItem(`${OLD_MODULE_ID}.${key}`);
    if (old === null) continue;
    if (localStorage.getItem(`${MODULE_ID}.${key}`) === null) await game.settings.set(MODULE_ID, key, parsed(old));
    localStorage.removeItem(`${OLD_MODULE_ID}.${key}`);
  }
  const oldPrefix = OLD_MODULE_ID + MODE_PREFIX;
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(oldPrefix)) keys.push(key);
  }
  for (const key of keys) {
    const newKey = MODULE_ID + MODE_PREFIX + key.slice(oldPrefix.length);
    if (localStorage.getItem(newKey) === null) localStorage.setItem(newKey, localStorage.getItem(key));
    localStorage.removeItem(key);
  }
}

/** Update data moving every old flag of a document's data to this module (prefix: where its flags are). */
function flagMove(flags, prefix = '') {
  const old = flags?.[OLD_MODULE_ID];
  if (!old || typeof old !== 'object') return null;
  const own = flags?.[MODULE_ID] ?? {};
  const update = {};
  for (const [key, value] of Object.entries(old)) {
    if (own[key] === undefined) update[`${prefix}flags.${MODULE_ID}.${key}`] = value;
    Object.assign(update, flagDeletion(OLD_MODULE_ID, key, prefix));
  }
  return Object.keys(update).length ? update : null;
}

function embeddedMoves(collection) {
  const updates = [];
  for (const doc of collection ?? []) {
    const update = flagMove(doc.flags);
    if (update) updates.push({ _id: doc.id, ...update });
  }
  return updates;
}

async function moveDocuments() {
  let count = 0;
  for (const actor of game.actors ?? []) {
    const effects = embeddedMoves(actor.effects);
    if (effects.length) await actor.updateEmbeddedDocuments('ActiveEffect', effects, { render: false });
    const update = flagMove(actor.flags);
    if (update) await actor.update(update, { render: false });
    if (effects.length || update) count++;
  }
  return count;
}

export function registerMigration() {
  Hooks.once('ready', async () => {
    try {
      await moveClientData();
    } catch (error) {
      console.warn(`${MODULE_ID} | Could not move this browser's settings`, error);
    }
    if (!game.user.isGM || !(game.users.activeGM?.isSelf ?? true)) return;
    try {
      const settings = await moveWorldSettings();
      const docs = await moveDocuments();
      if (settings || docs) console.log(`${MODULE_ID} | Moved from Alternative Combat Page: ${settings} setting(s), ${docs} actor(s)`);
    } catch (error) {
      console.error(`${MODULE_ID} | Could not move data from Alternative Combat Page`, error);
    }
  });
}
