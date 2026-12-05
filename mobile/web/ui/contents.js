// SPDX-License-Identifier: GPL-3.0-or-later
// Contents panel: the headings of the document (chapters in an EPUB, headings in a PDF, with page
// numbers when the blocks carry them). The one being read is marked. Tap to jump.
import { h } from '../../../src/shared/dom.js';
import { openSheet } from './sheet.js';

/** Index of the heading containing sentence `index`, or -1. */
export function currentHeading(headings, index) {
  let at = -1;
  headings.forEach((hd, i) => { if (hd.sentenceIndex <= index) at = i; });
  return at;
}

/** @param {{doc: object, index: number, onJump: (sentenceIndex: number) => void}} o */
export function openContents({ doc, index, onJump }) {
  const heads = doc.headings.filter((x) => x.text && x.sentenceIndex !== undefined);
  return openSheet({
    title: 'Contents',
    build(body, api) {
      if (!heads.length) {
        body.append(h('p', { class: 'sheet-text', text: 'This text has no headings to jump between. Drag the bar under the text to move around.' }));
        return;
      }
      const base = Math.min(...heads.map((x) => x.level || 1));
      const now = currentHeading(heads, index);
      const list = h('ul', { class: 'toc' });
      let nowEl = null;
      heads.forEach((hd, i) => {
        const page = doc.blocks[hd.blockIndex]?.page;
        const depth = Math.min(3, Math.max(0, (hd.level || 1) - base));
        const btn = h('button', {
          class: `toc-row depth-${depth}${i === now ? ' is-now' : ''}`,
          attrs: { type: 'button', ...(i === now ? { 'aria-current': 'true' } : {}) },
          on: { click: () => { api.close(); onJump(hd.sentenceIndex); } },
        },
        h('span', { class: 'toc-text', text: hd.text }),
        page ? h('span', { class: 'toc-page', text: `p. ${page}` }) : null,
        i === now ? h('span', { class: 'toc-now', text: 'Reading' }) : null);
        if (i === now) nowEl = btn;
        list.append(h('li', {}, btn));
      });
      body.append(list);
      requestAnimationFrame(() => nowEl?.scrollIntoView({ block: 'center' }));
    },
  });
}
