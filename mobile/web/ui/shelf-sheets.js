// SPDX-License-Identifier: GPL-3.0-or-later
// Shelves: put items on shelves, set their reading state, make a new shelf, rename or colour one.
// The data lives in lib/collections.js (IndexedDB 'lector-shelves'); main.js does the saving.
import { h } from '../../../src/shared/dom.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { segmented } from './controls.js';

export const SHELF_COLORS = Object.freeze({ ink: '#1D2433', blue: '#2F4FA3', teal: '#0F766E', green: '#3F7D3A', amber: '#B7791F', orange: '#C2561A', red: '#B3261E', plum: '#7A3E8E' });
const STATES = [['unread', 'Not started'], ['reading', 'In progress'], ['finished', 'Finished']];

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
        ...(onDelete ? [
          h('div', { class: 'center', attrs: { style: 'margin-top:8px' } }, h('button', { class: 'btn-text is-danger-text', attrs: { type: 'button' }, text: 'Delete this shelf', on: { click: () => { api.close(); onDelete(); } } })),
          h('p', { class: 'view-note center', text: 'The books stay in your library.' }),
        ] : []),
      );
      setTimeout(() => field.focus(), 260);
    },
  });
}

/** The colour a new shelf gets when it is made from the picker: the first one no shelf uses yet. */
export function nextShelfColor(collections) {
  const used = new Set(collections.map((c) => c.color));
  const order = ['blue', 'teal', 'amber', 'plum', 'green', 'orange', 'red', 'ink'];
  return order.find((c) => !used.has(c)) ?? order[collections.length % order.length];
}

/**
 * Add one or more library items to shelves, and set their reading state.
 * Each shelf is a row with its colour, name, how many items it holds and a tick. The last row makes a new
 * shelf (a name box opens in place) and ticks it for these items at once.
 * @param {{count: number, collections: {id: string, name: string, color: string}[],
 *   countOf?: (id: string) => number, membership: (id: string) => 'all'|'some'|'none', state: string|null,
 *   onToggle: (id: string, on: boolean) => void|Promise<void>, onState: (state: string) => void|Promise<void>,
 *   onCreate?: (name: string) => Promise<{id: string, name: string, color: string} | null>, onNew?: () => void}} o
 */
export function openShelfPicker(o) {
  return openSheet({
    title: o.count === 1 ? 'Add to shelf' : `Add ${o.count} items to shelf`,
    small: true,
    build(body, api) {
      const cols = [...o.collections];
      const list = h('ul', { class: 'action-list pick-list' });
      const none = h('p', { class: 'sheet-text', text: 'No shelves yet. A shelf is a place to group papers and books, like Favourites or For the train.' });
      const say = h('p', { class: 'visually-hidden', attrs: { role: 'status', 'aria-live': 'polite' } });
      const itemsText = (n) => `${n} ${n === 1 ? 'item' : 'items'}`;
      const newRow = h('li', { class: 'pick-new' });
      const paintNew = (open = false) => {
        if (!open) {
          newRow.replaceChildren(h('button', { class: 'action-row', attrs: { type: 'button' }, on: { click: () => (o.onCreate ? paintNew(true) : (api.close(), o.onNew?.())) } },
            h('span', { class: 'pick-plus', attrs: { 'aria-hidden': 'true' } }, icon('plus', 18)),
            h('span', { class: 'action-text' }, h('span', { class: 'action-label', text: 'New shelf' }))));
          return;
        }
        const field = h('input', { class: 'search-field boxed', attrs: { type: 'text', maxlength: '60', placeholder: 'Shelf name, like Favourites', 'aria-label': 'New shelf name', autocomplete: 'off', enterkeyhint: 'done' } });
        const make = async () => {
          const name = field.value.replace(/\s+/g, ' ').trim();
          if (!name) { field.focus(); return; }
          field.disabled = true;
          try {
            const made = await o.onCreate(name);
            if (made && !cols.some((c) => c.id === made.id)) cols.push(made);
            if (made) say.textContent = `${made.name} made, and these items are on it.`;
          } catch { /* the caller says what went wrong */ }
          paint();
          paintNew(false);
          list.lastElementChild?.previousElementSibling?.querySelector('button')?.focus({ preventScroll: true });
        };
        field.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); make(); }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); paintNew(false); newRow.querySelector('button')?.focus(); }
        });
        newRow.replaceChildren(h('div', { class: 'pick-make' }, field, h('button', { class: 'btn btn-primary pick-make-btn', attrs: { type: 'button' }, text: 'Make', on: { click: make } })));
        field.focus();
        newRow.scrollIntoView?.({ block: 'nearest' });
      };
      const paint = () => {
        none.hidden = cols.length > 0;
        list.replaceChildren(...cols.map((c) => {
          const m = o.membership(c.id);
          const n = o.countOf ? o.countOf(c.id) : null;
          const btn = h('button', {
            class: 'action-row pick-row', attrs: { type: 'button', role: 'checkbox', 'aria-checked': m === 'all' ? 'true' : m === 'some' ? 'mixed' : 'false' },
            on: { click: async () => { await o.onToggle(c.id, m !== 'all'); paint(); } },
          },
          h('span', { class: 'chip-dot big', attrs: { 'aria-hidden': 'true' }, ...(String(c.color).startsWith('#') ? { attrs: { 'aria-hidden': 'true', style: `--shelf:${c.color}` } } : { data: { color: c.color } }) }),
          h('span', { class: 'action-text' },
            h('span', { class: 'action-label', text: c.name }),
            n === null ? null : h('span', { class: 'action-detail', text: itemsText(n) })),
          h('span', { class: `check pick-check${m === 'none' ? '' : ' on'}`, attrs: { 'aria-hidden': 'true' } }, m === 'all' ? icon('check', 18) : m === 'some' ? h('span', { class: 'pick-mixed' }) : null));
          return h('li', {}, btn);
        }), newRow);
      };
      paintNew(false);
      paint();
      let state = o.state;
      const seg = segmented({ label: 'Reading state', options: STATES.map(([value, label]) => ({ value, label })), value: state ?? 'unread', onChange: async (v) => { state = v; await o.onState(v); } });
      body.append(
        none,
        list,
        h('h3', { class: 'label sheet-label pick-state-label', text: 'Reading state' }), seg,
        say,
      );
    },
  });
}
