// SPDX-License-Identifier: GPL-3.0-or-later
// The small picture for a library item in Up next: its cover when it has one, else an icon for what it is.
import { h } from '../../../src/shared/dom.js';
import { icon } from './icons.js';
import { shelfKindOf } from '../lib/history.js';

const KIND_ICON = { document: 'file', url: 'globe', text: 'text' };

/** "Book" or "Paper", the same split as the library tabs. */
export function kindLabel(it) {
  return shelfKindOf(it) === 'books' ? 'Book' : 'Paper';
}

/** A tile: `cls` sets the size (see .qtile in app.css). */
export function itemTile(it, cls = '', iconSize = 20) {
  const kind = it.book ? 'book' : (KIND_ICON[it.kind] ?? 'text');
  if (it.cover) {
    const img = h('img', { class: 'qtile-cover', attrs: { src: it.cover, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' } });
    const t = h('span', { class: `qtile has-cover ${cls}`.trim(), attrs: { 'aria-hidden': 'true' } }, img);
    img.addEventListener('error', () => { t.classList.remove('has-cover'); t.replaceChildren(icon('book', iconSize)); });
    return t;
  }
  return h('span', { class: `qtile ${cls}`.trim(), attrs: { 'aria-hidden': 'true' } }, icon(kind, iconSize));
}
