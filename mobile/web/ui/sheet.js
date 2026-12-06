// SPDX-License-Identifier: GPL-3.0-or-later
// Bottom sheets: a stack, so the Licences view can open over Voice and look. The Android back
// button closes the top one (see closeTop). Each sheet is role="dialog" aria-modal="true".
import { h } from '../../../src/shared/dom.js';
import { icon } from './icons.js';

const stack = [];
let uid = 0;

export function hasSheet() {
  return stack.length > 0;
}

export function closeTop() {
  const top = stack.at(-1);
  if (!top) return false;
  top.close();
  return true;
}

/**
 * @param {{title: string, small?: boolean, build: (body: HTMLElement, api: {close: () => void, setSub: (t: string) => void, setHeadAction: (el: HTMLElement | null) => void}) => void, onClose?: () => void}} o
 */
export function openSheet({ title, small = false, build, onClose }) {
  const root = document.getElementById('sheet-root');
  const opener = document.activeElement;
  const titleId = `sheet-title-${++uid}`;
  const body = h('div', { class: 'sheet-body' });
  const closeBtn = h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Close' } }, icon('x', 22));
  const sub = h('p', { class: 'sheet-sub', attrs: { hidden: true } });
  const headSlot = h('div', { class: 'sheet-head-slot' });
  const sheet = h('div', { class: `sheet${small ? ' sheet-small' : ''}`, attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: '-1' } },
    h('div', { class: 'sheet-grab', attrs: { 'aria-hidden': 'true' } }),
    h('div', { class: 'sheet-head' }, h('div', { class: 'sheet-head-text' }, h('h2', { class: 'sheet-title', text: title, attrs: { id: titleId } }), sub), headSlot, closeBtn),
    body,
  );
  const scrim = h('div', { class: 'scrim' });
  const layer = h('div', { class: 'sheet-layer' }, scrim, sheet);
  let closed = false;
  const api = {
    body,
    sheet,
    /** A quiet line under the title (empty text hides it). */
    setSub(text) {
      sub.textContent = text;
      sub.hidden = !text;
    },
    /** A control beside the close button, such as a text button. */
    setHeadAction(el) {
      headSlot.replaceChildren(...(el ? [el] : []));
    },
    close() {
      if (closed) return;
      closed = true;
      const i = stack.indexOf(api);
      if (i >= 0) stack.splice(i, 1);
      if (!stack.length) for (const el of document.querySelectorAll('#app > .screen')) el.removeAttribute('inert');
      layer.classList.remove('open');
      const done = () => {
        layer.remove();
        try {
          if (opener && opener.isConnected) opener.focus({ preventScroll: true });
        } catch {
          /* ignore */
        }
      };
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) done();
      else setTimeout(done, 220);
      onClose?.();
    },
  };
  closeBtn.addEventListener('click', api.close);
  scrim.addEventListener('click', api.close);
  layer.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      api.close();
    } else if (e.key === 'Tab') trapTab(e, sheet);
  });
  build(body, api);
  // Everything behind a sheet is inert for assistive technology and keyboard focus.
  for (const el of document.querySelectorAll('#app > .screen')) el.setAttribute('inert', '');
  root.append(layer);
  stack.push(api);
  requestAnimationFrame(() => {
    layer.classList.add('open');
    sheet.focus({ preventScroll: true });
  });
  return api;
}

function trapTab(e, sheet) {
  const items = [...sheet.querySelectorAll('button, [href], input, textarea, [tabindex]:not([tabindex="-1"])')].filter((n) => !n.disabled && n.offsetParent !== null);
  if (!items.length) return;
  const first = items[0];
  const last = items.at(-1);
  if (e.shiftKey && (document.activeElement === first || document.activeElement === sheet)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}
