// SPDX-License-Identifier: GPL-3.0-or-later
// Bottom sheets: a stack, so the Licences view can open over Voice and look. The Android back
// button closes the top one (see closeTop). Each sheet is role="dialog" aria-modal="true".
import { h } from '../../../src/shared/dom.js';
import { icon } from './icons.js';
import { progressFor, settleMs, shouldCommit } from '../lib/sheet-drag.js';
import { trackVerticalDrag } from './drag-track.js';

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
 * What is locked while sheets are up: the screens behind them, and every sheet but the top one. A sheet
 * that is still being pulled up by a finger (manual, not settled) locks nothing yet.
 */
function syncLocks() {
  const lastLocked = stack.reduce((at, api, i) => (api.locked ? i : at), -1);
  for (const el of document.querySelectorAll('#app > .screen')) el.toggleAttribute('inert', lastLocked >= 0);
  stack.forEach((api, i) => api.layerEl?.toggleAttribute('inert', i < lastLocked));
}

const SPRING = 'cubic-bezier(.22, 1, .36, 1)'; // quick start, long soft landing
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * @param {{title: string, small?: boolean, build: (body: HTMLElement, api: object) => void, onClose?: () => void,
 *   interactive?: boolean, manual?: boolean}} o
 *   `interactive` (default true): the grab handle and the title bar can be dragged down to close, following the
 *   finger. Every sheet shows a grab handle, so every sheet honours it; pass false only for a sheet with no handle.
 *   `manual`: the sheet is mounted closed and does not open by itself; the caller drives it with
 *   api.setProgress(0..1) while a finger pulls, then api.release(open, velocity). Implies interactive.
 *   The api also has height() (pixels).
 */
export function openSheet({ title, small = false, build, onClose, interactive = true, manual = false }) {
  if (manual) interactive = true;
  const root = document.getElementById('sheet-root');
  const opener = document.activeElement;
  const titleId = `sheet-title-${++uid}`;
  const body = h('div', { class: 'sheet-body' });
  const closeBtn = h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Close' } }, icon('x', 22));
  const sub = h('p', { class: 'sheet-sub', attrs: { hidden: true } });
  const headSlot = h('div', { class: 'sheet-head-slot' });
  const sheet = h('div', { class: `sheet${small ? ' sheet-small' : ''}${interactive ? ' sheet-interactive' : ''}`, attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: '-1' } },
    h('div', { class: 'sheet-grab', attrs: { 'aria-hidden': 'true' } }),
    h('div', { class: 'sheet-head' }, h('div', { class: 'sheet-head-text' }, h('h2', { class: 'sheet-title', text: title, attrs: { id: titleId } }), sub), headSlot, closeBtn),
    body,
  );
  const scrim = h('div', { class: 'scrim' });
  const layer = h('div', { class: 'sheet-layer' }, scrim, sheet);
  let closed = false;
  let progress = manual ? 0 : 1;
  /** Bookkeeping when the sheet stops being the open one. Returns false if that already happened. */
  const retire = () => {
    if (closed) return false;
    closed = true;
    const i = stack.indexOf(api);
    if (i >= 0) stack.splice(i, 1);
    api.locked = false;
    syncLocks();
    // A caller's cleanup that throws must not stop the layer from being taken down: it would stay over the page.
    try { onClose?.(); } catch (e) { console.warn('[lector] a sheet\'s close handler failed', e); }
    return true;
  };
  const remove = () => {
    layer.remove();
    try {
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    } catch {
      /* ignore */
    }
  };
  // Everything behind a sheet is inert for assistive technology and keyboard focus.
  const lock = () => {
    if (closed) return;
    api.locked = true;
    syncLocks();
  };
  const api = {
    locked: false,
    layerEl: layer,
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
    /** Pixels the sheet is tall. */
    height: () => sheet.offsetHeight || 1,
    /** 0 (closed) to 1 (open) while a finger drags the sheet. Follows the finger one to one. */
    setProgress(p) {
      if (closed) return;
      progress = Math.min(1, Math.max(0, p));
      sheet.style.transition = 'none';
      scrim.style.transition = 'none';
      sheet.style.transform = `translateY(${(1 - progress) * api.height()}px)`;
      scrim.style.opacity = String(progress);
    },
    /** Lets go of a drag: finish opening (open) or closing, with a short spring-like move from where it is. */
    release(open, velocity = 0) {
      if (closed) return;
      const ms = reducedMotion() ? 0 : settleMs(open ? 1 - progress : progress, velocity);
      if (!open) retire();
      void sheet.offsetHeight; // the starting point is painted before the move begins
      sheet.style.transition = ms ? `transform ${ms}ms ${SPRING}` : 'none';
      scrim.style.transition = ms ? `opacity ${ms}ms ease-out` : 'none';
      sheet.style.transform = open ? 'translateY(0px)' : `translateY(${api.height()}px)`;
      scrim.style.opacity = open ? '1' : '0';
      progress = open ? 1 : 0;
      setTimeout(() => {
        if (open) {
          layer.classList.add('open');
          sheet.style.transform = '';
          sheet.style.transition = '';
          scrim.style.opacity = '';
          scrim.style.transition = '';
          lock();
          sheet.focus({ preventScroll: true });
        } else {
          remove();
        }
      }, ms + 20);
    },
    close() {
      if (closed) return;
      if (sheet.style.transform) {
        // Mid-drag, or still settling: carry on from where it is.
        api.release(false, 0);
        return;
      }
      retire();
      layer.classList.remove('open');
      if (reducedMotion()) remove();
      else setTimeout(remove, 220);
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
  if (interactive) {
    // A finger on the handle or the title bar (not its buttons) pulls the open sheet down.
    const zone = h('div', { class: 'sheet-drag-zone' });
    sheet.prepend(zone);
    zone.append(sheet.querySelector('.sheet-grab'), sheet.querySelector('.sheet-head'));
    let startProgress = 1;
    trackVerticalDrag(zone, {
      direction: 'down',
      shouldStart: (e) => !e.target.closest?.('button, input, a'),
      onStart: () => {
        startProgress = progress;
        return !closed;
      },
      onMove: (travel) => api.setProgress(startProgress - progressFor(travel, api.height())),
      onEnd: (travel, v) => api.release(!shouldCommit({ travel, height: api.height(), velocity: v }), Math.abs(v)),
      onCancel: () => api.release(true, 0),
    });
  }
  build(body, api);
  root.append(layer);
  stack.push(api);
  if (manual) return api; // the caller opens it as the finger moves, and locks the screen behind when it settles
  lock();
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
