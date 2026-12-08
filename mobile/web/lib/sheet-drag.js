// SPDX-License-Identifier: GPL-3.0-or-later
// Pure logic for pulling a sheet up from the player bar (and dragging it back down): how far a finger
// has moved, how fast, whether to open or close on release, and the "pull up" hint counter. No DOM.

/** A drag past this share of the sheet's height commits. */
export const COMMIT_FRACTION = 0.3;
/** A flick faster than this (pixels per millisecond) commits whatever the distance. */
export const FLICK_SPEED = 0.5;
/** The finger must move this far (pixels) before a pull is a pull and not a tap. */
export const DRAG_SLOP = 8;
/** Only the last stretch of the drag counts toward speed (milliseconds). */
export const VELOCITY_WINDOW_MS = 100;

/** How far the finger has moved in the direction of the drag; negative when it went the other way. */
export function travelOf(startY, y, direction) {
  return direction === 'up' ? startY - y : y - startY;
}

/** 0 (closed) to 1 (fully open) for a finger that has moved `travel` pixels over a sheet `height` pixels tall. */
export function progressFor(travel, height) {
  if (!(height > 0) || !Number.isFinite(travel)) return 0;
  return Math.min(1, Math.max(0, travel / height));
}

/** True when a vertical pull has started: past the slop, and clearly more up or down than sideways. */
export function isPull(dx, dy, direction) {
  const along = direction === 'up' ? -dy : dy;
  return along > DRAG_SLOP && Math.abs(dy) > Math.abs(dx) * 1.2;
}

/**
 * Adds a sample of (time, travel) and drops the ones older than the window.
 * @param {{t: number, travel: number}[]} samples
 */
export function pushSample(samples, t, travel) {
  samples.push({ t, travel });
  while (samples.length > 2 && t - samples[0].t > VELOCITY_WINDOW_MS) samples.shift();
  return samples;
}

/** Pixels per millisecond in the direction of the drag (negative when the finger is coming back). */
export function velocityOf(samples) {
  if (!samples || samples.length < 2) return 0;
  const a = samples[0];
  const b = samples.at(-1);
  const dt = b.t - a.t;
  return dt > 0 ? (b.travel - a.travel) / dt : 0;
}

/**
 * Open (or close) on release? Yes past about 30% of the height or on a quick flick in that direction;
 * a quick flick back the other way always cancels.
 * @param {{travel: number, height: number, velocity: number}} o  all in the direction of the drag
 */
export function shouldCommit({ travel, height, velocity }) {
  if (velocity >= FLICK_SPEED) return true;
  if (velocity <= -FLICK_SPEED) return false;
  return progressFor(travel, height) >= COMMIT_FRACTION;
}

/** How long the rest of the move takes: 220 to 300 ms, a little shorter for a long way left or a fast finger. */
export function settleMs(remaining, velocity = 0) {
  const r = Math.min(1, Math.max(0, Number.isFinite(remaining) ? remaining : 1));
  const v = Math.min(2, Math.max(0, Number.isFinite(velocity) ? velocity : 0));
  return Math.round(Math.min(300, Math.max(220, 300 - (1 - r) * 40 - v * 30)));
}

// ---- the expanding player panel ---------------------------------------------------------------------

/** The expanded panel is at most this share of the screen's height. */
export const MAX_PANEL_FRACTION = 0.75;

/**
 * How tall the extra controls under the transport row are: all of their content, but never more than
 * the panel's share of the screen once the transport part (`head`) is counted. The rest scrolls inside.
 */
export function extraHeightFor({ content, head, viewport }) {
  const room = Math.max(0, viewport * MAX_PANEL_FRACTION - head);
  return Math.max(0, Math.min(Number.isFinite(content) ? content : 0, room));
}

/**
 * Where the panel is (0 collapsed, 1 expanded) after a finger has moved `travel` pixels up (positive)
 * or down (negative) from where the drag began at `start`. One to one with the finger.
 */
export function panelProgress(start, travelUp, extra) {
  if (!(extra > 0) || !Number.isFinite(travelUp)) return Math.min(1, Math.max(0, start));
  return Math.min(1, Math.max(0, start + travelUp / extra));
}

/** Settles open (true) or shut (false) on release. `travel` and `velocity` are in the direction of the drag. */
export function settleOpen({ startedOpen, travel, extra, velocity }) {
  const commit = shouldCommit({ travel, height: extra, velocity });
  return startedOpen ? !commit : commit;
}

// ---- the hint ---------------------------------------------------------------------------------------

export const HINT_COUNT_KEY = 'lector-pull-hint-count';
export const HINT_LEARNED_KEY = 'lector-pull-hint-learned';
/** The hint is shown the first few times the reader opens. */
export const HINT_MAX_SHOWS = 3;

/** @returns {{count: number, learned: boolean}} */
export function readHint(storage) {
  try {
    const n = Number.parseInt(storage?.getItem(HINT_COUNT_KEY) ?? '0', 10);
    return { count: Number.isFinite(n) && n > 0 ? n : 0, learned: storage?.getItem(HINT_LEARNED_KEY) === '1' };
  } catch {
    return { count: 0, learned: true }; // no storage: do not nag
  }
}

export function shouldShowHint({ count, learned }) {
  return !learned && count < HINT_MAX_SHOWS;
}

/** Counts one showing. Returns true when the hint should be shown this time. */
export function takeHint(storage) {
  const state = readHint(storage);
  if (!shouldShowHint(state)) return false;
  try {
    storage.setItem(HINT_COUNT_KEY, String(state.count + 1));
  } catch {
    return false;
  }
  return true;
}

/** The sheet was pulled up by a swipe: the hint has done its job. */
export function markPullLearned(storage) {
  try {
    storage.setItem(HINT_LEARNED_KEY, '1');
  } catch {
    /* ignore */
  }
}
