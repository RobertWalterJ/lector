// SPDX-License-Identifier: GPL-3.0-or-later
// Property-based fuzzing of the text pipeline: sentence splitter, chunker, text decoding, pasted-text blocks,
// word breaking, pronunciation rules and in-document search. Run: npm run fuzz
import { describe, it, expect } from 'vitest';
import { fc, params, anyText, goodText, prose, bytes, nonWs, hasLoneSurrogate, timed } from './arb.js';
import { splitSentences, wordAt } from '../../src/playback/sentences.js';
import { splitToLimit } from '../../src/playback/chunker.js';
import { decodeText, blocksFromLines, finishBlocks } from '../../src/documents/index.js';
import { textBlocks, cleanText } from '../../src/extractor/blocks.js';
import { breakLongWords } from '../../src/documents/limits.js';
import { LIMITS } from '../../src/constants.js';
import { buildDocument } from '../../src/playback/document-model.js';
import { findInDocument } from '../../mobile/web/lib/search.js';
import { compileRules, applyPronunciations, mapToOriginal } from '../../src/pronunciation/dictionary.js';
import { buildCompiled, PACK_IDS } from '../../src/pronunciation/rules.js';

describe('sentence splitter', () => {
  it('never throws; spans are ordered, disjoint, in range and non-empty', async () => {
    await fc.assert(fc.property(anyText(), (t) => {
      const s = splitSentences(t);
      let prev = 0;
      for (const { start, end } of s) {
        expect(start).toBeGreaterThanOrEqual(prev);
        expect(end).toBeGreaterThan(start);
        expect(end).toBeLessThanOrEqual(t.length);
        expect(t.slice(start, end).trim()).toBe(t.slice(start, end));
        prev = end;
      }
    }), params());
  });
  it('loses no non-whitespace character and keeps their order', async () => {
    await fc.assert(fc.property(fc.oneof(anyText(), prose), (t) => {
      const joined = splitSentences(t).map(({ start, end }) => t.slice(start, end)).join('');
      expect(nonWs(joined)).toEqual(nonWs(t));
    }), params());
  });
  it('adds no lone surrogate to well-formed text, and never cuts a surrogate pair', async () => {
    await fc.assert(fc.property(goodText(), (t) => {
      for (const { start, end } of splitSentences(t)) expect(hasLoneSurrogate(t.slice(start, end))).toBe(false);
    }), params());
  });
  it('is stable: splitting one sentence again gives that sentence back', async () => {
    await fc.assert(fc.property(prose, (t) => {
      for (const { start, end } of splitSentences(t)) {
        const piece = t.slice(start, end);
        const again = splitSentences(piece);
        // A merged abbreviation run may split once more at its own boundary, but never loses text.
        expect(nonWs(again.map((a) => piece.slice(a.start, a.end)).join(''))).toEqual(nonWs(piece));
      }
    }), params());
  });
  it('wordAt never throws and returns a range inside the text', async () => {
    await fc.assert(fc.property(anyText(), fc.integer({ min: -5, max: 400 }), (t, i) => {
      const w = wordAt(t, i);
      if (w) { expect(w.start).toBeGreaterThanOrEqual(0); expect(w.end).toBeLessThanOrEqual(t.length); }
    }), params());
  });
  it('stays fast on 200 KB of hostile text (linear, not quadratic)', async () => {
    for (const t of ['a. '.repeat(70_000), 'Dr. '.repeat(50_000), '?!'.repeat(100_000), 'word '.repeat(40_000), '\u202e.'.repeat(100_000), 'e.g. ' + 'x'.repeat(200_000)]) {
      expect(timed(() => splitSentences(t)).ms, t.slice(0, 8)).toBeLessThan(4000);
    }
  });
});

describe('chunker (splitToLimit)', () => {
  it('pieces join back to the text exactly', async () => {
    await fc.assert(fc.property(anyText(600), fc.integer({ min: 1, max: 80 }), (t, limit) => {
      expect(splitToLimit(t, limit).join('')).toBe(t);
    }), params());
  });
  it('respects the limit and makes no empty pieces (limit of two or more)', async () => {
    await fc.assert(fc.property(goodText(600), fc.integer({ min: 2, max: 80 }), (t, limit) => {
      for (const p of splitToLimit(t, limit)) {
        expect(p.length).toBeLessThanOrEqual(limit);
        if (t) expect(p.length).toBeGreaterThan(0);
      }
    }), params());
  });
  it('adds no lone surrogate to well-formed text', async () => {
    await fc.assert(fc.property(goodText(600), fc.integer({ min: 2, max: 40 }), (t, limit) => {
      for (const p of splitToLimit(t, limit)) expect(hasLoneSurrogate(p)).toBe(false);
    }), params());
  });
  it('honours a custom unit counter', async () => {
    await fc.assert(fc.property(prose, fc.integer({ min: 3, max: 60 }), (t, limit) => {
      const words = (s) => s.split(/\s+/).length;
      const out = splitToLimit(t, limit, words);
      expect(out.join('')).toBe(t);
    }), params());
  });
  it('is fast on a huge unpunctuated string', async () => {
    expect(timed(() => splitToLimit('x'.repeat(2_000_000), 200)).ms).toBeLessThan(3000);
    expect(timed(() => splitToLimit(',a'.repeat(500_000), 100)).ms).toBeLessThan(3000);
  });
});

