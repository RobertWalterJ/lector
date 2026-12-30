// SPDX-License-Identifier: GPL-3.0-or-later
// A small menu that opens beside the button that asked for it: a few choices, each with an icon.
// Tap outside, Escape or the Android back button closes it, and focus goes back to the button.
// Arrow keys move between the choices. One popover at a time.
import { h } from '../../../src/shared/dom.js';
import { icon } from './icons.js';

let current = null;

/** Closes the open popover. Returns true if there was one (the Android back button uses this). */
export function closePopover() {
  if (!current) return false;
  current.close();
  return true;
}

export function hasPopover() {
  return current !== null;
}

/**
 * An item can carry `checked` (a choice list: it becomes a radio item, with a check on the current one),
 * `danger` (red, for Remove) and `separate` (a hairline above it).
 * @param {{anchor: HTMLElement, label: string, items: Array<{icon?: string, label: string, detail?: string, checked?: boolean, danger?: boolean,
 *   separate?: boolean, onSelect: () => void}>, align?: 'start' | 'end'}} o
 */
export function openPopover({ anchor, label, items, align = 'end' }) {
  closePopover();
  const menu = h('div', { class: 'popover', attrs: { role: 'menu', 'aria-label': label, tabindex: '-1' } });
  const choice = items.some((it) => typeof it.checked === 'boolean');
  const buttons = items.map((it) => h('button', {
    class: `popover-item${it.danger ? ' is-danger' : ''}${it.separate ? ' has-rule' : ''}${it.checked ? ' is-checked' : ''}`,
    attrs: { type: 'button', role: choice ? 'menuitemradio' : 'menuitem', ...(choice ? { 'aria-checked': String(Boolean(it.checked)) } : {}) },
    on: { click: () => { api.close(false); it.onSelect(); } },
  },
  it.icon ? h('span', { class: 'popover-icon' }, icon(it.icon, 22)) : null,
  h('span', { class: 'popover-text' }, h('span', { class: 'popover-label', text: it.label }), it.detail ? h('span', { class: 'popover-detail', text: it.detail }) : null),
  choice ? h('span', { class: 'popover-check', attrs: { 'aria-hidden': 'true' } }, it.checked ? icon('check', 22) : null) : null));
  menu.append(...buttons);
  const layer = h('div', { class: 'popover-layer' }, h('div', { class: 'popover-scrim' }), menu);
  let closed = false;
  const api = {
    close(restoreFocus = true) {
      if (closed) return;
      closed = true;
      if (current === api) current = null;
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', place);
      layer.remove();
      if (restoreFocus) try { anchor.focus({ preventScroll: true }); } catch { /* ignore */ }
    },
  };
  function place() {
    const a = anchor.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const w = menu.offsetWidth;
    const hgt = menu.offsetHeight;
    const gap = 4;
    let left = align === 'end' ? a.right - w : a.left;
    left = Math.max(8, Math.min(vw - w - 8, left));
    let top = a.bottom + gap;
    const above = top + hgt > vh - 8 && a.top - gap - hgt >= 8;
    if (above) top = a.top - gap - hgt;
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    menu.style.transformOrigin = `${align === 'end' ? 'right' : 'left'} ${above ? 'bottom' : 'top'}`;
    menu.classList.toggle('is-above', above);
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); api.close(); return; }
    const i = buttons.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      buttons[(Math.max(0, i) + (i < 0 ? 0 : d) + buttons.length) % buttons.length].focus();
    } else if (e.key === 'Home') { e.preventDefault(); buttons[0].focus(); }
    else if (e.key === 'End') { e.preventDefault(); buttons.at(-1).focus(); }
    else if (e.key === 'Tab') { e.preventDefault(); buttons[(Math.max(0, i) + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus(); }
  }
  layer.querySelector('.popover-scrim').addEventListener('pointerdown', (e) => { e.preventDefault(); api.close(); });
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', place);
  const host = document.getElementById('sheet-root') ?? document.body;
  host.append(layer);
  place();
  requestAnimationFrame(() => { menu.classList.add('open'); (buttons[Math.max(0, items.findIndex((it) => it.checked))] ?? buttons[0])?.focus({ preventScroll: true }); });
  current = api;
  return api;
}
