// SPDX-License-Identifier: GPL-3.0-or-later
// Find free books: Project Gutenberg and Standard Ebooks (both public domain). Browse what is popular or
// new, search, open a book's page, and add it to the library. The network is used only while this
// sheet is open, and only to reach those two sites (lib/catalogue.js).
import { h } from '../../../src/shared/dom.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { segmented } from './controls.js';

const SOURCE_KEY = 'lector-catalogue-source';

const COPY = {
  offline: "Couldn't reach the book site. Check your connection and try again.",
  http: "The book site didn't answer properly. Try again in a moment.",
  'bad-feed': "The book site sent something Lector couldn't read. Try again later.",
  blocked: "Lector only talks to Project Gutenberg and Standard Ebooks, so that link wasn't opened.",
  'no-epub': "This book doesn't have an EPUB to download.",
  'too-big': 'That book is too big to download here.',
  drm: 'That file is protected, so Lector cannot open it.',
};
/** Plain words for a catalogue or import error. */
export function catalogueErrorCopy(e) {
  return COPY[e?.code] ?? "That didn't work. Try again in a moment.";
}

const authorsOf = (e) => (e.authors?.length ? e.authors.join(', ') : '');

/**
 * @param {{catalogue: {popular: Function, latest: Function, search: Function, next: Function, details: Function},
 *   onAdd: (entry: object) => Promise<{id: string, already?: boolean}>, onOpen: (id: string) => void}} o
 */
