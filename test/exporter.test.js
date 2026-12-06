// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, it, expect, vi } from 'vitest';
import {
  aspectSize, splitWords, estimateSpeechMs, sentencesWithinLimit, estimateWordTimings, limitQuote, cardLayout, fitQuote,
  validateSpec, buildSpec, normalizeChapters, exportErrorCopy, progressFraction, createExporter, MAX_CLIP_MS, ASPECT_SIZES,
} from '../mobile/web/lib/exporter.js';

describe('aspectSize', () => {
  it('gives the three sizes and falls back to square', () => {
    expect(aspectSize('square')).toEqual({ width: 1080, height: 1080 });
    expect(aspectSize('story')).toEqual({ width: 1080, height: 1920 });
    expect(aspectSize('wide')).toEqual({ width: 1920, height: 1080 });
    expect(aspectSize('banner')).toEqual(ASPECT_SIZES.square);
  });
});

describe('words and limits', () => {
  it('splits on whitespace and drops lone quotation marks', () => {
    expect(splitWords('  Call me\n\tIshmael ')).toEqual(['Call', 'me', 'Ishmael']);
    expect(splitWords('“ Call me ”')).toEqual(['Call', 'me']);
    expect(splitWords('')).toEqual([]);
    expect(splitWords(null)).toEqual([]);
  });

  it('estimates speaking time from length and rate', () => {
    expect(estimateSpeechMs('x'.repeat(150), 1)).toBe(10_000);
    expect(estimateSpeechMs('x'.repeat(150), 2)).toBe(5_000);
    expect(estimateSpeechMs('x'.repeat(150), 0)).toBe(10_000);
  });

  it('keeps leading sentences within the limit, at least one', () => {
    const timings = [0, 1, 2, 3].map((i) => ({ startMs: i * 30_000, endMs: i * 30_000 + 28_000 }));
    expect(sentencesWithinLimit(['a', 'b', 'c', 'd'], { timings })).toBe(3);
    expect(sentencesWithinLimit(['a'], { timings: [{ startMs: 0, endMs: 200_000 }] })).toBe(1);
    expect(sentencesWithinLimit([], {})).toBe(0);
    const long = 'x'.repeat(300); // 20 s each at rate 1
    expect(sentencesWithinLimit([long, long, long, long, long], { rate: 1 })).toBe(4);
    expect(sentencesWithinLimit([long, long, long, long, long], { rate: 2 })).toBe(5);
  });

  it('measures the limit from the first sentence, not from zero', () => {
    const timings = [{ startMs: 500_000, endMs: 540_000 }, { startMs: 540_500, endMs: 580_000 }, { startMs: 580_500, endMs: 640_000 }];
    expect(sentencesWithinLimit(['a', 'b', 'c'], { timings })).toBe(2);
    expect(MAX_CLIP_MS).toBe(90_000);
  });

  it('keeps only whole words when capping a quote', () => {
    const text = Array.from({ length: 80 }, (_, i) => `w${i}`).join(' ');
    const q = limitQuote(text);
    expect(q.words).toHaveLength(60);
    expect(q.truncated).toBe(true);
    expect(q.text.endsWith('w59')).toBe(true);
    expect(limitQuote('a b c').truncated).toBe(false);
  });
});

describe('estimateWordTimings', () => {
  it('shares each sentence over its words by length, relative to the first sentence', () => {
    const w = estimateWordTimings(['Hi there.', 'Yes.'], [{ startMs: 1000, endMs: 2000 }, { startMs: 2200, endMs: 2800 }]);
    expect(w.map((x) => x.text)).toEqual(['Hi', 'there.', 'Yes.']);
    expect(w[0]).toEqual({ text: 'Hi', startMs: 0, endMs: 300 }); // (2+1) of (3+7) weight
    expect(w[0].startMs).toBe(0);
    expect(w[1].endMs).toBe(1000);
    expect(w[2].startMs).toBe(1200);
    expect(w[2].endMs).toBe(1800);
  });

  it('is contiguous inside a sentence, monotonic overall, and skips empty sentences', () => {
    const sents = ['One two three four.', '', 'Five six.'];
    const w = estimateWordTimings(sents, [{ startMs: 0, endMs: 3000 }, { startMs: 3000, endMs: 3000 }, { startMs: 3300, endMs: 4500 }]);
    expect(w).toHaveLength(6);
    for (let i = 1; i < w.length; i++) expect(w[i].startMs).toBeGreaterThanOrEqual(w[i - 1].startMs);
    for (let i = 1; i < 4; i++) expect(w[i].startMs).toBe(w[i - 1].endMs);
    expect(w[3].endMs).toBe(3000);
  });

  it('accepts {text} sentences', () => {
    const w = estimateWordTimings([{ text: 'Go now' }], [{ startMs: 0, endMs: 900 }]);
    expect(w).toHaveLength(2);
  });
});

