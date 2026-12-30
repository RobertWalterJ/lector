// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, it, expect } from 'vitest';
import {
  COMMIT_FRACTION, DRAG_SLOP, MAX_PANEL_FRACTION, extraHeightFor, panelProgress, settleOpen, FLICK_SPEED, HINT_COUNT_KEY, HINT_LEARNED_KEY, HINT_MAX_SHOWS,
  isPull, markPullLearned, progressFor, pushSample, readHint, settleMs, shouldCommit, shouldShowHint, takeHint, travelOf, velocityOf,
} from '../mobile/web/lib/sheet-drag.js';
import { createScreenKeeper, keepScreenWanted } from '../mobile/web/lib/keep-screen.js';
import { sanitizeExtras } from '../mobile/web/lib/prefs.js';
import { voiceLoadingText } from '../mobile/web/lib/now-playing.js';

const memory = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)) };
};

describe('drag geometry', () => {
  it('measures travel in the direction of the drag', () => {
    expect(travelOf(500, 420, 'up')).toBe(80);
    expect(travelOf(500, 540, 'up')).toBe(-40);
    expect(travelOf(100, 190, 'down')).toBe(90);
  });
  it('turns travel into progress, clamped', () => {
    expect(progressFor(100, 400)).toBe(0.25);
    expect(progressFor(-20, 400)).toBe(0);
    expect(progressFor(900, 400)).toBe(1);
    expect(progressFor(10, 0)).toBe(0);
    expect(progressFor(NaN, 400)).toBe(0);
  });
  it('calls it a pull only past the slop and when mostly vertical', () => {
    expect(isPull(0, -(DRAG_SLOP - 1), 'up')).toBe(false);
    expect(isPull(2, -(DRAG_SLOP + 4), 'up')).toBe(true);
    expect(isPull(40, -30, 'up')).toBe(false); // sideways
    expect(isPull(0, 30, 'up')).toBe(false); // the wrong way
    expect(isPull(0, 30, 'down')).toBe(true);
  });
});

describe('velocity', () => {
  it('measures pixels per millisecond over the last 100 ms', () => {
    const s = [];
    pushSample(s, 0, 0);
    pushSample(s, 50, 20);
    pushSample(s, 100, 60);
    expect(velocityOf(s)).toBeCloseTo(0.6, 5);
    pushSample(s, 250, 60); // held still: the old samples fall away
    expect(Math.abs(velocityOf(s))).toBeLessThan(0.01);
  });
  it('is zero with nothing to go on', () => {
    expect(velocityOf([])).toBe(0);
    expect(velocityOf([{ t: 1, travel: 5 }])).toBe(0);
    expect(velocityOf([{ t: 1, travel: 5 }, { t: 1, travel: 9 }])).toBe(0);
  });
});

describe('open or spring back', () => {
  it('opens past 30% of the height', () => {
    expect(shouldCommit({ travel: 400 * COMMIT_FRACTION + 1, height: 400, velocity: 0 })).toBe(true);
    expect(shouldCommit({ travel: 400 * COMMIT_FRACTION - 5, height: 400, velocity: 0.1 })).toBe(false);
  });
  it('opens on a flick up even from a short distance', () => {
    expect(shouldCommit({ travel: 30, height: 400, velocity: FLICK_SPEED + 0.1 })).toBe(true);
  });
  it('springs back on a flick the other way, however far it went', () => {
    expect(shouldCommit({ travel: 380, height: 400, velocity: -(FLICK_SPEED + 0.1) })).toBe(false);
  });
  it('settles in 220 to 300 ms', () => {
    for (const r of [0, 0.2, 0.5, 1]) for (const v of [0, 0.5, 3]) {
      const ms = settleMs(r, v);
      expect(ms).toBeGreaterThanOrEqual(220);
      expect(ms).toBeLessThanOrEqual(300);
    }
    expect(settleMs(1, 0)).toBe(300);
    expect(settleMs(0.1, 2)).toBeLessThan(settleMs(1, 0));
    expect(settleMs(NaN, NaN)).toBe(300);
  });
});

