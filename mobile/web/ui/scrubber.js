// SPDX-License-Identifier: GPL-3.0-or-later
// Progress scrubber for the reader: drag to move through the document. While dragging, a label above
// the thumb names the heading you would land in. The position commits when the finger lifts.
import { h } from '../../../src/shared/dom.js';
import { haptic } from './controls.js';
import { sound } from '../lib/sound.js';

/** @param {{onSeek: (index: number) => void, previewFor: (index: number) => string}} cb */
export function createScrubber(cb) {
  const fill = h('span', { class: 'scrub-fill' });
  const thumb = h('span', { class: 'scrub-thumb' });
  const preview = h('span', { class: 'scrub-preview', attrs: { hidden: true, 'aria-hidden': 'true' } });
  const ticks = h('span', { class: 'scrub-ticks', attrs: { 'aria-hidden': 'true' } });
  const track = h('span', { class: 'scrub-track' }, fill, ticks);
  const el = h('div', {
    class: 'scrubber',
    attrs: { role: 'slider', tabindex: 0, 'aria-label': 'Position in the text', 'aria-valuemin': 1, 'aria-valuemax': 1, 'aria-valuenow': 1 },
  }, preview, track, thumb);
  let total = 0;
  let index = 0;
  let dragging = false;
  let dragIndex = 0;
  let tickAt = []; // sentence indexes where a heading starts

  function paintTicks() {
    ticks.replaceChildren(...(total > 1 ? tickAt.filter((i) => i > 0 && i < total) : []).map((i) => {
      const t = h('span', { class: 'scrub-tick' });
      t.style.left = `${(i / (total - 1)) * 100}%`;
      return t;
    }));
  }

  function paint(i) {
    const f = total > 1 ? i / (total - 1) : 0;
    fill.style.width = `${f * 100}%`;
    thumb.style.left = `${f * 100}%`;
    preview.style.left = `${Math.min(88, Math.max(12, f * 100))}%`;
  }
  const label = (i) => `${cb.previewFor(i) || 'Reading'}`;
  function a11y(i) {
    el.setAttribute('aria-valuenow', String(i + 1));
    el.setAttribute('aria-valuemax', String(Math.max(1, total)));
    el.setAttribute('aria-valuetext', `Sentence ${i + 1} of ${total}. ${label(i)}`);
  }
  const fromPointer = (e) => {
    const r = el.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    return Math.round(f * Math.max(0, total - 1));
  };
  function move(i) {
    if (i !== dragIndex) {
      // A tick as the thumb crosses a heading, pitched by how far along the headings it is.
      if (dragIndex >= 0) {
        const lo = Math.min(dragIndex, i);
        const hi = Math.max(dragIndex, i);
        const n = tickAt.filter((t) => t > 0 && t > lo && t <= hi);
        if (n.length) sound.play('detent', tickAt.filter((t) => t > 0 && t <= hi).length, { scrub: true });
      }
      dragIndex = i;
      if (i % 12 === 0) haptic(3);
    }
    paint(i);
    preview.textContent = label(i);
  }
  // A touch only moves the place when it is meant to: grabbing the thumb, or a clear sideways drag along
  // the bar. A tap on the bar, or a touch that moves up or down (reaching for the panel above), does nothing.
  const GRAB = 28; // px either side of the thumb that count as grabbing it
  const SLOP = 10; // px of movement before a touch away from the thumb is read as a drag
  let armed = null; // a touch that has not yet become a drag: {x, y, id}
  const thumbX = () => {
    const r = el.getBoundingClientRect();
    return r.left + (total > 1 ? index / (total - 1) : 0) * r.width;
  };
  const begin = (e) => {
    armed = null;
    el.setPointerCapture?.(e.pointerId);
    dragging = true;
    el.classList.add('dragging');
    preview.hidden = false;
    dragIndex = -1;
    move(fromPointer(e));
  };
  el.addEventListener('pointerdown', (e) => {
    if (!total) return;
    if (Math.abs(e.clientX - thumbX()) <= GRAB) begin(e);
    else armed = { x: e.clientX, y: e.clientY, id: e.pointerId };
  });
  el.addEventListener('pointermove', (e) => {
    if (dragging) return move(fromPointer(e));
    if (!armed || e.pointerId !== armed.id) return;
    const dx = Math.abs(e.clientX - armed.x);
    const dy = Math.abs(e.clientY - armed.y);
    if (dy > SLOP && dy >= dx) armed = null; // up or down: not a scrub
    else if (dx > SLOP) begin(e);
  });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(ev, (e) => { if (armed && e.pointerId === armed.id) armed = null; });
  const end = (commit) => (e) => {
    if (!dragging) return;
    dragging = false;
    el.classList.remove('dragging');
    preview.hidden = true;
    if (commit) {
      const i = fromPointer(e);
      index = i;
      paint(i);
      a11y(i);
      cb.onSeek(i);
    } else paint(index);
  };
  el.addEventListener('pointerup', end(true));
  el.addEventListener('pointercancel', end(false));
  el.addEventListener('keydown', (e) => {
    const big = Math.max(1, Math.round(total / 10));
    const map = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: -big, PageDown: big };
    if (!(e.key in map)) return;
    e.preventDefault();
    const i = Math.min(total - 1, Math.max(0, index + map[e.key]));
    index = i;
    paint(i);
    a11y(i);
    cb.onSeek(i);
  });
  return {
    el,
    /** Faint marks along the bar where headings start. */
    setTicks(list) {
      tickAt = list ?? [];
      paintTicks();
    },
    set(i, n) {
      if (n !== total) {
        total = n;
        paintTicks();
      }
      total = n;
      index = i;
      if (!dragging) paint(i);
      a11y(i);
    },
  };
}
