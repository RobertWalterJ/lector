// SPDX-License-Identifier: GPL-3.0-or-later
// The hand-off card: when an item ends and another is queued, a card slides up above the player bar with
// the next title and a play button wrapped in a countdown ring. Play starts at once; Cancel keeps the queue.
// With the countdown off, the card waits for a tap. With reduced motion, the ring holds still and the
// seconds are written out instead.
import { h } from '../../../src/shared/dom.js';
import { icon } from './icons.js';
import { haptic } from './controls.js';
import { itemTile } from './tile.js';

const NS = 'http://www.w3.org/2000/svg';
const R = 25;
const C = 2 * Math.PI * R;

export const HANDOFF_SECONDS = 5;

function ringSvg() {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 56 56');
  svg.setAttribute('width', '56');
  svg.setAttribute('height', '56');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'ho-ring');
  const mk = (cls) => {
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', '28'); c.setAttribute('cy', '28'); c.setAttribute('r', String(R));
    c.setAttribute('fill', 'none'); c.setAttribute('stroke-width', '3'); c.setAttribute('class', cls);
    return c;
  };
  const arc = mk('ho-arc');
  arc.setAttribute('stroke-dasharray', C.toFixed(2));
  arc.setAttribute('stroke-dashoffset', C.toFixed(2));
  arc.setAttribute('stroke-linecap', 'round');
  arc.setAttribute('transform', 'rotate(-90 28 28)');
  svg.append(mk('ho-track'), arc);
  return { svg, arc };
}

const reducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** @param {{host: () => HTMLElement, anchor: () => HTMLElement | null}} o  `host` is the screen showing now; `anchor` is the bar the card sits above. */
export function createHandoff({ host, anchor }) {
  let timer = 0;
  let tick = 0;
  let el = null;
  let hideTimer = 0;

  function place() {
    if (!el) return;
    const a = anchor();
    const hostRect = el.parentElement.getBoundingClientRect();
    const top = a && !a.hidden ? a.getBoundingClientRect().top : hostRect.bottom - 16;
    const bottom = Math.max(12, hostRect.bottom - top + 8);
    el.style.bottom = `${Math.round(bottom)}px`;
  }
  window.addEventListener('resize', place);

  function hide(immediate = false) {
    clearTimeout(timer);
    clearInterval(tick);
    clearTimeout(hideTimer);
    const gone = el;
    el = null;
    if (!gone) return;
    gone.classList.remove('open');
    if (immediate || reducedMotion()) gone.remove();
    else hideTimer = setTimeout(() => gone.remove(), 200);
  }

  /**
   * @param {{item: object, seconds: number, onStart: () => void, onCancel?: () => void}} o  `seconds` 0 waits for a tap.
   */
  function show({ item, seconds, onStart, onCancel }) {
    hide(true);
    const title = item.title || 'Untitled';
    const auto = seconds > 0;
    const still = reducedMotion();
    const { svg, arc } = ringSvg();
    const status = h('span', { class: 'ho-status', attrs: { hidden: !(still && auto) } });
    const play = h('button', { class: 'ho-play', data: { sound: 'none' }, attrs: { type: 'button', 'aria-label': `Play ${title} now` }, on: { click: () => { haptic(8); finish(true); } } }, svg, h('span', { class: 'ho-play-disc' }, icon('play', 22)));
    const cancel = h('button', { class: 'btn-text ho-cancel', attrs: { type: 'button' }, text: 'Cancel', on: { click: () => { hide(); onCancel?.(); } } });
    const sr = h('span', { class: 'visually-hidden', attrs: { role: 'status', 'aria-live': 'polite' }, text: auto ? `Up next: ${title}. Starting in ${seconds} seconds.` : `Up next: ${title}.` });
    el = h('div', { class: 'handoff', attrs: { role: 'group', 'aria-label': 'Up next' } },
      itemTile(item, 'ho-tile'),
      h('span', { class: 'ho-text' }, h('span', { class: 'label ho-label', text: 'Up next' }), h('span', { class: 'ho-title', text: title }), status),
      cancel, play, sr);
    host().append(el);
    place();
    requestAnimationFrame(() => el?.classList.add('open'));
    const mine = el;
    function finish() {
      if (el !== mine) return;
      hide();
      onStart();
    }
    if (auto) {
      if (still) {
        let left = seconds;
        status.textContent = `Starting in ${left} s`;
        tick = setInterval(() => { left = Math.max(0, left - 1); status.textContent = `Starting in ${left} s`; }, 1000);
      } else {
        arc.style.animation = `ho-fill ${seconds}s linear forwards`;
      }
      timer = setTimeout(finish, seconds * 1000);
    }
    return { hide };
  }

  /** The screen changed (Library or reader): the card moves with it, and keeps its place in the countdown. */
  function attach() {
    if (!el) return;
    host().append(el);
    place();
  }

  return { show, hide, place, attach, get open() { return el !== null; } };
}
