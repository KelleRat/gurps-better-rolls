/**
 * Critical hits and misses roll on RollTables the GM chooses (Game Settings → "Critical Tables"):
 * Critical Hit, Critical Head Blow (skull, face, eye), Critical Miss and Unarmed Critical Miss
 * (B556-557). The module ships no table text. A slot left empty uses the hit or miss table; with
 * none, the card shows only "Critical Hit" / "Critical Miss".
 */

import { MODULE_ID } from './ids.js';

const SETTING = 'criticalTables';

/** The four slots: their label, fallback slot and card look. */
export const CRITICAL_SLOTS = {
  hit: { label: 'ACP.crit.hitTable', cls: 'crit-hit', icon: 'fa-star' },
  head: { label: 'ACP.crit.headTable', fallback: 'hit', cls: 'crit-hit', icon: 'fa-star' },
  miss: { label: 'ACP.crit.missTable', cls: 'crit-miss', icon: 'fa-skull' },
  unarmed: { label: 'ACP.crit.unarmedTable', fallback: 'miss', cls: 'crit-miss', icon: 'fa-skull' },
};

function chosenTables() {
  try {
    return game.settings.get(MODULE_ID, SETTING) ?? {};
  } catch {
    return {};
  }
}

/** The RollTable for a slot (or its fallback), or null. */
async function tableFor(slot) {
  const chosen = chosenTables();
  for (const id of [slot, CRITICAL_SLOTS[slot]?.fallback].filter(Boolean)) {
    const uuid = chosen[id];
    if (!uuid) continue;
    try {
      const table = await fromUuid(uuid);
      if (table instanceof RollTable) return table;
    } catch (err) {
      console.warn(`${MODULE_ID} | Could not read the critical table ${uuid}`, err);
    }
    ui.notifications.warn(game.i18n.format('ACP.crit.missing', { table: game.i18n.localize(CRITICAL_SLOTS[id].label) }));
  }
  return null;
}

/**
 * Roll on a slot's table: { roll, data } for the card (data: title, cls, icon, formula, total,
 * text as HTML), or null when no table is set.
 * @param {'hit'|'head'|'miss'|'unarmed'} slot
 * @param {(roll: Roll) => Promise<string>} tooltipOf  the dice tooltip
 */
export async function rollCriticalTable(slot, tooltipOf) {
  const table = await tableFor(slot);
  if (!table) return null;
  const { roll, results } = await table.roll();
  if (!results.length) return null;
  const html = await Promise.all(results.map(result => result.getHTML()));
  const look = CRITICAL_SLOTS[slot];
  return {
    roll,
    data: {
      title: table.name,
      cls: look.cls,
      icon: look.icon,
      formula: roll.formula,
      total: roll.total,
      tooltip: await tooltipOf(roll),
      text: html.join(''),
    },
  };
}

/* -------------------------------------------- */
/*  Settings window                             */
/* -------------------------------------------- */

const { ApplicationV2 } = foundry.applications.api;
const escape = text => foundry.utils.escapeHTML(String(text ?? ''));

class CriticalTablesConfig extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: 'acp-critical-tables',
    tag: 'form',
    window: { title: 'ACP.crit.menuTitle', icon: 'fa-solid fa-table-list' },
    position: { width: 520, height: 'auto' },
    form: { handler: CriticalTablesConfig.#onSubmit, closeOnSubmit: true },
  };

  /** World tables, then those of RollTable compendiums. */
  async #options() {
    const options = [...(game.tables ?? [])]
      .map(table => ({ uuid: table.uuid, name: table.name, group: game.i18n.localize('ACP.crit.worldTables') }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const packs = [...(game.packs ?? [])].filter(pack => pack.documentName === 'RollTable');
    const indexes = await Promise.all(packs.map(pack => pack.getIndex().catch(() => [])));
    packs.forEach((pack, i) => {
      for (const entry of [...indexes[i]].sort((a, b) => a.name.localeCompare(b.name))) {
        options.push({ uuid: entry.uuid ?? `Compendium.${pack.collection}.RollTable.${entry._id}`, name: entry.name, group: pack.title });
      }
    });
    return options;
  }

  async _renderHTML() {
    const chosen = chosenTables();
    const options = await this.#options();
    const groups = [...new Set(options.map(o => o.group))];
    const select = slot => {
      const current = chosen[slot] ?? '';
      const known = options.some(o => o.uuid === current);
      const optgroups = groups.map(group => `<optgroup label="${escape(group)}">${options.filter(o => o.group === group)
        .map(o => `<option value="${escape(o.uuid)}" ${o.uuid === current ? 'selected' : ''}>${escape(o.name)}</option>`).join('')}</optgroup>`).join('');
      const fallback = CRITICAL_SLOTS[slot].fallback;
      const none = fallback
        ? game.i18n.format('ACP.crit.useFallback', { table: game.i18n.localize(CRITICAL_SLOTS[fallback].label) })
        : game.i18n.localize('ACP.crit.none');
      return `<select name="${slot}"><option value="">${escape(none)}</option>${optgroups}${
        current && !known ? `<option value="${escape(current)}" selected>${escape(current)}</option>` : ''}</select>`;
    };
    const rows = Object.entries(CRITICAL_SLOTS).map(([slot, { label }]) => `
      <div class="form-group">
        <label>${escape(game.i18n.localize(label))}</label>
        <div class="form-fields">${select(slot)}</div>
      </div>`).join('');
    return `
      <p class="hint">${escape(game.i18n.localize('ACP.crit.menuHint'))}</p>
      ${rows}
      <footer class="form-footer">
        <button type="submit"><i class="fa-solid fa-floppy-disk"></i> ${escape(game.i18n.localize('ACP.crit.save'))}</button>
      </footer>`;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
  }

  static async #onSubmit(_event, _form, formData) {
    const data = formData.object;
    const value = {};
    for (const slot of Object.keys(CRITICAL_SLOTS)) if (data[slot]) value[slot] = String(data[slot]);
    await game.settings.set(MODULE_ID, SETTING, value);
  }
}

export function registerCriticalTables() {
  game.settings.register(MODULE_ID, SETTING, {
    scope: 'world',
    config: false,
    type: Object,
    default: {},
  });
  game.settings.registerMenu(MODULE_ID, 'criticalTablesMenu', {
    name: 'ACP.crit.menuTitle',
    label: 'ACP.crit.menuLabel',
    hint: 'ACP.crit.menuHint',
    icon: 'fa-solid fa-table-list',
    type: CriticalTablesConfig,
    restricted: true,
  });
}
