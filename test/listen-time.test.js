import { describe, it, expect } from 'vitest';
import { listenMinutes, totalMinutes, formatListen, formatListenLong } from '../mobile/web/lib/listen-time.js';

describe('listening time', () => {
  it('assumes 16 words a sentence and 165 words a minute at speed 1', () => {
    expect(listenMinutes(165, 1)).toBeCloseTo(16, 5);
    expect(listenMinutes(165, 2)).toBeCloseTo(8, 5);
    expect(listenMinutes(165, 0.5)).toBeCloseTo(32, 5);
  });
  it('treats a missing or odd sentence count as unknown', () => {
    for (const v of [undefined, null, 0, -3, NaN, 'x']) expect(listenMinutes(v)).toBe(null);
  });
  it('falls back to speed 1 for a bad rate', () => {
    expect(listenMinutes(165, 0)).toBeCloseTo(16, 5);
    expect(listenMinutes(165, undefined)).toBeCloseTo(16, 5);
  });
  it('adds up the items that have a count and skips the rest', () => {
    expect(totalMinutes([{ sentences: 165 }, { sentences: 165 }, {}], 1)).toBeCloseTo(32, 5);
    expect(totalMinutes([{}, { sentences: 0 }])).toBe(null);
    expect(totalMinutes([])).toBe(null);
  });
  it('formats short, hourly and round times', () => {
    expect(formatListen(0.2)).toBe('1 min');
    expect(formatListen(1)).toBe('1 min');
    expect(formatListen(11.6)).toBe('12 min');
    expect(formatListen(59.4)).toBe('59 min');
    expect(formatListen(59.6)).toBe('1 h');
    expect(formatListen(100)).toBe('1 h 40 min');
    expect(formatListen(102)).toBe('1 h 40 min');
    expect(formatListen(370)).toBe('6 h 10 min');
    expect(formatListen(360)).toBe('6 h');
    expect(formatListen(null)).toBe('');
    expect(formatListen(0)).toBe('');
  });
  it('speaks the same time in words', () => {
    expect(formatListenLong(100)).toBe('1 hour 40 minutes');
    expect(formatListenLong(120)).toBe('2 hours');
    expect(formatListenLong(1)).toBe('1 minute');
    expect(formatListenLong(12)).toBe('12 minutes');
    expect(formatListenLong(undefined)).toBe('');
  });
});
