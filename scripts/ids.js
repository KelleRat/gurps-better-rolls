/**
 * The module's id and its old one ("alternative-combat-page"). Old data is moved once
 * (migration.js); chat messages, unlinked tokens and compendiums are read from both.
 */

export const MODULE_ID = 'gurps-better-rolls';
export const OLD_MODULE_ID = 'alternative-combat-page';

/** This module's flags on a document (or its data), over those saved under the old id. */
export function moduleFlags(doc) {
  const flags = doc?.flags ?? {};
  const old = flags[OLD_MODULE_ID];
  const own = flags[MODULE_ID];
  return old ? { ...old, ...(own ?? {}) } : (own ?? {});
}

/** Update data that removes a flag of a scope. */
export function flagDeletion(scope, key, prefix = '') {
  const ForcedDeletion = foundry.data.operators?.ForcedDeletion;
  if (ForcedDeletion) return { [`${prefix}flags.${scope}.${key}`]: ForcedDeletion.create() };
  return { [`${prefix}flags.${scope}.-=${key}`]: null };
}

/** Update setting this module's flag (undefined removes it), also removing the old id's. */
export function flagUpdate(doc, key, value) {
  const update = value === undefined ? flagDeletion(MODULE_ID, key) : { [`flags.${MODULE_ID}.${key}`]: value };
  if (doc?.flags?.[OLD_MODULE_ID]?.[key] !== undefined) Object.assign(update, flagDeletion(OLD_MODULE_ID, key));
  return update;
}
