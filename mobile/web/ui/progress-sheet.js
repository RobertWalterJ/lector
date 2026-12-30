// SPDX-License-Identifier: GPL-3.0-or-later
// A sheet that shows a long job's progress, with Cancel. Used by the audiobook and passage exports,
// reading scanned pages and downloading a free book. The job itself lives in main.js; this only draws.
import { h } from '../../../src/shared/dom.js';
import { openSheet } from './sheet.js';

/**
 * @param {{title: string, intro?: string, label?: string, cancelLabel?: string, onCancel?: () => void}} o
 * @returns {{set: (fraction: number|null, label?: string) => void, fail: (message: string) => void, close: () => void, closed: boolean}}
 */
export function openProgressSheet({ title, intro = '', label = 'Starting…', cancelLabel = 'Cancel', onCancel }) {
  let api = null;
  let done = false;
  const bar = h('span', { class: 'prog-fill' });
  const track = h('div', { class: 'prog-track', attrs: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-label': title } }, bar);
  const text = h('p', { class: 'prog-label', attrs: { role: 'status', 'aria-live': 'polite' }, text: label });
  const actions = h('div', { class: 'sheet-actions' });
  const cancel = h('button', { class: 'btn btn-secondary', attrs: { type: 'button' }, text: cancelLabel });
  actions.append(cancel);
  cancel.addEventListener('click', () => {
    if (done) return api.close();
    try { onCancel?.(); } finally { cancel.disabled = true; text.textContent = 'Cancelling…'; }
  });
  const sheet = openSheet({
    title,
    small: true,
    build(body) {
      if (intro) body.append(h('p', { class: 'sheet-text', text: intro }));
      body.append(track, text, actions);
    },
    onClose: () => { if (!done) { done = true; try { onCancel?.(); } catch { /* already stopped */ } } },
  });
  api = sheet;
  return {
    /** fraction 0..1, or null while the length is not known. */
    set(fraction, message) {
      if (done) return;
      if (fraction === null || fraction === undefined) track.classList.add('is-busy');
      else {
        track.classList.remove('is-busy');
        const pct = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
        bar.style.width = `${pct}%`;
        track.setAttribute('aria-valuenow', String(pct));
      }
      if (message) text.textContent = message;
    },
    fail(message) {
      done = true;
      track.hidden = true;
      text.textContent = message;
      text.setAttribute('role', 'alert');
      cancel.disabled = false;
      cancel.textContent = 'Close';
    },
    close() { done = true; sheet.close(); },
    get closed() { return done; },
  };
}
