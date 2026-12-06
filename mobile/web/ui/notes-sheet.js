// SPDX-License-Identifier: GPL-3.0-or-later
// Bookmarks and highlights for one item. Tap to jump; remove with the x; share as Markdown.
import { h } from '../../../src/shared/dom.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';

/**
 * @param {{load: () => Promise<object[]>, onJump: (sentence: number) => void, onRemove: (id: string) => Promise<void>,
 *   onExport: () => void, onShare?: (sentence: number) => void}} o
 */
export function openNotesSheet({ load, onJump, onRemove, onExport, onShare }) {
  return openSheet({
    title: 'Bookmarks and highlights',
    build(body, api) {
      const holder = h('div', {});
      body.append(holder);
      async function paint() {
        let rows = [];
        try { rows = await load(); } catch { rows = []; }
        holder.replaceChildren();
        if (!rows.length) {
          holder.append(h('p', { class: 'sheet-text', text: 'Nothing saved yet. Add a bookmark from the menu, or press and hold a sentence to highlight it.' }));
          return;
        }
        const group = (type, label) => {
          const list = rows.filter((r) => r.type === type);
          if (!list.length) return;
          holder.append(h('h3', { class: 'label sheet-label', text: label }), h('ul', { class: 'note-list' }, list.map((r) => h('li', { class: 'note-row' },
            h('button', { class: 'note-open', attrs: { type: 'button' }, on: { click: () => { api.close(); onJump(r.sentence); } } },
              h('span', { class: 'note-ic' }, icon(type === 'bookmark' ? 'bookmark' : 'highlight', 20)),
              h('span', { class: 'note-text' },
                h('span', { class: 'note-main', text: type === 'bookmark' ? (r.label || `Sentence ${r.sentence + 1}`) : r.text }),
                r.note ? h('span', { class: 'note-note', text: r.note }) : null)),
            type === 'highlight' && onShare ? h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Share this highlight' }, on: { click: () => { api.close(); onShare(r.sentence); } } }, icon('share', 20)) : null,
            h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Remove this one' }, on: { click: async () => { await onRemove(r.id); paint(); } } }, icon('x', 20))))));
        };
        group('bookmark', 'Bookmarks');
        group('highlight', 'Highlights');
        holder.append(h('div', { class: 'sheet-actions note-export' }, h('button', { class: 'btn btn-secondary', attrs: { type: 'button' }, on: { click: () => onExport() } }, icon('share', 20), h('span', { text: 'Share as Markdown' }))));
      }
      paint();
    },
  });
}

/** A small text box sheet for a highlight's note. */
export function openNoteEditor({ text, initial = '', onSave }) {
  return openSheet({
    title: 'Add a note',
    small: true,
    build(body, api) {
      const area = h('textarea', { class: 'paste note-area', attrs: { rows: 3, 'aria-label': 'Your note', placeholder: 'What do you want to remember?' } });
      area.value = initial;
      body.append(
        h('p', { class: 'note-quote', text: text.length > 160 ? `${text.slice(0, 157)}…` : text }),
        area,
        h('div', { class: 'sheet-actions', attrs: { style: 'margin-top:16px' } },
          h('button', { class: 'btn btn-secondary', attrs: { type: 'button' }, text: 'Cancel', on: { click: api.close } }),
          h('button', { class: 'btn btn-primary', attrs: { type: 'button' }, text: 'Save', on: { click: () => { api.close(); onSave(area.value.trim()); } } })),
      );
      setTimeout(() => area.focus(), 260);
    },
  });
}
