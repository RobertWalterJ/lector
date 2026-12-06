// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, it, expect } from 'vitest';
import { skipTarget, skipLabel, sanitizeSkip, sentenceSeconds, DEFAULT_SKIP } from '../mobile/web/lib/skip.js';

// 30 characters is 2 seconds at rate 1 (15 characters a second).
const mk = (n, len = 30) => Array.from({ length: n }, () => ({ text: 'x'.repeat(len) }));

describe('skip helper', () => {
  it('defaults to 10 seconds and rejects junk', () => {
    expect(DEFAULT_SKIP).toBe('10s');
    expect(sanitizeSkip('bogus')).toBe('10s');
    expect(sanitizeSkip('5s')).toBe('5s');
  });
  it('estimates duration from characters and rate', () => {
    expect(sentenceSeconds({ text: 'x'.repeat(30) }, 1)).toBe(2);
    expect(sentenceSeconds({ text: 'x'.repeat(30) }, 2)).toBe(1);
  });
  it('short sentences: 10 seconds is five 2-second sentences', () => {
    const s = mk(30);
    expect(skipTarget(s, 15, 1, '10s')).toBe(20);
    expect(skipTarget(s, 15, -1, '10s')).toBe(10);
    expect(skipTarget(s, 15, 1, '5s')).toBe(18); // 2 + 2 + 2 >= 5 after three
    expect(skipTarget(s, 15, -1, '5s')).toBe(12);
  });
  it('two sentences is exactly two', () => {
    const s = mk(10, 400);
    expect(skipTarget(s, 5, 1, '2s')).toBe(7);
    expect(skipTarget(s, 5, -1, '2s')).toBe(3);
  });
  it('one very long sentence: forward still moves one, back restarts it when far enough in', () => {
    const s = [...mk(3), { text: 'y'.repeat(1500) }, ...mk(3)]; // 100 seconds
    expect(skipTarget(s, 3, 1, '10s')).toBe(4);
    expect(skipTarget(s, 3, -1, '10s', { elapsedMs: 11000 })).toBe(3);
    expect(skipTarget(s, 3, -1, '10s', { elapsedMs: 0 })).toBe(0); // 2+2+2 s before it is under 10 s
  });
  it('counts time already spent in the current sentence before walking back', () => {
    const s = mk(30);
    expect(skipTarget(s, 15, -1, '10s', { elapsedMs: 1000 })).toBe(10); // 1 + 2*5 >= 10 needs five back
    expect(skipTarget(s, 15, -1, '10s', { elapsedMs: 9000 })).toBe(11); // capped at the sentence length (2 s), so four back
  });
  it('clamps at the start and end', () => {
    const s = mk(5);
    expect(skipTarget(s, 0, -1, '10s')).toBe(0);
    expect(skipTarget(s, 1, -1, '2s')).toBe(0);
    expect(skipTarget(s, 4, 1, '10s')).toBe(4);
    expect(skipTarget(s, 3, 1, '10s')).toBe(4);
    expect(skipTarget(s, 4, 1, '2s')).toBe(4);
    expect(skipTarget([], 0, 1)).toBe(0);
  });
  it('rate 2.0 halves the durations, so it skips twice as many sentences', () => {
    const s = mk(40);
    expect(skipTarget(s, 20, 1, '10s', { rate: 1 })).toBe(25);
    expect(skipTarget(s, 20, 1, '10s', { rate: 2 })).toBe(30);
    expect(skipTarget(s, 20, -1, '10s', { rate: 2 })).toBe(10);
  });
  it('uses real timings when given', () => {
    const s = mk(10);
    const real = Array(10).fill(5000);
    expect(skipTarget(s, 2, 1, '10s', { durationsMs: real })).toBe(4);
  });
  it('labels', () => {
    expect(skipLabel('10s', -1)).toBe('Back 10 seconds');
    expect(skipLabel('5s', 1)).toBe('Forward 5 seconds');
    expect(skipLabel('2s', 1)).toBe('Forward 2 sentences');
  });
});
