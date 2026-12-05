import { describe, it, expect } from 'vitest';
import { splitToLimit } from '../src/playback/chunker.js';

describe('splitToLimit', () => {
  it('returns short text untouched', () => {
    expect(splitToLimit('Short sentence.', 100)).toEqual(['Short sentence.']);
  });

  it('never exceeds the limit and never loses a character', () => {
    const long = Array.from({ length: 60 }, (_, i) => `clause number ${i}`).join(', ') + '.';
    const pieces = splitToLimit(long, 120);
    expect(pieces.join('')).toBe(long);
    expect(Math.max(...pieces.map((p) => p.length))).toBeLessThanOrEqual(120);
  });

  it('prefers semicolons over commas', () => {
    const text = 'aaaa bbbb, cccc; dddd eeee, ffff.';
    const pieces = splitToLimit(text, 20);
    expect(pieces[0]).toBe('aaaa bbbb, cccc;');
    expect(pieces.join('')).toBe(text);
  });

  it('hard-splits text with no separators, at spaces where possible', () => {
    const text = 'word '.repeat(100).trim();
    const pieces = splitToLimit(text, 50);
    expect(pieces.join('')).toBe(text);
    expect(pieces.every((p) => p.length <= 50)).toBe(true);
  });

  it('hard-splits a single enormous token', () => {
    const text = 'x'.repeat(1000);
    const pieces = splitToLimit(text, 100);
    expect(pieces.join('')).toBe(text);
    expect(pieces.every((p) => p.length <= 100)).toBe(true);
  });

  it('honours a custom unit counter', () => {
    const text = 'one two three four five six seven eight nine ten';
    const count = (s) => s.split(/\s+/).filter(Boolean).length;
    const pieces = splitToLimit(text, 3, count);
    expect(pieces.join('')).toBe(text);
    expect(pieces.every((p) => count(p) <= 3)).toBe(true);
  });
});
