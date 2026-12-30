// SPDX-License-Identifier: GPL-3.0-or-later
// The player bar as an expandable panel, like a music app's mini player growing into the full player.
// The whole bar (handle, progress line, info line, transport row) rides up with the finger and the
// playback options are revealed underneath it. The bar's own parts stay where they are inside the panel;
// the panel is moved with one transform, so every frame is a single compositor change.
import { extraHeightFor, markPullLearned, panelProgress, settleMs, settleOpen } from '../lib/sheet-drag.js';
import { trackVerticalDrag } from './drag-track.js';

const SPRING = 'cubic-bezier(.22, 1, .36, 1)'; // quick start, long soft landing
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * @param {{transport: HTMLElement, panel: HTMLElement, head: HTMLElement, extra: HTMLElement, content: HTMLElement,
 *   scrim: HTMLElement, handle: HTMLButtonElement, viewport: () => number,
 *   build: () => ({destroy: () => void, speedBlock?: HTMLElement} | null),
 *   onCover?: (px: number) => void, onOpened?: () => void}} o
 *   `build` fills `content` with the options and returns what is needed to tear it down, or null when there
 *   is nothing to show (no document yet). `onCover` hears how many pixels of the reading area the panel covers.
 */
export function createTransportPanel(o) {
  const { transport, panel, head, extra, content, scrim, handle } = o;
  let built = null;
  let extraH = 0;
  let progress = 0; // 0 collapsed, 1 expanded
  let open = false; // where it is heading or resting
  let settleTimer = 0;
  let observer = null;
  let dragged = false; // a drag has just ended: the click that follows is not a tap
  let startProgress = 0;
  let viaKeyboard = false;
  let learned = false;

  const isOpen = () => open;

  function paint(p, ms = 0) {
    panel.style.transition = ms ? `transform ${ms}ms ${SPRING}` : 'none';
    scrim.style.transition = ms ? `opacity ${ms}ms ease-out` : 'none';
    panel.style.transform = p ? `translateY(${-p * extraH}px)` : '';
    scrim.style.opacity = String(p * 0.3);
    transport.style.setProperty('--p', String(p));
    o.onCover?.(p * extraH + 0);
  }

  /** How far up the panel is right now, 0 to 1, even in the middle of a settle. */
  function currentProgress() {
    if (!extraH) return 0;
    const m = getComputedStyle(panel).transform;
    if (!m || m === 'none') return 0;
    try {
      return Math.min(1, Math.max(0, -new DOMMatrixReadOnly(m).m42 / extraH));
    } catch {
      return progress;
    }
  }

  function measure() {
    const natural = content.offsetHeight;
    const next = extraHeightFor({ content: natural, head: head.offsetHeight, viewport: o.viewport() });
    if (Math.abs(next - extraH) < 1) return;
    extraH = next;
    transport.style.setProperty('--extra-h', `${extraH}px`);
    // Retarget the transform without touching a move that is under way.
    panel.style.transform = progress ? `translateY(${-progress * extraH}px)` : '';
    o.onCover?.(progress * extraH);
  }

  function show() {
    if (built) return true;
    built = o.build();
    if (!built) return false;
    extra.inert = false;
    transport.classList.add('is-expanding');
    extraH = 0;
    measure();
    observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => measure()) : null;
    observer?.observe(content);
    return true;
  }

  function teardown() {
    observer?.disconnect();
    observer = null;
    built?.destroy();
    built = null;
    content.replaceChildren();
    extra.inert = true;
    extra.scrollTop = 0;
    extraH = 0;
    transport.style.setProperty('--extra-h', '0px');
    transport.classList.remove('is-expanding');
    paint(0);
  }

  function setOpenState(next) {
    open = next;
    handle.setAttribute('aria-expanded', String(next));
    handle.setAttribute('aria-label', next ? 'Hide playback options' : 'Show playback options');
    transport.classList.toggle('is-open', next);
    scrim.classList.toggle('is-live', next);
    document.removeEventListener('keydown', onKey, true);
    if (next) document.addEventListener('keydown', onKey, true);
  }

  function onKey(e) {
    if (e.key !== 'Escape') return;
    // A sheet over the reader closes first; it handles its own Escape.
    if (document.querySelector('#sheet-root .sheet-layer')) return;
    e.stopPropagation();
    close({ restoreFocus: true });
  }

  /** Lets go: finish opening or closing from where it is, a spring-like 220 to 300 ms. */
  function settle(toOpen, velocity = 0) {
    clearTimeout(settleTimer);
    const from = currentProgress();
    const to = toOpen ? 1 : 0;
    const ms = reducedMotion() ? 0 : settleMs(Math.abs(to - from), velocity);
    setOpenState(toOpen);
    paint(from);
    void panel.offsetHeight; // the starting point is painted before the move begins
    progress = to;
    paint(to, ms);
    settleTimer = setTimeout(() => {
      settleTimer = 0;
      if (toOpen) {
        panel.style.transition = 'none';
        o.onOpened?.();
      } else {
        teardown();
      }
    }, ms + 20);
  }

  function expand({ toSpeed = false, focus = false } = {}) {
    if (transport.classList.contains('is-disabled')) return false;
    if (!open) {
      if (!show()) return false;
      settle(true);
    }
    if (toSpeed) extra.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
    if (focus) {
      const first = content.querySelector('button, input');
      (first ?? extra).focus({ preventScroll: true });
    }
    return true;
  }

  function close({ restoreFocus = false, instant = false } = {}) {
    if (!built) return false;
    const wasOpen = open;
    const hadFocus = extra.contains(document.activeElement);
    if (instant) {
      clearTimeout(settleTimer);
      settleTimer = 0;
      progress = 0;
      setOpenState(false);
      teardown();
    } else {
      settle(false);
    }
    if (restoreFocus || hadFocus) handle.focus({ preventScroll: true });
    return wasOpen;
  }

  // ---- fingers: the handle, the info line and the transport row move the panel one to one
  trackVerticalDrag(transport, {
    direction: () => (open ? 'down' : 'up'),
    shouldStart: (e) => !transport.classList.contains('is-disabled')
      && !e.target.closest?.('.scrubber, input, .transport-extra'),
    onStart: () => {
      clearTimeout(settleTimer);
      settleTimer = 0;
      startProgress = currentProgress();
      if (!show()) return false;
      progress = startProgress;
      dragged = true;
      return true;
    },
    onMove: (travel) => {
      // `travel` is in the drag's direction: up while collapsed, down while expanded.
      progress = panelProgress(startProgress, open ? -travel : travel, extraH);
      paint(progress);
    },
    onEnd: (travel, v) => {
      const toOpen = settleOpen({ startedOpen: open, travel, extra: extraH, velocity: v });
      settle(toOpen, Math.abs(v));
      if (toOpen && !learned) {
        learned = true;
        markPullLearned(localStorage);
      }
      setTimeout(() => { dragged = false; }, 60);
    },
    onCancel: () => {
      settle(open, 0);
      setTimeout(() => { dragged = false; }, 60);
    },
  });
  // A click that ends a drag started on a button is not a press of that button.
  transport.addEventListener('click', (e) => {
    if (dragged) { e.stopPropagation(); e.preventDefault(); }
  }, true);

  // The handle is a button: a tap toggles. Keyboard activation (no pointer) moves focus into the options.
  handle.addEventListener('pointerdown', () => { viaKeyboard = false; });
  handle.addEventListener('click', (e) => {
    if (dragged) return;
    viaKeyboard = e.detail === 0;
    if (open) close({ restoreFocus: viaKeyboard });
    else expand({ focus: viaKeyboard });
  });
  scrim.addEventListener('click', () => close());

  return { expand, close, isOpen, speedBlock: () => built?.speedBlock, remeasure: measure };
}
