// SPDX-License-Identifier: GPL-3.0-or-later
// Shared fast-check arbitraries and helpers for the fuzz suites (npm run fuzz).
//   FUZZ_RUNS   runs per property (default 150; the scheduled CI run uses 2000)
//   FUZZ_SEED   fix the seed to replay a failure (fast-check prints it on failure)
import * as fc from 'fast-check';

export const RUNS = Number(process.env.FUZZ_RUNS) || 150;
export const params = (extra = {}) => ({
  numRuns: RUNS,
  ...(process.env.FUZZ_SEED ? { seed: Number(process.env.FUZZ_SEED) } : {}),
  ...extra,
});

const TRICKY = [
  'a', 'b', 'Z', ' ', ' ', '\n', '\r\n', '\t', '.', '?', '!', ',', ';', ':', '"', "'", ')', '(', '-', '\u2014', '...', '\u2026',
  'e.g.', 'i.e.', 'Dr.', 'Mr.', 'Mrs.', 'No.', 'Fig.', 'etc.', 'vs.', 'O. Reg.', 'U.S.A.', '3.14', '12:30', 'https://a.b/c?d=1', 'x@y.z',
  '\u00a0', '\u200b', '\u202e', '\u202c', '\ufeff', '\u00ad', '\u0000', '\u0007', '\u001b', '\u007f', '\u0085', '\u2028', '\u2029',
  '\ud83d', '\ude00', '\u{1F600}', '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}', '\u00e9', 'e\u0301', '\u0627\u0644', '\u4e2d\u6587', '\u3002', '\uff01', '\u{E0041}', '\u{10FFFF}',
];

const unit = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom(...TRICKY) },
  { weight: 2, arbitrary: fc.integer({ min: 0, max: 0xffff }).map((c) => String.fromCharCode(c)) }, // any UTF-16 unit, lone surrogates included
  { weight: 2, arbitrary: fc.integer({ min: 0, max: 0x10ffff }).filter((c) => c < 0xd800 || c > 0xdfff).map((c) => String.fromCodePoint(c)) },
  { weight: 3, arbitrary: fc.constantFrom('the', 'a', 'of', 'report', 'Smith', 'Toronto', 'word', 'and') },
);
const goodUnit = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom(...TRICKY.filter((s) => s.isWellFormed())) },
  { weight: 2, arbitrary: fc.integer({ min: 0x20, max: 0x10ffff }).filter((c) => c < 0xd800 || c > 0xdfff).map((c) => String.fromCodePoint(c)) },
  { weight: 3, arbitrary: fc.constantFrom('the', 'a', 'of', 'report', 'Smith', 'Toronto', 'word', 'and') },
);

/** Arbitrary text, lone surrogates and control characters allowed. */
export const anyText = (maxLength = 300) => fc.array(unit, { maxLength }).map((a) => a.join(''));
/** Arbitrary text that is well formed UTF-16 (no lone surrogates). */
export const goodText = (maxLength = 300) => fc.array(goodUnit, { maxLength }).map((a) => a.join(''));
/** Prose-like text: words and sentence punctuation, for properties that need real sentences. */
export const prose = fc.array(
  fc.oneof(
    fc.constantFrom('The', 'council', 'met', 'Dr.', 'Smith', 'said', 'No.', '5', 'e.g.', 'Mr.', 'it', 'was', 'late', 'U.S.', 'Fig.', '3.5', '\u201chello\u201d'),
    fc.constantFrom('.', '?', '!', '. ', '\n', '\n\n', ',', ';'),
  ),
  { maxLength: 120 },
).map((a) => a.join(' '));

export const bytes = (maxLength = 400) => fc.uint8Array({ maxLength });

/** Non-whitespace characters, as an array of code points (surrogate pairs kept whole). */
export const nonWs = (s) => [...s].filter((c) => !/\s/u.test(c));
export const hasLoneSurrogate = (s) => !s.isWellFormed();

/** Time a function; returns milliseconds. */
export function timed(fn) {
  const t = performance.now();
  const v = fn();
  return { ms: performance.now() - t, v };
}
export { fc };