describe('card layout and fitting', () => {
  it('matches the native geometry (CardRenderer.geometry)', () => {
    const sq = cardLayout('square', { title: 'Moby-Dick', author: 'Herman Melville' });
    expect(sq).toMatchObject({ left: 120, textWidth: 840, maxFont: 76, ruleY: 1080 - 100 - 118 });
    expect(sq.textHeight).toBe(1080 - 100 - 118 - 78 - 120);
    const story = cardLayout('story', { title: 'T' });
    expect(story.textWidth).toBe(860);
    expect(story.ruleY).toBe(1920 - 300 - 78);
    const wide = cardLayout('wide', {});
    expect(wide.textWidth).toBe(1420);
    expect(wide.ruleY).toBe(1080 - 100 - 70);
  });

  it('uses the biggest type for a short quote and shrinks for a long one', () => {
    const short = fitQuote('Call me Ishmael.', 'square', { title: 'Moby-Dick', author: 'Herman Melville' });
    expect(short.fontPx).toBe(76);
    expect(short.truncated).toBe(false);
    const sixty = Array.from({ length: 60 }, () => 'wanderings').join(' ');
    const long = fitQuote(sixty, 'square', { title: 'Moby-Dick', author: 'Herman Melville' });
    expect(long.fontPx).toBeLessThan(76);
    expect(long.fontPx).toBeGreaterThanOrEqual(30);
  });

  it('drops whole words, never part of a word, when nothing fits', () => {
    const huge = Array.from({ length: 60 }, (_, i) => `${'x'.repeat(30)}${i}`).join(' ');
    const r = fitQuote(huge, 'square', { title: 'A', author: 'B' });
    expect(r.truncated).toBe(true);
    expect(r.words.length).toBeLessThan(60);
    expect(r.words.every((w) => /^x{30}\d+$/.test(w))).toBe(true);
  });

  it('never goes under six words even if they cannot fit', () => {
    const r = fitQuote(Array.from({ length: 20 }, () => 'x'.repeat(400)).join(' '), 'square');
    expect(r.words.length).toBeGreaterThanOrEqual(6);
  });
});

describe('validateSpec', () => {
  it('accepts a minimal spec and fills defaults', () => {
    const v = validateSpec({ quote: 'Call me Ishmael.' });
    expect(v.ok).toBe(true);
    expect(v.spec).toEqual({ template: 'lamp', aspect: 'square', quote: 'Call me Ishmael.', title: '' });
  });

  it('rejects unknown templates, sizes and empty quotes', () => {
    expect(validateSpec({ quote: 'x', template: 'neon' }).ok).toBe(false);
    expect(validateSpec({ quote: 'x', aspect: 'tall' }).ok).toBe(false);
    expect(validateSpec({ quote: '   ' }).ok).toBe(false);
    expect(validateSpec(undefined).ok).toBe(false);
  });

  it('carries author, source and page, and trims the quote to 60 words with matching word times', () => {
    const quote = Array.from({ length: 70 }, (_, i) => `w${i}`).join(' ');
    const words = Array.from({ length: 70 }, (_, i) => ({ text: `w${i}`, startMs: i * 100, endMs: i * 100 + 90 }));
    const v = validateSpec({ quote, author: ' Ann ', source: 'Gutenberg', page: 42, title: 'T', words }, { forVideo: true });
    expect(v.ok).toBe(true);
    expect(v.truncated).toBe(true);
    expect(v.spec.words).toHaveLength(60);
    expect(v.spec).toMatchObject({ author: 'Ann', source: 'Gutenberg', page: '42' });
  });

  it('flags word times that run backwards and clips that run too long', () => {
    expect(validateSpec({ quote: 'a b', words: [{ text: 'a', startMs: 500, endMs: 600 }, { text: 'b', startMs: 100, endMs: 200 }] }).ok).toBe(false);
    expect(validateSpec({ quote: 'a', words: [{ text: 'a', startMs: 0, endMs: 100_000 }] }, { forVideo: true }).ok).toBe(false);
    expect(validateSpec({ quote: 'a', words: [{ text: 'a', startMs: 0, endMs: 100_000 }] }).ok).toBe(true);
  });

  it('repairs an end before a start', () => {
    const v = validateSpec({ quote: 'a', words: [{ text: 'a', startMs: 300, endMs: 100 }] });
    expect(v.spec.words[0]).toEqual({ text: 'a', startMs: 300, endMs: 300 });
  });
});

