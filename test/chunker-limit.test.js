// SPDX-License-Identifier: GPL-3.0-or-later
// Found by fuzzing (test/fuzz): a hard split that broke at a space used to keep the space and run one unit over the limit.
import { describe, it, expect } from 'vitest';
import { splitToLimit } from '../src/playback/chunker.js';

describe('splitToLimit never exceeds the limit', () => {
  it.each([['O. Reg.', 2], ['thea ', 2], ['ab cd ef gh', 3], ['a '.repeat(50), 4]])('%j at limit %i', (text, limit) => {
    const out = splitToLimit(text, limit);
    expect(out.join('')).toBe(text);
    for (const p of out) expect(p.length).toBeLessThanOrEqual(limit);
  });
});
