// SPDX-License-Identifier: GPL-3.0-or-later
// Small controls: segmented choice, detent scale, switch. Each returns an element with a
// `set(value)` method so the owner can keep it in step with the saved preferences.
import { h } from '../../../src/shared/dom.js';
import { sound } from '../lib/sound.js';

export function haptic(ms) {
  try {
    if (!sound.vibrationOn()) return;
    navigator.vibrate?.(ms);
  } catch {
    /* no haptics here */
  }
}

/** Segmented choice (radio group). options: [{value, label, swatch?, sample?: {bg, ink}}] */
export function segmented({ label, options, value, onChange }) {
  const buttons = options.map((o) =>
    h('button', {
      class: o.sample ? 'seg seg-page' : 'seg',
      attrs: { type: 'button', role: 'radio', 'aria-checked': 'false', tabindex: '-1', 'aria-label': o.aria ?? o.label },
      data: { value: o.value },
      on: { click: () => choose(o.value, true) },
    }, o.sample ? h('span', { class: 'seg-page-sample', attrs: { 'aria-hidden': 'true', style: `background:${o.sample.bg};color:${o.sample.ink}` }, text: 'Aa' }) : o.swatch ? h('span', { class: 'seg-swatch', attrs: { style: `background:${o.swatch}` } }) : null, h('span', { class: 'seg-label', text: o.label })),
  );
  const el = h('div', { class: 'segmented', attrs: { role: 'radiogroup', 'aria-label': label } }, buttons);
  let current = null;
  const same = (a, b) => Math.abs(Number(a) - Number(b)) < 1e-6 || a === b;
  function paint(v) {
    current = v;
    const match = options.findIndex((o) => same(o.value, v));
    buttons.forEach((b, i) => {
      b.setAttribute('aria-checked', String(i === match));
      b.tabIndex = i === match || (match < 0 && i === 0) ? 0 : -1;
    });
  }
  function choose(v, fromUser) {
    if (same(current, v)) return;
    paint(v);
    if (fromUser) {
      haptic(4);
      onChange(v);
    }
  }
  el.addEventListener('keydown', (e) => {
    const i = buttons.indexOf(document.activeElement);
    if (i < 0) return;
    let to = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') to = Math.min(buttons.length - 1, i + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') to = Math.max(0, i - 1);
    if (to >= 0) {
      e.preventDefault();
      buttons[to].focus();
      choose(options[to].value, true);
    }
  });
  paint(value);
  el.set = (v) => paint(v);
  return el;
}

/** Detent scale: a row of segments you tap or drag across. role="slider". */
export function detent({ label, min, max, step, value, format, onChange }) {
  const count = Math.round((max - min) / step) + 1;
  const segs = Array.from({ length: count }, () => h('span', { class: 'detent-seg' }));
  const el = h('div', {
    class: 'detent',
    attrs: { role: 'slider', tabindex: 0, 'aria-label': label, 'aria-valuemin': min, 'aria-valuemax': max, 'aria-orientation': 'horizontal' },
  }, h('div', { class: 'detent-track' }, segs));
  let idx = 0;
  const toIndex = (v) => Math.min(count - 1, Math.max(0, Math.round((Number(v) - min) / step)));
  const valueOf = (i) => Math.round((min + i * step) * 100) / 100;
  function paint(i) {
    idx = i;
    segs.forEach((s, k) => s.classList.toggle('on', k <= i));
    const v = valueOf(i);
    el.setAttribute('aria-valuenow', String(v));
    el.setAttribute('aria-valuetext', format(v));
  }
  function commit(i) {
    if (i === idx) return;
    paint(i);
    haptic(4);
    onChange(valueOf(i));
    sound.play('detent', i); // after onChange, so a volume scale answers at its new volume
  }
  const fromPointer = (e) => {
    const r = el.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    commit(Math.min(count - 1, Math.floor(f * count)));
  };
  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture?.(e.pointerId);
    el.dataset.drag = '1';
    el.focus({ preventScroll: true });
    fromPointer(e);
  });
  el.addEventListener('pointermove', (e) => el.dataset.drag && fromPointer(e));
  const end = () => delete el.dataset.drag;
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('keydown', (e) => {
    const map = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };
    if (e.key === 'Home') commit(0);
    else if (e.key === 'End') commit(count - 1);
    else if (map[e.key]) commit(Math.min(count - 1, Math.max(0, idx + map[e.key])));
    else return;
    e.preventDefault();
  });
  paint(toIndex(value));
  el.set = (v) => paint(toIndex(v));
  return el;
}

/** Physical switch. */
export function switchControl({ label, value, onChange }) {
  const el = h('button', { class: 'switch', attrs: { type: 'button', role: 'switch', 'aria-checked': String(Boolean(value)), 'aria-label': label } }, h('span', { class: 'switch-knob' }));
  el.addEventListener('click', () => {
    const on = el.getAttribute('aria-checked') !== 'true';
    el.setAttribute('aria-checked', String(on));
    haptic(4);
    onChange(on);
  });
  el.set = (v) => el.setAttribute('aria-checked', String(Boolean(v)));
  return el;
}