describe('buildSpec', () => {
  it('joins sentences into the quote and attaches word timings', () => {
    const b = buildSpec({ sentences: [{ text: 'Call me Ishmael.' }, { text: 'Some years ago.' }], timings: [{ startMs: 0, endMs: 1200 }, { startMs: 1400, endMs: 2600 }], template: 'ink', aspect: 'story', title: 'Moby-Dick' });
    expect(b.ok).toBe(true);
    expect(b.spec.quote).toBe('Call me Ishmael. Some years ago.');
    expect(b.spec.words.map((w) => w.text)).toEqual(['Call', 'me', 'Ishmael.', 'Some', 'years', 'ago.']);
    expect(b.spec.words).toHaveLength(splitWords(b.spec.quote).length);
    expect(b.spec).toMatchObject({ template: 'ink', aspect: 'story' });
  });

  it('works without timings (card only)', () => {
    const b = buildSpec({ sentences: ['Hello there.'] });
    expect(b.ok).toBe(true);
    expect(b.spec.words).toBeUndefined();
  });
});

describe('normalizeChapters', () => {
  it('sorts, drops duplicates and out-of-range entries, and names the unnamed', () => {
    const c = normalizeChapters([{ sentence: 5, title: ' Two  words ' }, { sentence: 0, title: '' }, { sentence: 5, title: 'dup' }, { sentence: 99, title: 'far' }, { sentence: -1, title: 'neg' }, { sentence: 'x' }], 10);
    expect(c).toEqual([{ sentence: 0, title: 'Chapter 1' }, { sentence: 5, title: 'Two words' }]);
    expect(normalizeChapters(undefined, 3)).toEqual([]);
  });
});

describe('copy and progress', () => {
  it('gives plain words with no em dashes', () => {
    for (const code of ['cancelled', 'busy', 'too-long', 'not-installed', 'no-voice', 'tts-failed', 'tts-timeout', 'bad-spec', 'bad-audio', 'bad-path', 'failed', 'weird']) {
      const t = exportErrorCopy({ code });
      expect(t.length).toBeGreaterThan(3);
      expect(t).not.toMatch(/—/);
    }
    expect(exportErrorCopy('cancelled')).toBe('Cancelled.');
    expect(exportErrorCopy(null)).toBe(exportErrorCopy('failed'));
  });

  it('turns progress events into fractions', () => {
    expect(progressFraction({ done: 1, total: 4 })).toBe(0.25);
    expect(progressFraction({ done: 9, total: 4 })).toBe(1);
    expect(progressFraction({ done: 1, total: 0 })).toBe(0);
    expect(progressFraction(null)).toBe(0);
  });
});

