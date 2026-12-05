// SPDX-License-Identifier: GPL-3.0-or-later
// Text preparation for the Piper voices: tidy quotes and dashes, turn text into the sounds the
// voice is trained on (espeak-ng, "en-gb-x-rp", as Piper does), then into the voice's own numbers.
// Numbers, money and dates are read by espeak-ng itself, so no word is rewritten here beyond
// titles. Sounds the voice has no number for are skipped, as Piper itself skips them; they are
// sounds, never text, and every word of the input still reaches espeak-ng.
import { phonemize } from 'phonemizer';

// Each voice names the espeak-ng voice it was trained with in its configuration (Alba 'en-gb-x-rp', Joe 'en-us', Cori 'en').
const DEFAULT_ESPEAK_VOICE = 'en-gb-x-rp';
// Marks the voice knows, which stay in the text so the voice can pause and rise and fall at them.
const PUNCT_SPLIT = /(\s*[;:,.!?"()]+\s*)+/g;

/** Cuts text into runs of words and runs of punctuation, in order, losing nothing. */
export function splitKeepingPunctuation(text) {
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(PUNCT_SPLIT)) {
    if (last < m.index) parts.push({ match: false, text: text.slice(last, m.index) });
    if (m[0].length > 0) parts.push({ match: true, text: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ match: false, text: text.slice(last) });
  return parts;
}

/** Quotes, dashes and layout made plain, so punctuation lands on marks the voice knows. */
export function normalisePiper(text) {
  return text
    .replace(/[‘’]/g, "'")
    .replace(/[“”«»]/g, '"')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/…/g, '...')
    .replace(/[{[]/g, '(')
    .replace(/[}\]]/g, ')')
    .replace(/[¡¿]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\bD[Rr]\.(?= [A-Z])/g, 'Doctor')
    .replace(/\b(?:Mr\.|MR\.(?= [A-Z]))/g, 'Mister')
    .replace(/\b(?:Ms\.|MS\.(?= [A-Z]))/g, 'Miss')
    .replace(/\betc\.(?! [A-Z])/gi, 'etc')
    .trim();
}

/** Text to the sound string espeak-ng makes for it, punctuation kept where it fell. */
export async function toPiperPhonemes(text, espeakVoice = DEFAULT_ESPEAK_VOICE) {
  const parts = splitKeepingPunctuation(normalisePiper(text));
  const out = await Promise.all(parts.map(async (p) => (p.match ? p.text : (await phonemize(p.text, espeakVoice)).join(' '))));
  return out.join('').trim();
}

/**
 * The numbers Piper's model takes (as piper's own voice.py does): start mark, then each sound
 * followed by a blank, then the end mark. Sounds without a number are skipped.
 * @param {string} phonemes
 * @param {Record<string, number[]>} idMap  phoneme_id_map from the voice's .onnx.json
 */
export function toPiperIds(phonemes, idMap) {
  const ids = [...idMap['^']];
  for (const ch of phonemes.normalize('NFD')) {
    const id = idMap[ch];
    if (!id) continue;
    ids.push(...id, ...idMap._);
  }
  ids.push(...idMap.$);
  return ids;
}