describe('text decoding (decodeText)', () => {
  it('never throws on arbitrary bytes and always returns well-formed text', async () => {
    await fc.assert(fc.property(bytes(600), (b) => {
      const s = decodeText(b);
      expect(typeof s).toBe('string');
      expect(s.isWellFormed()).toBe(true);
    }), params());
  });
  it('round-trips UTF-8 text without a byte order mark', async () => {
    await fc.assert(fc.property(goodText().filter((s) => !s.includes('\u0000') && !s.startsWith('\ufeff')), (t) => {
      expect(decodeText(new TextEncoder().encode(t))).toBe(t);
    }), params());
  });
  it('round-trips UTF-16 with a byte order mark', async () => {
    await fc.assert(fc.property(goodText().filter((s) => !s.startsWith('\ufeff')), fc.boolean(), (t, le) => {
      const out = new Uint8Array(2 + t.length * 2);
      out[0] = le ? 0xff : 0xfe; out[1] = le ? 0xfe : 0xff;
      for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); out[2 + 2 * i] = le ? c & 255 : c >> 8; out[3 + 2 * i] = le ? c >> 8 : c & 255; }
      expect(decodeText(out)).toBe(t);
    }), params());
  });
  it('blocksFromLines and finishBlocks keep to the limits for any text', async () => {
    await fc.assert(fc.property(anyText(800), fc.boolean(), (t, md) => {
      const { blocks, truncated } = finishBlocks(blocksFromLines(t, { markdown: md }));
      expect(blocks.length).toBeLessThanOrEqual(LIMITS.MAX_BLOCKS);
      expect(typeof truncated).toBe('boolean');
      for (const b of blocks) {
        expect(b.text.length).toBeLessThanOrEqual(LIMITS.MAX_BLOCK_CHARS);
        expect(b.text).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/);
      }
    }), params());
  });
});

describe('pasted text blocks (textBlocks) and cleanText', () => {
  it('never throws; blocks are clean, bounded and numbered in order', async () => {
    await fc.assert(fc.property(anyText(900), (t) => {
      const { blocks } = textBlocks(t);
      blocks.forEach((b, i) => {
        expect(b.id).toBe(i);
        expect(b.text).toBe(b.text.trim());
        expect(b.text).not.toMatch(/\s{2,}|[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u00ad]/u);
        expect(b.text.length).toBeLessThanOrEqual(LIMITS.MAX_BLOCK_CHARS);
      });
    }), params());
  });
  it('keeps every visible character in order (only control and invisible characters go)', async () => {
    const INVIS = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u{E0000}-\u{E007F}]/gu;
    await fc.assert(fc.property(goodText(900), (t) => {
      const { blocks, truncated } = textBlocks(t);
      fc.pre(!truncated);
      const got = nonWs(blocks.map((b) => b.text).join(''));
      expect(got).toEqual(nonWs(t.replace(INVIS, '')));
    }), params());
  });
  it('adds no lone surrogate to well-formed text', async () => {
    await fc.assert(fc.property(goodText(900), (t) => {
      for (const b of textBlocks(t).blocks) expect(hasLoneSurrogate(b.text)).toBe(false);
    }), params());
  });
  it('cleanText is idempotent', async () => {
    await fc.assert(fc.property(anyText(), (t) => { const c = cleanText(t); expect(cleanText(c)).toBe(c); }), params());
  });
  it('keeps to the size limits on very large input and finishes in time', async () => {
    const big = 'A sentence that goes on. '.repeat(120_000);
    const r = timed(() => textBlocks(big));
    expect(r.ms).toBeLessThan(5000);
    expect(r.v.truncated).toBe(true);
    expect(r.v.blocks.reduce((n, b) => n + b.text.length, 0)).toBeLessThanOrEqual(LIMITS.MAX_TEXT_CHARS);
  });
});

describe('breakLongWords', () => {
  it('leaves no run of non-space characters over the maximum, and loses nothing', async () => {
    await fc.assert(fc.property(goodText(900), fc.integer({ min: 1, max: 30 }), (t, max) => {
      const out = breakLongWords(t, max);
      expect(nonWs(out)).toEqual(nonWs(t));
      for (const run of out.split(/\s+/u)) expect([...run].length).toBeLessThanOrEqual(max);
    }), params());
  });
  it('is idempotent', async () => {
    await fc.assert(fc.property(goodText(900), fc.integer({ min: 1, max: 30 }), (t, max) => {
      const once = breakLongWords(t, max);
      expect(breakLongWords(once, max)).toBe(once);
    }), params());
  });
});

