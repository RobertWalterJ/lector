// SPDX-License-Identifier: GPL-3.0-or-later
// One quiet message at the bottom of the screen, with an optional action (Undo). Polite live region.
import { h } from '../../../src/shared/dom.js';

let el = null;
let timer = 0;
let current = null;

function ensure() {
  if (el) return el;
  el = h('div', { class: 'toast', attrs: { role: 'status', 'aria-live': 'polite', hidden: true } });
  document.body.append(el);
  return el;
}

export function hideToast() {
  clearTimeout(timer);
  if (el) el.hidden = true;
  const c = current;
  current = null;
  c?.onExpire?.();
}

/**
 * @param {string} message
 * @param {{label?: string, onAction?: () => void, onExpire?: () => void, ms?: number}} [o]
 */
export function toast(message, o = {}) {
  const e = ensure();
  if (current) {
    const prev = current;
    current = null;
    prev.onExpire?.();
  }
  clearTimeout(timer);
  e.replaceChildren(h('span', { class: 'toast-text', text: message }));
  if (o.label) {
    e.append(h('button', {
      class: 'toast-action',
      attrs: { type: 'button' },
      text: o.label,
      on: { click: () => { current = null; clearTimeout(timer); e.hidden = true; o.onAction?.(); } },
    }));
  }
  current = o.onExpire ? { onExpire: o.onExpire } : null;
  e.hidden = false;
  timer = setTimeout(hideToast, o.ms ?? (o.label ? 7000 : 4500));
}
