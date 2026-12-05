// SPDX-License-Identifier: GPL-3.0-or-later
// Search in text: type, see matches with a snippet, tap one to jump to its sentence.
import { h } from '../../../src/shared/dom.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';

/** @param {{find: (q: string) => Array<{sentenceIndex: number, snippet: string}>, onJump: (i: number) => void}} o */
export function openSearchSheet({ find, onJump }) {
  return openSheet({
    title: 'Search in text',
    build(body, api) {
      const input = h('input', { class: 'search-field boxed', attrs: { type: 'search', placeholder: 'Word or phrase', 'aria-label': 'Search in this text', enterkeyhint: 'search', autocomplete: 'off', spellcheck: 'false' } });
      const status = h('p', { class: 'search-status', attrs: { role: 'status', 'aria-live': 'polite' } });
      const list = h('ul', { class: 'result-list' });
      let timer = 0;
      const run = () => {
        const q = input.value.trim();
        list.replaceChildren();
        if (q.length < 2) { status.textContent = q ? 'Keep typing.' : ''; return; }
        const hits = find(q);
        status.textContent = hits.length ? `${hits.length}${hits.length >= 500 ? '+' : ''} ${hits.length === 1 ? 'match' : 'matches'}` : 'No matches.';
        for (const m of hits.slice(0, 200)) {
          list.append(h('li', {}, h('button', { class: 'result-row', attrs: { type: 'button' }, on: { click: () => { api.close(); onJump(m.sentenceIndex); } } },
            h('span', { class: 'result-snippet', text: m.snippet }),
            h('span', { class: 'action-chev' }, icon('chevron', 18)))));
        }
      };
      input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 180); });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); run(); input.blur(); } });
      body.append(input, status, list);
      setTimeout(() => input.focus(), 260);
    },
  });
}
