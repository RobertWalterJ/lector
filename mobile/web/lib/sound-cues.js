// SPDX-License-Identifier: GPL-3.0-or-later
// Pure helpers for the reading cues (lib/sound.js plays them; main.js asks these two questions at the
// end of each sentence). No browser needed, so the tests cover them.

/** True when the reading crosses onto a new, known page between two sentences. */
export function pageChanged(pageOfSentence, from, to) {
  const a = pageOfSentence?.[from] || 0;
  const b = pageOfSentence?.[to] || 0;
  return a > 0 && b > 0 && a !== b;
}

/**
 * True when academic mode silently drops something from this sentence: a pronunciation rule that
 * speaks nothing. `apply` is applyPronunciations from src/pronunciation/dictionary.js (passed in so
 * this file stays free of imports).
 */
export function skipsIn(text, rules, apply) {
  if (!rules || !text) return false;
  try {
    const { spans } = apply(text, rules);
    return spans.some((s) => s.nEnd === s.nStart && s.oEnd > s.oStart);
  } catch {
    return false;
  }
}