export function openCatalogueSheet(o) {
  return openSheet({
    title: 'Find free books',
    build(body) {
      let source = 'gutenberg';
      try { source = localStorage.getItem(SOURCE_KEY) === 'standardebooks' ? 'standardebooks' : 'gutenberg'; } catch { /* default */ }
      let mode = 'popular'; // popular | latest | search
      let query = '';
      let feed = null;
      let entries = [];
      let token = 0;

      const sourceSeg = segmented({
        label: 'Where to look',
        options: [{ value: 'gutenberg', label: 'Gutenberg' }, { value: 'standardebooks', label: 'Standard Ebooks' }],
        value: source,
        onChange: (v) => { source = v; try { localStorage.setItem(SOURCE_KEY, v); } catch { /* not remembered */ } mode = query ? 'search' : 'popular'; load(); },
      });
      const field = h('input', { class: 'search-field boxed', attrs: { type: 'search', placeholder: 'Title or author', 'aria-label': 'Search free books', enterkeyhint: 'search', autocomplete: 'off', spellcheck: 'false' } });
      const searchBtn = h('button', { class: 'btn btn-primary cat-go', attrs: { type: 'submit' }, text: 'Search' });
      const form = h('form', { class: 'cat-search', on: { submit: (e) => { e.preventDefault(); query = field.value.trim(); mode = query ? 'search' : 'popular'; load(); } } }, field, searchBtn);
      const modes = h('div', { class: 'tabs cat-modes', attrs: { role: 'group', 'aria-label': 'Which books' } });
      const list = h('div', { class: 'cat-list' });
      const page = h('div', { class: 'cat-page', attrs: { hidden: true } });
      const browse = h('div', { class: 'cat-browse' }, h('p', { class: 'sheet-text', text: 'Free to read and free to keep. These books are in the public domain.' }), sourceSeg, form, modes, list);
      body.append(browse, page);

      const modeBtn = (id, label) => h('button', { class: `tab${mode === id ? ' on' : ''}`, attrs: { type: 'button', 'aria-pressed': String(mode === id) }, text: label, on: { click: () => { mode = id; query = ''; field.value = ''; load(); } } });
      const paintModes = () => {
        modes.replaceChildren(modeBtn('popular', source === 'gutenberg' ? 'Popular' : 'All books'), modeBtn('latest', 'New'), ...(mode === 'search' ? [h('span', { class: 'tab on', text: `Results for “${query}”` })] : []));
      };

      const busy = (text) => list.replaceChildren(h('div', { class: 'books-state' }, h('div', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }), h('p', { class: 'muted', text })));
      const fail = (e, retry) => list.replaceChildren(h('div', { class: 'books-state', attrs: { role: 'alert' } }, h('p', { class: 'state-title', text: catalogueErrorCopy(e) }), h('button', { class: 'btn btn-secondary', attrs: { type: 'button' }, text: 'Try again', on: { click: retry } })));

      const thumb = (e) => {
        const box = h('span', { class: 'cover cat-cover' });
        const src = e.thumbnail || e.cover;
        if (src) {
          const img = h('img', { attrs: { src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' } });
          img.addEventListener('error', () => box.replaceChildren(icon('book', 22)));
          box.append(img);
        } else box.append(icon('book', 22));
        return box;
      };
      const row = (e) => h('button', { class: 'cat-row', attrs: { type: 'button', 'aria-label': `${e.title}${authorsOf(e) ? `, ${authorsOf(e)}` : ''}` }, on: { click: () => show(e) } },
        thumb(e),
        h('span', { class: 'lib-text' }, h('span', { class: 'lib-title', text: e.title || 'Untitled' }), h('span', { class: 'lib-meta', text: authorsOf(e) || 'Unknown author' })),
        h('span', { class: 'action-chev' }, icon('chevron', 20)));

      function paintList() {
        const t = [];
        if (!entries.length) t.push(h('p', { class: 'empty-sub center', text: mode === 'search' ? `Nothing found for “${query}”. Try fewer words.` : 'Nothing to show here yet.' }));
        for (const e of entries) {
          if (e.subsection && !e.acquisitions?.length && !e.detail) continue; // a shelf, not a book
          t.push(row(e));
        }
        if (feed?.next) t.push(h('button', { class: 'btn btn-secondary btn-block cat-more', attrs: { type: 'button' }, text: 'Show more', on: { click: more } }));
        list.replaceChildren(...t);
      }

      async function load() {
        const t = ++token;
        paintModes();
        busy(mode === 'search' ? 'Searching…' : 'Getting the list…');
        try {
          const f = mode === 'search' ? await o.catalogue.search(source, query) : mode === 'latest' ? await o.catalogue.latest(source) : await o.catalogue.popular(source);
          if (t !== token) return;
          feed = f;
          entries = f.entries ?? [];
          paintList();
        } catch (e) {
          if (t === token) fail(e, load);
        }
      }
      async function more() {
        const t = token;
        const btn = list.querySelector('.cat-more');
        if (btn) { btn.disabled = true; btn.textContent = 'Getting more…'; }
        try {
          const f = await o.catalogue.next(feed);
          if (t !== token || !f) return;
          feed = f;
          entries = entries.concat(f.entries ?? []);
          paintList();
        } catch (e) {
          if (btn) { btn.disabled = false; btn.textContent = catalogueErrorCopy(e); }
        }
      }

      async function show(entry) {
        browse.hidden = true;
        page.hidden = false;
        const back = h('button', { class: 'btn-text cat-back', attrs: { type: 'button' }, on: { click: () => { page.hidden = true; browse.hidden = false; } } }, icon('back', 18), h('span', { text: 'Back to the list' }));
        const state = h('p', { class: 'view-note', attrs: { role: 'status', 'aria-live': 'polite' } });
        const add = h('button', { class: 'btn btn-primary btn-block', attrs: { type: 'button', disabled: true } }, icon('upload', 20), h('span', { text: 'Add to my library' }));
        const summary = h('p', { class: 'cat-summary', text: entry.summary || '' });
        const head = h('div', { class: 'cat-head' }, thumb(entry), h('div', { class: 'cat-head-text' }, h('h3', { class: 'cat-title', text: entry.title || 'Untitled' }), h('p', { class: 'lib-meta', text: authorsOf(entry) || 'Unknown author' })));
        page.replaceChildren(back, head, summary, add, state);
        let full = entry;
        try {
          full = await o.catalogue.details(entry);
          summary.textContent = full.summary || 'No description.';
          if (full.cover || full.thumbnail) head.firstChild.replaceWith(thumb(full));
        } catch { summary.textContent = entry.summary || 'No description.'; }
        if (!full.epub && !full.acquisitions?.some((a) => a.format === 'epub')) {
          add.disabled = true;
          state.textContent = COPY['no-epub'];
          return;
        }
        add.disabled = false;
        add.addEventListener('click', async () => {
          add.disabled = true;
          state.textContent = 'Downloading and adding it…';
          try {
            const r = await o.onAdd(full);
            add.replaceChildren(icon('check', 20), h('span', { text: r.already ? 'Already in your library' : 'In your library' }));
            state.textContent = '';
            const open = h('button', { class: 'btn btn-secondary btn-block', attrs: { type: 'button' }, text: 'Read it now', on: { click: () => o.onOpen(r.id) } });
            page.append(open);
          } catch (e) {
            add.disabled = false;
            state.textContent = catalogueErrorCopy(e);
          }
        });
      }

      load();
    },
  });
}
