// SPDX-License-Identifier: GPL-3.0-or-later
// Mini player: a slim bar above the bottom of the Library while something is being read.
// It only shows state; main.js owns the playback controller.
import { h } from '../../../src/shared/dom.js';
import { icon } from './icons.js';
import { haptic } from './controls.js';

/** @param {{onToggle: () => void, onOpen: () => void, onClose: () => void, onQueue?: () => void}} cb */
export function createMiniPlayer(cb) {
  const title = h('span', { class: 'mini-title' });
  const sub = h('span', { class: 'mini-sub' });
  const bar = h('span', { class: 'mini-bar' }, h('span', { class: 'mini-bar-fill' }));
  const fill = bar.firstChild;
  const open = h('button', { class: 'mini-open', attrs: { type: 'button' }, on: { click: () => cb.onOpen() } }, title, sub);
  const queue = h('button', { class: 'icon-btn mini-queue', attrs: { type: 'button', hidden: true }, on: { click: () => { haptic(6); cb.onQueue?.(); } } }, icon('queue', 22));
  const play = h('button', { class: 'mini-play', attrs: { type: 'button', 'aria-label': 'Pause' }, on: { click: () => { haptic(6); cb.onToggle(); } } });
  const close = h('button', { class: 'icon-btn mini-close', attrs: { type: 'button', 'aria-label': 'Stop reading and close' }, on: { click: () => cb.onClose() } }, icon('x', 20));
  const el = h('div', { class: 'mini', attrs: { role: 'region', 'aria-label': 'Now reading', hidden: true } }, bar, open, queue, play, close);
  return {
    el,
    /** Shows the Up next button when something is queued. */
    setQueue(count) {
      queue.hidden = !count;
      queue.setAttribute('aria-label', `Up next, ${count} ${count === 1 ? 'item' : 'items'}. Open the list.`);
    },
    /** @param {{title: string, source: string, playing: boolean, progress: number} | null} s */
    set(s) {
      el.hidden = !s;
      if (!s) return;
      title.textContent = s.title || 'Untitled';
      sub.textContent = s.source || (s.playing ? 'Reading aloud' : 'Paused');
      fill.style.width = `${Math.round((s.progress || 0) * 100)}%`;
      play.replaceChildren(icon(s.playing ? 'pause' : 'play', 22));
      play.setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
    },
  };
}