function fakePlugin(overrides = {}) {
  const listeners = [];
  const plugin = {
    addListener: vi.fn(async (name, fn) => { listeners.push(fn); return { remove: vi.fn(async () => {}) }; }),
    audio: vi.fn(async () => {
      listeners.forEach((fn) => { fn({ op: 'audio', done: 1, total: 2 }); fn({ op: 'video', done: 1, total: 1 }); });
      return { path: '/c/a.m4a', durationMs: 2600, timings: [{ sentence: 0, startMs: 0, endMs: 1200 }, { sentence: 1, startMs: 1400, endMs: 2600 }] };
    }),
    card: vi.fn(async () => ({ path: '/c/a.png', width: 1080, height: 1080 })),
    video: vi.fn(async () => ({ path: '/c/a.mp4', durationMs: 3400, width: 1080, height: 1080 })),
    share: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    clear: vi.fn(async () => {}),
    ...overrides,
  };
  return plugin;
}

describe('createExporter', () => {
  it('audio: sends clean sentences, chapters, and reports only its own progress', async () => {
    const plugin = fakePlugin();
    const ex = createExporter(plugin);
    const seen = [];
    const r = await ex.audio({ sentences: ['A one.', { text: 'B two.' }], voiceId: 'neural:kokoro-bella', chapters: [{ sentence: 1, title: 'Two' }, { sentence: 7, title: 'x' }], onProgress: (f) => seen.push(f) });
    expect(r.path).toBe('/c/a.m4a');
    expect(plugin.audio).toHaveBeenCalledWith({ sentences: [{ text: 'A one.' }, { text: 'B two.' }], voiceId: 'neural:kokoro-bella', rate: 1, lang: '', title: 'audio', chapters: [{ sentence: 1, title: 'Two' }] });
    expect(seen).toEqual([0.5]);
  });

  it('audio: refuses when there is nothing to read', async () => {
    const ex = createExporter(fakePlugin());
    await expect(ex.audio({ sentences: [{ text: '  ' }] })).rejects.toMatchObject({ code: 'bad-spec' });
  });

  it('card and video validate before calling the plugin', async () => {
    const plugin = fakePlugin();
    const ex = createExporter(plugin);
    await expect(ex.card({ quote: '' })).rejects.toMatchObject({ code: 'bad-spec' });
    await expect(ex.video({ spec: { quote: 'x' } })).rejects.toMatchObject({ code: 'bad-audio' });
    expect(plugin.card).not.toHaveBeenCalled();
    expect(await ex.card({ quote: 'Hello', template: 'paper', aspect: 'wide' })).toMatchObject({ path: '/c/a.png' });
    expect(plugin.card.mock.calls[0][0].spec).toMatchObject({ template: 'paper', aspect: 'wide', quote: 'Hello' });
  });

  it('share passes only what it was given', async () => {
    const plugin = fakePlugin();
    const ex = createExporter(plugin);
    await ex.share({ paths: '/c/a.png', text: 'From Moby-Dick' });
    expect(plugin.share).toHaveBeenCalledWith({ paths: ['/c/a.png'], text: 'From Moby-Dick' });
    await expect(ex.share({})).rejects.toMatchObject({ code: 'bad-spec' });
  });

  it('quoteVideo reads the passage, then draws it with word timings', async () => {
    const plugin = fakePlugin();
    const ex = createExporter(plugin);
    const phases = [];
    const r = await ex.quoteVideo({ sentences: ['Call me Ishmael.', 'Some years ago.'], voiceId: 'system:x', template: 'night', aspect: 'story', title: 'Moby-Dick', author: 'Melville', onProgress: (f, p) => phases.push(p) });
    expect(r).toMatchObject({ videoPath: '/c/a.mp4', audioPath: '/c/a.m4a', sentencesUsed: 2 });
    const call = plugin.video.mock.calls[0][0];
    expect(call.audioPath).toBe('/c/a.m4a');
    expect(call.spec.words).toHaveLength(6);
    expect(call.spec).toMatchObject({ template: 'night', aspect: 'story', author: 'Melville' });
    expect(phases).toContain('audio');
  });

  it('quoteVideo refuses audio that came out much longer than 90 seconds', async () => {
    const plugin = fakePlugin({ audio: vi.fn(async () => ({ path: '/c/a.m4a', durationMs: 120_000, timings: [{ startMs: 0, endMs: 1000 }] })) });
    await expect(createExporter(plugin).quoteVideo({ sentences: ['Hi.'] })).rejects.toMatchObject({ code: 'too-long' });
  });
});
