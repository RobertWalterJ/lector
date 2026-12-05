// SPDX-License-Identifier: GPL-3.0-or-later
// Shared interface components: banners, toasts, live region, sheets, menus (UX/UI spec 5).
import { h, icon, clear } from '../../shared/dom.js';
import { t } from '../../shared/i18n.js';

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

// ---- Live region: one polite region for all status changes -------------------------------------
let liveEl = null;
export function initLive(el) { liveEl = el; }
export function announce(message) {
  if (!liveEl) return;
  liveEl.textContent = '';
  // A change of text is what screen readers announce; the timeout makes repeats register.
  setTimeout(() => { liveEl.textContent = message; }, 30);
}

// ---- Banners: one at a time, highest priority wins ----------------------------------------------
export class Banners {
  #host;
  #items = new Map();
  constructor(host) { this.#host = host; }

  /** @param {{id: string, priority?: number, kind?: 'info'|'error', message: string, actions?: {label: string, onClick: () => void}[], dismissible?: boolean}} b */
  show(b) {
    this.#items.set(b.id, { priority: 0, kind: 'info', actions: [], ...b });
    this.#render();
    if (b.kind === 'error') announce(b.message);
  }
  clear(id) {
    if (this.#items.delete(id)) this.#render();
  }
  clearAll() {
    this.#items.clear();
    this.#render();
  }
  #render() {
    clear(this.#host);
    const top = [...this.#items.values()].sort((a, b) => b.priority - a.priority)[0];
    this.#host.hidden = !top;
    if (!top) return;
    const row = h('div', { class: `banner banner-${top.kind}`, attrs: { role: top.kind === 'error' ? 'alert' : 'status' } },
      icon(top.kind === 'error' ? 'alert' : 'info', 18),
      h('p', { class: 'banner-message', text: top.message }),
      h('div', { class: 'banner-actions' },
        top.actions.slice(0, 2).map((a) => h('button', { class: 'btn btn-small', text: a.label, attrs: { type: 'button' }, on: { click: a.onClick } })),
        top.dismissible ? h('button', { class: 'icon-btn icon-btn-small', attrs: { type: 'button', 'aria-label': t('actionDismiss') }, on: { click: () => this.clear(top.id) } }, icon('x', 16)) : null));
    this.#host.append(row);
  }
}

// ---- Toasts: bottom, 4 seconds, at most one action, never for errors ----------------------------
export class Toasts {
  #host;
  #timer = null;
  constructor(host) { this.#host = host; }
  show(message, action) {
    clearTimeout(this.#timer);
    clear(this.#host);
    const el = h('div', { class: 'toast', attrs: { role: 'status' } },
      h('span', { text: message }),
      action ? h('button', { class: 'btn btn-small btn-link', text: action.label, attrs: { type: 'button' }, on: { click: () => { this.hide(); action.onClick(); } } }) : null);
    this.#host.append(el);
    this.#host.hidden = false;
    announce(message);
    this.#timer = setTimeout(() => this.hide(), 4000);
  }
  hide() {
    clearTimeout(this.#timer);
    clear(this.#host);
    this.#host.hidden = true;
  }
}

// ---- Sheets: slide up from the transport bar, focus moves in and returns -------------------------
let openSheetHandle = null;

/**
 * @param {{host: HTMLElement, title: string, body: Node, trigger?: HTMLElement, onClose?: () => void, doneLabel?: string}} o
 */
export function openSheet({ host, title, headerNode, body, trigger, onClose, doneLabel }) {
  // Pressing the same button again closes the sheet instead of opening a second one.
  if (openSheetHandle && trigger && openSheetHandle.trigger === trigger) {
    openSheetHandle.close();
    return null;
  }
  openSheetHandle?.close();
  const titleId = `sheet-title-${Math.random().toString(36).slice(2, 8)}`;
  const doneBtn = h('button', { class: 'btn btn-small', text: doneLabel ?? t('actionDone'), attrs: { type: 'button' } });
  const sheet = h('section', { class: 'sheet', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': headerNode ? undefined : titleId, 'aria-label': headerNode ? title : undefined } },
    h('header', { class: 'sheet-header' }, headerNode ?? h('h2', { class: 'sheet-title', text: title, attrs: { id: titleId } }), doneBtn),
    h('div', { class: 'sheet-body' }, body));
  host.hidden = false;
  host.append(sheet);
  requestAnimationFrame(() => sheet.classList.add('open'));

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    sheet.removeEventListener('keydown', onKey);
    sheet.classList.remove('open');
    const finish = () => { sheet.remove(); host.hidden = !host.children.length; };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) finish();
    else setTimeout(finish, 180);
    if (openSheetHandle === handle) openSheetHandle = null;
    (trigger?.isConnected ? trigger : null)?.focus();
    onClose?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    if (e.key === 'Tab') {
      const items = [...sheet.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items.at(-1);
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  };
  sheet.addEventListener('keydown', onKey);
  doneBtn.addEventListener('click', close);
  const handle = { close, element: sheet, trigger };
  openSheetHandle = handle;
  requestAnimationFrame(() => (sheet.querySelector('.sheet-body ' + FOCUSABLE) ?? doneBtn).focus());
  return handle;
}

export function closeSheet() { openSheetHandle?.close(); }

// ---- Menu (overflow) -----------------------------------------------------------------------------
/** @param {{anchor: HTMLElement, host: HTMLElement, items: ({label: string, onSelect: () => void, disabled?: boolean} | 'separator')[]}} o */
let openMenuHandle = null;
export function openMenu({ anchor, host, items }) {
  if (openMenuHandle) {
    const wasSame = openMenuHandle.anchor === anchor;
    openMenuHandle.close();
    if (wasSame) return null; // pressing the same button again closes the menu
  }
  const menu = h('div', { class: 'menu', attrs: { role: 'menu' } });
  const buttons = [];
  for (const item of items) {
    if (item === 'separator') { menu.append(h('hr', { class: 'menu-sep', attrs: { role: 'separator' } })); continue; }
    const b = h('button', { class: 'menu-item', text: item.label, attrs: { role: 'menuitem', type: 'button', disabled: item.disabled }, on: { click: () => { close(); item.onSelect(); } } });
    buttons.push(b);
    menu.append(b);
  }
  host.append(menu);
  host.hidden = false;
  anchor.setAttribute('aria-expanded', 'true');

  const close = () => {
    if (openMenuHandle === handle) openMenuHandle = null;
    document.removeEventListener('pointerdown', onOutside, true);
    menu.remove();
    host.hidden = !host.children.length;
    anchor.setAttribute('aria-expanded', 'false');
    anchor.focus();
  };
  const onOutside = (e) => { if (!menu.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) close(); };
  menu.addEventListener('keydown', (e) => {
    const i = buttons.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); buttons[(i + 1) % buttons.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); buttons[(i - 1 + buttons.length) % buttons.length]?.focus(); }
    else if (e.key === 'Tab') { e.preventDefault(); close(); }
  });
  document.addEventListener('pointerdown', onOutside, true);
  buttons.find((b) => !b.disabled)?.focus();
  const handle = { close, anchor };
  openMenuHandle = handle;
  return handle;
}

// ---- Small form builders ---------------------------------------------------------------------------
export function slider({ id, label, min, max, step, value, onInput, valueText, minusLabel, plusLabel }) {
  const input = h('input', { class: 'range', attrs: { type: 'range', id, min, max, step, value } });
  const out = h('output', { class: 'range-value', attrs: { for: id }, text: valueText ? valueText(value) : String(value) });
  const bump = (dir) => {
    const next = Math.min(max, Math.max(min, Number(input.value) + dir * step));
    input.value = String(Math.round(next * 1000) / 1000);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  input.addEventListener('input', () => {
    out.textContent = valueText ? valueText(Number(input.value)) : input.value;
    onInput(Number(input.value));
  });
  const field = h('div', { class: 'field' },
    h('label', { class: 'field-label', text: label, attrs: { for: id } }),
    h('div', { class: 'range-row' },
      h('button', { class: 'icon-btn icon-btn-small', text: '−', attrs: { type: 'button', 'aria-label': minusLabel ?? label }, on: { click: () => bump(-1) } }),
      input,
      h('button', { class: 'icon-btn icon-btn-small', text: '+', attrs: { type: 'button', 'aria-label': plusLabel ?? label }, on: { click: () => bump(1) } }),
      out));
  // Lets a sheet update the control when a preset changes several values at once.
  field.sync = (v) => {
    input.value = String(v);
    out.textContent = valueText ? valueText(v) : String(v);
  };
  return field;
}

export function toggle({ id, label, checked, onChange, description }) {
  const input = h('input', { class: 'switch', attrs: { type: 'checkbox', role: 'switch', id }, on: { change: (e) => onChange(e.target.checked) } });
  input.checked = checked;
  return h('div', { class: 'field field-row' },
    h('label', { class: 'field-label', attrs: { for: id } }, label, description ? h('span', { class: 'field-hint', text: description }) : null),
    input);
}
