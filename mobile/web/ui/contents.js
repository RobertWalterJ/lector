// SPDX-License-Identifier: GPL-3.0-or-later
// Contents panel: the PDF's own bookmarks when it has them, otherwise the headings found in the
// text (chapters in an EPUB, headings in a PDF), with page numbers when they are known. The one
// being read is marked. Tap to jump. A long list gets a search box.
import { h } from '../../../src/shared/dom.js';
import { contentsEntries, currentEntry } from '../lib/page-map.js';
import { openSheet } from './sheet.js';

/** Index of the heading containing sentence `index`, or -1. */
export function currentHeading(headings, index) {
  let at = -1;
  headings.forEach((hd, i) => { if (hd.sentenceIndex <= index) at = i; });
  return at;
}

const SEARCH_FROM = 12;

/** @param {{doc: object, index: number, onJump: (sentenceIndex: number) => void, pageMap?: object}} o */
export function openContents({ doc, index, onJump, pageMap }) {
  const entries = contentsEntries(doc, pageMap);
  return openSheet({
    title: 'Contents',
    build(body, api) {
      if (!entries.length) {
        body.append(h('p', { class: 'sheet-text', text: 'This text has no headings to jump between. Drag the bar under the text to move around.' }));
        return;
      }
      const base = Math.min(...entries.map((x) => x.level || 1));
      const now = currentEntry(entries, index);
      const list = h('ul', { class: 'toc' });
      const empty = h('p', { class: 'toc-empty', attrs: { hidden: true }, text: 'No headings match.' });
      let nowEl = null;
      const rows = entries.map((e, i) => {
        const depth = Math.min(3, Math.max(0, (e.level || 1) - base));
        const btn = h('button', {
          class: `toc-row depth-${depth}${i === now ? ' is-now' : ''}`,
          attrs: { type: 'button', ...(i === now ? { 'aria-current': 'true' } : {}) },
          on: { click: () => { api.close(); onJump(e.sentenceIndex, e); } },
        },
        h('span', { class: 'toc-text', text: e.text }),
        e.page ? h('span', { class: 'toc-page', text: `p. ${e.page}` }) : null,
        i === now ? h('span', { class: 'toc-now', text: 'Reading' }) : null);
        if (i === now) nowEl = btn;
        const li = h('li', {}, btn);
        list.append(li);
        return { li, key: e.text.toLowerCase() };
      });
      if (entries.length > SEARCH_FROM) {
        const input = h('input', { class: 'search-field boxed toc-search', attrs: { type: 'search', placeholder: 'Find a heading', 'aria-label': 'Find a heading', enterkeyhint: 'search', autocomplete: 'off', spellcheck: 'false' } });
        input.addEventListener('input', () => {
          const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
          let shown = 0;
          for (const r of rows) {
            const ok = words.every((w) => r.key.includes(w));
            r.li.hidden = !ok;
            if (ok) shown++;
          }
          empty.hidden = shown > 0;
        });
        body.append(input);
      }
      body.append(list, empty);
      requestAnimationFrame(() => nowEl?.scrollIntoView({ block: 'center' }));
    },
  });
}

/**
 * The book's own contents (foliate's table of contents): chapters and sub-chapters. Tap to go there.
 * @param {{toc: {label: string, href: string, level: number}[], now?: string, onGo: (href: string) => void}} o
 */
export function openBookContents({ toc, now = '', onGo }) {
  return openSheet({
    title: 'Contents',
    build(body, api) {
      if (!toc.length) {
        body.append(h('p', { class: 'sheet-text', text: 'This book has no contents list. Use Go to, or turn the pages.' }));
        return;
      }
      const base = Math.min(...toc.map((x) => x.level || 0));
      const list = h('ul', { class: 'toc' });
      let nowEl = null;
      for (const e of toc) {
        const depth = Math.min(3, Math.max(0, (e.level || 0) - base));
        const isNow = now && e.href === now;
        const btn = h('button', { class: `toc-row depth-${depth}${isNow ? ' is-now' : ''}`, attrs: { type: 'button', ...(isNow ? { 'aria-current': 'true' } : {}) }, on: { click: () => { api.close(); onGo(e.href); } } },
          h('span', { class: 'toc-text', text: e.label }));
        if (isNow) nowEl = btn;
        list.append(h('li', {}, btn));
      }
      body.append(list);
      requestAnimationFrame(() => nowEl?.scrollIntoView({ block: 'center' }));
    },
  });
}
