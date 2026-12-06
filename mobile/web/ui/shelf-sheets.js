// SPDX-License-Identifier: GPL-3.0-or-later
// Shelves: put items on shelves, set their reading state, make a new shelf, rename or colour one.
// The data lives in lib/collections.js (IndexedDB 'lector-shelves'); main.js does the saving.
import { h } from '../../../src/shared/dom.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { segmented } from './controls.js';

export const SHELF_COLORS = Object.freeze({ ink: '#1D2433', blue: '#2F4FA3', teal: '#0F766E', green: '#3F7D3A', amber: '#B7791F', orange: '#C2561A', red: '#B3261E', plum: '#7A3E8E' });
const STATES = [['unread', 'Unread'], ['reading', 'Reading'], ['finished', 'Finished']];

/** A name box and a colour, for a new shelf or to change one. */
export function openShelfEditor({ title = 'New shelf', name = '', color = 'blue', confirm = 'Save', onSave, onDelete }) {
  return openSheet({
    title,
    small: true,
    build(body, api) {
      const field = h('input', { class: 'search-field boxed', attrs: { type: 'text', maxlength: '60', placeholder: 'Shelf name, like Favourites', 'aria-label': 'Shelf name', autocomplete: 'off', enterkeyhint: 'done' } });
      field.value = name;
      let chosen = color;
      const swatches = segmented({
        label: 'Colour',
        options: Object.entries(SHELF_COLORS).map(([value, swatch]) => ({ value, label: '', aria: value, swatch })),
        value: chosen,
        onChange: (v) => { chosen = v; },
      });
      swatches.classList.add('seg-swatches');
      const save = () => {
        const n = field.value.replace(/\s+/g, ' ').trim();
        if (!n) { field.focus(); return; }
        api.close();
        onSave(n, chosen);
      };
      field.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
      body.append(
        field,
        h('p', { class: 'set-sub', text: 'Colour' }), swatches,
        h('div', { class: 'sheet-actions', attrs: { style: 'margin-top:20px' } },
          h('button', { class: 'btn btn-secondary', attrs: { type: 'button' }, text: 'Cancel', on: { click: api.close } }),
          h('button', { class: 'btn btn-primary', attrs: { type: 'button' }, text: confirm, on: { click: save } })),
        onDelete ? h('div', { class: 'center', attrs: { style: 'margin-top:8px' } }, h('button', { class: 'btn-text is-danger-text', attrs: { type: 'button' }, text: 'Delete this shelf', on: { click: () => { api.close(); onDelete(); } } })) : null,
        onDelete ? h('p', { class: 'view-note center', text: 'The books stay in your library.' }) : null,
      );
      setTimeout(() => field.focus(), 260);
    },
  });
}

/**
 * Shelves and reading state for one or more library items.
 * @param {{count: number, collections: {id: string, name: string, color: string}[],
 *   membership: (id: string) => 'all'|'some'|'none', state: string|null,
 *   onToggle: (id: string, on: boolean) => void|Promise<void>, onState: (state: string) => void|Promise<void>, onNew: () => void}} o
 */
export function openShelfPicker(o) {
  return openSheet({
    title: o.count === 1 ? 'Shelves and status' : `Shelves and status for ${o.count} items`,
    build(body, api) {
      const list = h('ul', { class: 'action-list' });
      const paint = () => {
        list.replaceChildren(...o.collections.map((c) => {
          const m = o.membership(c.id);
          const btn = h('button', {
            class: 'action-row', attrs: { type: 'button', role: 'checkbox', 'aria-checked': m === 'all' ? 'true' : m === 'some' ? 'mixed' : 'false' },
            on: { click: async () => { await o.onToggle(c.id, m !== 'all'); paint(); } },
          },
          h('span', { class: 'chip-dot big', attrs: { 'data-color': c.color, 'aria-hidden': 'true' } }),
          h('span', { class: 'action-text' }, h('span', { class: 'action-label', text: c.name })),
          m === 'all' ? h('span', { class: 'action-check' }, icon('check', 22)) : m === 'some' ? h('span', { class: 'action-detail', text: 'Some' }) : null);
          return h('li', {}, btn);
        }));
      };
      paint();
      let state = o.state;
      const seg = segmented({ label: 'Reading state', options: STATES.map(([value, label]) => ({ value, label })), value: state ?? 'unread', onChange: async (v) => { state = v; await o.onState(v); } });
      body.append(
        h('h3', { class: 'label sheet-label', text: 'Reading state' }), seg,
        h('h3', { class: 'label sheet-label', text: 'Shelves' }),
        o.collections.length ? list : h('p', { class: 'sheet-text', text: 'No shelves yet. A shelf is a place to group books, like Favourites or For the train.' }),
        h('button', { class: 'btn btn-secondary btn-block', attrs: { type: 'button', style: 'margin-top:14px' }, on: { click: () => { api.close(); o.onNew(); } } }, icon('plus', 20), h('span', { text: 'New shelf' })),
      );
    },
  });
}
