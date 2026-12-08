// SPDX-License-Identifier: GPL-3.0-or-later
// Follows one finger on an element and reports vertical travel, for pulling a sheet up or down.
import { isPull, pushSample, travelOf, velocityOf } from '../lib/sheet-drag.js';

/**
 * @param {HTMLElement} el
 * @param {{direction: 'up' | 'down' | (() => 'up' | 'down'), shouldStart?: (e: PointerEvent) => boolean,
 *   onStart: () => boolean | void, onMove: (travel: number) => void,
 *   onEnd: (travel: number, velocity: number) => void, onCancel?: () => void}} o
 *   onStart may return false to decline the pull (nothing to drag). Travel and velocity are in the drag's direction.
 * @returns {() => void} removes the listeners
 */
export function trackVerticalDrag(el, o) {
  let pid = -1;
  let sx = 0;
  let sy = 0;
  let dragging = false;
  let samples = [];
  let dir = 'up';

  const reset = () => {
    pid = -1;
    dragging = false;
    samples = [];
  };
  const down = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (pid !== -1 || (o.shouldStart && !o.shouldStart(e))) return;
    pid = e.pointerId;
    dir = typeof o.direction === 'function' ? o.direction() : o.direction;
    sx = e.clientX;
    sy = e.clientY;
    dragging = false;
    samples = [];
  };
  const move = (e) => {
    if (e.pointerId !== pid) return;
    if (!dragging) {
      if (!isPull(e.clientX - sx, e.clientY - sy, dir)) return;
      if (o.onStart() === false) {
        reset();
        return;
      }
      dragging = true;
      try { el.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    }
    const travel = travelOf(sy, e.clientY, dir);
    pushSample(samples, e.timeStamp, travel);
    o.onMove(travel);
    e.preventDefault();
  };
  const up = (e) => {
    if (e.pointerId !== pid) return;
    const was = dragging;
    const travel = travelOf(sy, e.clientY, dir);
    if (was) pushSample(samples, e.timeStamp, travel);
    const v = velocityOf(samples);
    reset();
    if (was) o.onEnd(travel, v);
  };
  const cancel = (e) => {
    if (e.pointerId !== pid) return;
    const was = dragging;
    reset();
    if (was) o.onCancel?.();
  };
  el.addEventListener('pointerdown', down);
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', cancel);
  return () => {
    el.removeEventListener('pointerdown', down);
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', cancel);
  };
}
