// SPDX-License-Identifier: GPL-3.0-or-later
// A short bottom sheet of 56 px rows: the overflow menu, the long-press actions, the sleep timer.
// Row kinds: action (icon, label, detail), choice (radio), switch.
import { h } from '../../../src/shared/dom.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { switchControl } from './controls.js';

/**
 * A `{heading}` item starts a labelled group; an item with `separated` has space and a rule above it (the destructive row).
 * @param {{title: string, intro?: string, items: Array<{heading?: string, separated?: boolean, icon?: string, label: string, detail?: string, danger?: boolean, disabled?: boolean,
 *   onSelect?: () => void, keepOpen?: boolean, checked?: boolean, switch?: {value: boolean, onChange: (v: boolean) => void}}>, radio?: boolean}} o
 */
export function openActionList({ title, intro = '', items, radio = false }) {
  return openSheet({
    title,
    small: true,
    build(body, api) {
      if (intro) body.append(h('p', { class: 'sheet-text', text: intro }));
      const list = h('ul', { class: 'action-list', attrs: radio ? { role: 'radiogroup', 'aria-label': title } : {} });
      for (const it of items) {
        if (it.heading) {
          list.append(h('li', { class: 'action-group', attrs: { role: 'presentation' } }, h('span', { class: 'label', text: it.heading })));
          continue;
        }
        if (it.switch) {
          const sw = switchControl({ label: it.label, value: it.switch.value, onChange: it.switch.onChange });
          list.append(h('li', { class: it.separated ? 'is-separated' : '' }, h('div', { class: 'action-row' },
            it.icon ? h('span', { class: 'action-icon' }, icon(it.icon, 22)) : null,
            h('span', { class: 'action-text' }, h('span', { class: 'action-label', text: it.label }), it.detail ? h('span', { class: 'action-detail', text: it.detail }) : null),
            sw)));
          continue;
        }
        const btn = h('button', {
          class: `action-row${it.danger ? ' is-danger' : ''}`,
          attrs: { type: 'button', disabled: it.disabled, ...(radio ? { role: 'radio', 'aria-checked': String(Boolean(it.checked)) } : {}) },
          on: { click: () => { if (!it.keepOpen) api.close(); it.onSelect?.(); } },
        },
        it.icon ? h('span', { class: 'action-icon' }, icon(it.icon, 22)) : null,
        h('span', { class: 'action-text' }, h('span', { class: 'action-label', text: it.label }), it.detail ? h('span', { class: 'action-detail', text: it.detail }) : null),
        radio && it.checked ? h('span', { class: 'action-check' }, icon('check', 22)) : null);
        list.append(h('li', { class: it.separated ? 'is-separated' : '' }, btn));
      }
      body.append(list);
    },
  });
}