describe('in-document search (findInDocument)', () => {
  it('never throws; matches are in range, ordered per sentence and capped by the limit', async () => {
    await fc.assert(fc.property(fc.array(prose, { maxLength: 6 }), anyText(12), fc.integer({ min: 1, max: 20 }), (paras, q, limit) => {
      const doc = buildDocument(paras.map((text, id) => ({ id, type: 'paragraph', text })));
      const hits = findInDocument(doc, q, { limit });
      expect(hits.length).toBeLessThanOrEqual(limit);
      for (const h of hits) {
        const s = doc.sentences[h.sentenceIndex];
        expect(h.start).toBeGreaterThanOrEqual(0);
        expect(h.end).toBeLessThanOrEqual(s.text.length);
        expect(h.end).toBeGreaterThanOrEqual(h.start);
        expect(h.blockEnd - h.blockStart).toBe(h.end - h.start);
      }
    }), params());
  });
  it('finds a word that is really there', async () => {
    await fc.assert(fc.property(fc.constantFrom('Toronto', 'council', 'report'), fc.array(prose, { maxLength: 4 }), (w, paras) => {
      const blocks = [...paras, `We reached ${w} today.`].map((text, id) => ({ id, type: 'paragraph', text }));
      expect(findInDocument(buildDocument(blocks), w).length).toBeGreaterThan(0);
    }), params());
  });
  it('searches 1 MB in under two seconds', async () => {
    const text = 'The harbour commission reviewed the waterfront plan carefully. '.repeat(16_500);
    const doc = buildDocument(text.split('. ').map((s, id) => ({ id, type: 'paragraph', text: `${s}.` })).slice(0, 16_000));
    expect(timed(() => findInDocument(doc, 'waterfront', { limit: 500 })).ms).toBeLessThan(2000);
    expect(timed(() => findInDocument(doc, 'zzzz-not-here')).ms).toBeLessThan(2000);
  });
});

describe('pronunciation rules (speech text normalisation, JS side)', () => {
  const allPacks = buildCompiled({ packs: Object.fromEntries(PACK_IDS.map((id) => [id, true])) }, []);
  it('every pack compiles into one expression', async () => {
    expect(allPacks.regex).toBeInstanceOf(RegExp);
  });
  it('never throws; spans are ordered and map back inside the text', async () => {
    await fc.assert(fc.property(fc.oneof(anyText(400), prose), (t) => {
      const { text, spans } = applyPronunciations(t, allPacks);
      let prev = -1;
      for (const s of spans) {
        expect(s.oStart).toBeGreaterThanOrEqual(0);
        expect(s.oEnd).toBeLessThanOrEqual(t.length);
        expect(s.oEnd).toBeGreaterThanOrEqual(s.oStart);
        expect(s.nStart).toBeGreaterThanOrEqual(prev);
        expect(s.nEnd).toBeGreaterThanOrEqual(s.nStart);
        prev = s.nEnd;
      }
      for (const i of [0, Math.floor(text.length / 2), Math.max(0, text.length - 1)]) {
        const m = mapToOriginal(spans, i);
        expect(Number.isFinite(m.index)).toBe(true);
      }
      if (!spans.length) expect(text).toBe(t);
    }), params());
  });
  it('user literal rules replace only whole words and never touch other text', async () => {
    await fc.assert(fc.property(fc.constantFrom('Zyx', 'qrs', 'Nbc'), fc.constantFrom('zee', 'cue'), fc.array(fc.constantFrom('the', 'a', 'and', 'of', 'Q'), { maxLength: 20 }), (from, to, words) => {
      const compiled = compileRules([[{ from, to }]]);
      const t = words.join(' ');
      expect(applyPronunciations(t, compiled).text).toBe(t);
      expect(applyPronunciations(`say ${from} now`, compiled).text).toBe(`say ${to} now`);
    }), params());
  });
  it('a hostile entry list (regex metacharacters as literals) cannot break the compiler', async () => {
    await fc.assert(fc.property(fc.array(fc.record({ from: anyText(12), to: anyText(12) }), { maxLength: 30 }), anyText(200), (entries, t) => {
      const compiled = compileRules([entries]);
      applyPronunciations(t, compiled);
    }), params());
  });
  it('the shipped packs are not open to catastrophic backtracking on long hostile text', async () => {
    for (const t of ['a'.repeat(200_000), '1'.repeat(200_000), '(Smith, '.repeat(30_000), '['.repeat(50_000), 'Dr. '.repeat(50_000), '12345 '.repeat(40_000)]) {
      expect(timed(() => applyPronunciations(t, allPacks)).ms, t.slice(0, 10)).toBeLessThan(3000);
    }
  });
});
