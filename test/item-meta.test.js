// Library rows say where you are: progress and time left, not the date last opened.
import { describe, it, expect } from 'vitest';
import { itemMeta, minutesLeft, progressSpoken, progressText } from '../mobile/web/lib/item-meta.js';
import { listenMinutes } from '../mobile/web/lib/listen-time.js';

const long = { kind: 'url', source: 'toronto.ca', sentences: 330, progress: 0.5 }; // 330 sentences is about 30 min at 1x

describe('the library row line', () => {
  it('says Not started for an item that was never read', () => {
    expect(progressText({ sentences: 40, progress: 0 }, 'unread')).toBe('Not started');
    expect(progressText({ sentences: 40, progress: 0.4 }, 'unread')).toBe('Not started'); // marked as not started wins
  });
  it('says Finished for a finished item, whatever the place', () => {
    expect(progressText({ sentences: 40, progress: 0.2 }, 'finished')).toBe('Finished');
  });
  it('says the time left for an item in progress, and it shrinks as you read', () => {
    const half = progressText(long, 'reading');
    const most = progressText({ ...long, progress: 0.9 }, 'reading');
    expect(half).toMatch(/^\d+ min left$/);
    expect(most).toMatch(/^\d+ min left$/);
    expect(parseInt(half, 10)).toBeGreaterThan(parseInt(most, 10));
    expect(parseInt(half, 10)).toBe(Math.round(listenMinutes(330 * 0.5)));
  });
  it('gets quicker at a faster speed', () => {
    expect(minutesLeft(long, 2)).toBeCloseTo(minutesLeft(long, 1) / 2, 5);
  });
  it('falls back to a percentage when the length is unknown', () => {
    expect(progressText({ sentences: 0, progress: 0.6 }, 'reading')).toBe('60% read');
  });
  it('joins the source and the progress, and calls pasted text pasted text', () => {
    expect(itemMeta(long, 'reading')).toMatch(/^toronto\.ca \u00b7 \d+ min left$/);
    expect(itemMeta({ kind: 'text', source: '', sentences: 5, progress: 0 }, 'unread')).toBe('Pasted text \u00b7 Not started');
    expect(itemMeta({ kind: 'document', source: '', sentences: 5, progress: 0 }, 'unread')).toBe('Not started');
  });
  it('reads aloud in words for a screen reader', () => {
    expect(progressSpoken(long, 'reading')).toMatch(/minutes? left$/);
    expect(progressSpoken(long, 'finished')).toBe('Finished');
  });
});
