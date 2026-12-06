// SPDX-License-Identifier: GPL-3.0-or-later
// "Go to page": a number field and a button. Jumps to the first sentence on that page.
import { h } from '../../../src/shared/dom.js';
import { openSheet } from './sheet.js';

/** @param {{pages: number, page: number, onGo: (page: number) => void}} o */
export function openGoToPage({ pages, page, onGo }) {
  return openSheet({
    title: 'Go to page',
    small: true,
    build(body, api) {
      const input = h('input', { class: 'search-field boxed', attrs: { type: 'number', inputmode: 'numeric', min: 1, max: pages, placeholder: String(page || 1), 'aria-label': `Page number, 1 to ${pages}`, enterkeyhint: 'go' } });
      const status = h('p', { class: 'search-status', attrs: { role: 'status', 'aria-live': 'polite' }, text: `This document has ${pages} ${pages === 1 ? 'page' : 'pages'}.` });
      const go = () => {
        const n = Math.round(Number(input.value));
        if (!Number.isFinite(n) || n < 1 || n > pages) {
          status.textContent = `Pick a page from 1 to ${pages}.`;
          input.focus();
          return;
        }
        api.close();
        onGo(n);
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      body.append(
        h('div', { class: 'goto-row' }, input, h('button', { class: 'btn btn-primary', attrs: { type: 'button' }, text: 'Go', on: { click: go } })),
        status,
      );
      setTimeout(() => input.focus(), 260);
    },
  });
}
