// SPDX-License-Identifier: GPL-3.0-or-later
// The Add sheet: paste text or a link, open a document, read what was copied, Play Books.
import { h } from '../../../src/shared/dom.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';

/** Shown when something shared from the Play Books app arrives: it is a short quote, not the book. */
export function openPlayBooksNotice({ onAnyway, anywayLabel = 'Read the quote anyway' }) {
  return openSheet({
    title: 'That is only a quote',
    small: true,
    build(body, api) {
      body.append(
        h('p', { class: 'about-text', text: 'Play Books shares only a short quote, not the book. To read a whole book in Lector, export it on a computer (see + then Bring in a book from Play Books).' }),
        h('div', { class: 'sheet-actions' },
          h('button', { class: 'btn btn-primary btn-block', attrs: { type: 'button' }, on: { click: () => api.close() } }, h('span', { text: 'Got it' })),
          h('button', { class: 'btn btn-secondary btn-block', attrs: { type: 'button' }, on: { click: () => { api.close(); onAnyway(); } } }, h('span', { text: anywayLabel }))),
      );
    },
  });
}

/** The book formats Lector opens (lib/book.js keeps the same list; a test checks they agree). */
export const BOOK_EXTENSIONS = Object.freeze(['epub', 'mobi', 'azw', 'azw3', 'prc', 'fb2', 'fbz', 'cbz']);
export const ACCEPT = `.pdf,${BOOK_EXTENSIONS.map((e) => `.${e}`).join(',')},.docx,.txt,.md,application/pdf,application/epub+zip,application/x-mobipocket-ebook,application/vnd.amazon.ebook,application/x-fictionbook+xml,application/vnd.comicbook+zip,application/x-cbz,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain`;

/**
 * @param {{onRead: (text: string) => void, onPickFile: () => void, onReadClipboard: () => void,
 *   readClipboard: () => Promise<string>, onGetBook: () => void, onConnect: () => void, onShowBooks: () => void, booksConnected: boolean,
 *   onFindBooks?: () => void, onScan?: () => void}} cb
 *   onScan is given only where the camera can be used (the Android app)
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
          rowOf('file', 'Open a document', 'PDF, book, Word or a text file', cb.onPickFile),
          cb.onFindBooks ? rowOf('book', 'Find free books', 'Project Gutenberg and Standard Ebooks', cb.onFindBooks) : null,
          cb.onScan ? rowOf('camera', 'Scan a page', 'Photograph a printed page and Lector reads it aloud', cb.onScan) : null,
          rowOf('clipboard', 'Read what I copied', 'Reads a link or text from your clipboard', cb.onReadClipboard),
          rowOf('external', 'Bring in a book from Play Books', 'On a computer, open play.google.com/books, choose a book\u2019s \u22EE menu, then Export as EPUB. Save it to Google Drive, then open it in Lector from Drive. Only books without copy protection can be exported.', cb.onGetBook),
          cb.booksConnected
            ? rowOf('book', 'Your Play Books library', 'Free and uploaded books you can read here', cb.onShowBooks)
            : rowOf('book', 'Connect Google Play Books', 'Shows your whole library, but needs one-time setup', cb.onConnect)),
      );
    },
  });
}
