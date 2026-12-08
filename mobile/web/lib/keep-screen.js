// SPDX-License-Identifier: GPL-3.0-or-later
// Keeping the screen on while Lector reads. Pure decisions here; the window flag is set by the Reader plugin.

/**
 * True when the screen should stay on: the setting is on, this is the phone app, Lector is reading, the
 * reader is the screen showing, and the app is in front.
 */
export function keepScreenWanted({ pref, native, reading, view, visible }) {
  return Boolean(pref && native && reading && view === 'reader' && visible);
}

/**
 * Sends a change to the phone once, not on every state event. `apply(on)` may return a promise; a failure is
 * ignored (the screen then simply times out as usual).
 */
export function createScreenKeeper(apply) {
  let last = null;
  return {
    /** Returns true when the phone was told. */
    set(on) {
      const next = Boolean(on);
      if (next === last) return false;
      last = next;
      try {
        const r = apply(next);
        if (r && typeof r.catch === 'function') r.catch(() => {});
      } catch {
        /* the plugin is missing: nothing to do */
      }
      return true;
    },
    /** Forget what was sent, so the next set() tells the phone again (the app came back to the front). */
    reset() {
      last = null;
    },
  };
}
