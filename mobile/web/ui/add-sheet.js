// SPDX-License-Identifier: GPL-3.0-or-later
// The Add sheet: paste text or a link, open a document, read what was copied, Play Books.
import { h } from '../../../src/shared/dom.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';

export const ACCEPT = '.pdf,.epub,.docx,.txt,.md,application/pdf,application/epub+zip,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain';

/**
 * @param {{onRead: (text: string) => void, onPickFile: () => void, onReadClipboard: () => void,
 *   readClipboard: () => Promise<string>, onGetBook: () => void, onConnect: () => void, onShowBooks: () => void, booksConnected: boolean}} cb
 */
export function openAddSheet(cb) {
  return openSheet({
    title: 'Add to your library',
    build(body, api) {
      const field = h('textarea', {
        class: 'paste',
        attrs: { id: 'paste', rows: 4, placeholder: 'Paste text or a web link', 'aria-label': 'Paste text or a web link', autocapitalize: 'sentences', spellcheck: 'false' },
      });
      const readBtn = h('button', { class: 'btn btn-primary btn-block', attrs: { type: 'button', disabled: true }, text: 'Read aloud' });
      const sync = () => { readBtn.disabled = !field.value.trim(); };
      field.addEventListener('input', sync);
      readBtn.addEventListener('click', () => {
        const text = field.value.trim();
        if (!text) return;
        api.close();
        cb.onRead(text);
      });
      const pasteBtn = h('button', { class: 'btn-text paste-from', attrs: { type: 'button' }, on: {
        click: async () => {
          try {
            const t = await cb.readClipboard();
            if (t) { field.value = t; sync(); field.focus(); }
          } catch { /* nothing to paste */ }
        },
      } }, icon('clipboard', 18), h('span', { text: 'Paste from clipboard' }));

      const rowOf = (ic, label, detail, fn) => h('li', {}, h('button', { class: 'action-row', attrs: { type: 'button' }, on: { click: () => { api.close(); fn(); } } },
        h('span', { class: 'action-icon' }, icon(ic, 22)),
        h('span', { class: 'action-text' }, h('span', { class: 'action-label', text: label }), detail ? h('span', { class: 'action-detail', text: detail }) : null),
        h('span', { class: 'action-chev' }, icon('chevron', 20))));

      body.append(
        h('label', { class: 'visually-hidden', attrs: { for: 'paste' }, text: 'Paste text or a web link' }),
        field,
        h('div', { class: 'paste-tools' }, pasteBtn),
        readBtn,
        h('h3', { class: 'label sheet-label', text: 'Or add from' }),
        h('ul', { class: 'action-list' },
          rowOf('file', 'Open a document', 'PDF, EPUB, Word or a text file', cb.onPickFile),
          rowOf('clipboard', 'Read what I copied', 'Reads a link or text from your clipboard', cb.onReadClipboard),
          rowOf('external', 'Get a book from Play Books', 'Opens Play Books in Chrome. Export a book as EPUB or PDF and it opens in Lector.', cb.onGetBook),
          cb.booksConnected
            ? rowOf('book', 'Your Play Books library', 'Free and uploaded books you can read here', cb.onShowBooks)
            : rowOf('book', 'Connect Google Play Books', 'Shows your whole library, but needs one-time setup', cb.onConnect)),
      );
    },
  });
}