describe('the pull-up hint', () => {
  it('shows the first three times, then stops', () => {
    const st = memory();
    const shown = [];
    for (let i = 0; i < 5; i++) shown.push(takeHint(st));
    expect(shown).toEqual([true, true, true, false, false]);
    expect(HINT_MAX_SHOWS).toBe(3);
    expect(st.getItem(HINT_COUNT_KEY)).toBe('3');
  });
  it('never shows again once the sheet has been pulled up', () => {
    const st = memory();
    expect(takeHint(st)).toBe(true);
    markPullLearned(st);
    expect(st.getItem(HINT_LEARNED_KEY)).toBe('1');
    expect(takeHint(st)).toBe(false);
    expect(shouldShowHint(readHint(st))).toBe(false);
  });
  it('reads junk as a fresh start, and does not nag without storage', () => {
    const st = memory();
    st.setItem(HINT_COUNT_KEY, 'lots');
    expect(readHint(st)).toEqual({ count: 0, learned: false });
    expect(takeHint(null)).toBe(false);
    expect(takeHint({ getItem: () => null, setItem: () => { throw new Error('full'); } })).toBe(false);
  });
});

describe('keep the screen on', () => {
  const on = { pref: true, native: true, reading: true, view: 'reader', visible: true };
  it('wants it only while reading, in the reader, in front, with the setting on', () => {
    expect(keepScreenWanted(on)).toBe(true);
    expect(keepScreenWanted({ ...on, pref: false })).toBe(false);
    expect(keepScreenWanted({ ...on, native: false })).toBe(false);
    expect(keepScreenWanted({ ...on, reading: false })).toBe(false);
    expect(keepScreenWanted({ ...on, view: 'library' })).toBe(false);
    expect(keepScreenWanted({ ...on, visible: false })).toBe(false);
  });
  it('tells the phone only when it changes, and again after reset', () => {
    const sent = [];
    const k = createScreenKeeper((v) => sent.push(v));
    k.set(true); k.set(true); k.set(false); k.set(false);
    expect(sent).toEqual([true, false]);
    k.reset();
    k.set(false);
    expect(sent).toEqual([true, false, false]);
  });
  it('shrugs off a missing plugin', () => {
    const k = createScreenKeeper(() => { throw new Error('no plugin'); });
    expect(() => k.set(true)).not.toThrow();
    const k2 = createScreenKeeper(() => Promise.reject(new Error('x')));
    expect(() => k2.set(true)).not.toThrow();
  });
  it('is a saved setting, on by default', () => {
    expect(sanitizeExtras({}).keepScreenOn).toBe(true);
    expect(sanitizeExtras({ keepScreenOn: false }).keepScreenOn).toBe(false);
    expect(sanitizeExtras({ keepScreenOn: 'no' }).keepScreenOn).toBe(true);
  });
});

describe('voice loading line', () => {
  it('names the voice', () => {
    expect(voiceLoadingText('Emma')).toBe('Loading Emma…');
    expect(voiceLoadingText('')).toBe('Loading voice…');
  });
});

describe('the expanding player panel', () => {
  it('caps the extra controls so the whole panel is at most 75% of the screen', () => {
    expect(MAX_PANEL_FRACTION).toBe(0.75);
    expect(extraHeightFor({ content: 650, head: 206, viewport: 860 })).toBeCloseTo(439, 5);
    expect(extraHeightFor({ content: 200, head: 206, viewport: 860 })).toBe(200); // short content takes what it needs
    expect(extraHeightFor({ content: 500, head: 700, viewport: 800 })).toBe(0); // a tiny screen: nothing to show
    expect(extraHeightFor({ content: NaN, head: 100, viewport: 800 })).toBe(0);
  });
  it('follows the finger one to one from where the drag began', () => {
    expect(panelProgress(0, 100, 400)).toBe(0.25);
    expect(panelProgress(1, -100, 400)).toBe(0.75); // pulling down from open
    expect(panelProgress(0.5, 1000, 400)).toBe(1);
    expect(panelProgress(0.5, -1000, 400)).toBe(0);
    expect(panelProgress(0.4, 50, 0)).toBe(0.4);
  });
  it('opens past 30% or on an upward flick, and closes the same way when it starts open', () => {
    expect(settleOpen({ startedOpen: false, travel: 0.31 * 400, extra: 400, velocity: 0 })).toBe(true);
    expect(settleOpen({ startedOpen: false, travel: 0.2 * 400, extra: 400, velocity: 0 })).toBe(false);
    expect(settleOpen({ startedOpen: false, travel: 20, extra: 400, velocity: FLICK_SPEED })).toBe(true);
    expect(settleOpen({ startedOpen: true, travel: 0.31 * 400, extra: 400, velocity: 0 })).toBe(false);
    expect(settleOpen({ startedOpen: true, travel: 0.1 * 400, extra: 400, velocity: 0 })).toBe(true);
    expect(settleOpen({ startedOpen: true, travel: 10, extra: 400, velocity: FLICK_SPEED })).toBe(false);
  });
});
