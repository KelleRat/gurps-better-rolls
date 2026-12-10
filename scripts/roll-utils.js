/** Shared roll helpers: skipping Roll Confirmation, the Modifier Bucket, damage OTFs. */

/* Skip Roll Confirmation for this module's rolls (already confirmed in our dialog): while one runs,
 * the setting reads "off"; it is never changed. */
const CONFIRM_SETTING = { namespace: 'gurps', key: 'show-confirmation-roll-dialog' };
const TAGGED_SETTING = { namespace: 'gurps', key: 'use-tagged-modifiers' };
let confirmBypassDepth = 0;
let taggedBypassDepth = 0;
let confirmBypassInstalled = false;

function installConfirmBypass() {
  if (confirmBypassInstalled) return;
  confirmBypassInstalled = true;
  const settings = game.settings;
  const originalGet = settings.get;
  settings.get = function (namespace, key, ...rest) {
    if (confirmBypassDepth > 0 && namespace === CONFIRM_SETTING.namespace && key === CONFIRM_SETTING.key) {
      return false;
    }
    const value = originalGet.call(this, namespace, key, ...rest);
    if (taggedBypassDepth > 0 && namespace === TAGGED_SETTING.namespace && key === TAGGED_SETTING.key && value) {
      return { ...value, autoAdd: false };
    }
    return value;
  };
}

export async function withoutRollConfirmation(fn) {
  installConfirmBypass();
  confirmBypassDepth++;
  try {
    return await fn();
  } finally {
    confirmBypassDepth--;
  }
}

/** Run `fn` with the system's auto-added Effect Modifiers off (the setting is never changed). */
export async function withoutTaggedAutoAdd(fn) {
  installConfirmBypass();
  taggedBypassDepth++;
  try {
    return await fn();
  } finally {
    taggedBypassDepth--;
  }
}

/** Replace the bucket's contents with `list` and add `mods` on top. */
export function fillBucket(list, mods) {
  const bucket = GURPS.ModifierBucket;
  const stack = bucket.modifierStack;
  stack.modifierList = list;
  stack.sum();
  for (const m of mods) bucket.addModifier(m.mod, m.desc);
  bucket.refresh?.();
}

/** Run `fn` with only `mods` in the bucket; the bucket's own contents are put back afterwards. */
export async function withOnlyModifiers(mods, fn) {
  const bucket = GURPS.ModifierBucket;
  const stack = bucket?.modifierStack;
  if (!stack) return fn();
  const snapshot = foundry.utils.deepClone(stack.modifierList);
  try {
    fillBucket([], mods);
    return await withoutRollConfirmation(fn);
  } finally {
    stack.reset(snapshot);
    bucket.refresh?.();
  }
}

/** A click-event stand-in the system can read keys from and call preventDefault() on. */
export const eventLike = (event = {}) => ({
  type: 'click',
  shiftKey: !!event.shiftKey,
  ctrlKey: !!event.ctrlKey,
  metaKey: !!event.metaKey,
  altKey: false,
  data: {},
  preventDefault: () => {},
  stopPropagation: () => {},
});

/** Roll an OTF as the sheet buttons do, awaited; blind if asked or Ctrl/Cmd was held. */
export async function rollOtf(otf, actor, event = {}, blind = false) {
  const action = GURPS.parselink(otf)?.action;
  if (!action) return false;
  if (actor) GURPS.SetLastActor?.(actor);
  const blindroll = blind || !!(event.ctrlKey || event.metaKey);
  return GURPS.performAction({ ...action, blindroll }, actor, eventLike(event));
}

/** Roll an attack's damage OTF ("D:...") as the sheet does, awaited. */
export const rollDamageOtf = rollOtf;
