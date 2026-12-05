// @vitest-environment jsdom
// Android shell (mobile/web/lib). 2026-12-05: Robert asked for the Chrome extension as an app on
// his Android phone, opened from Chrome's Share menu, with recent items kept about a month.
import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';
import { interpretShared, firstWords } from '../mobile/web/lib/shared-input.js';
import { articleFromHtml, fetchArticle, ArticleError } from '../mobile/web/lib/article.js';
import { NativeTtsEngine } from '../mobile/web/lib/native-tts-engine.js';
import { prune, itemKey, normaliseUrl, createHistory, HISTORY } from '../mobile/web/lib/history.js';
import { loadPrefs, savePrefs, updatePrefs, PREFS_KEY } from '../mobile/web/lib/prefs.js';
import { CANCELED } from '../src/engines/speech-engine.js';

const DAY = 86_400_000;

describe('what was shared', () => {
  it('a bare address from Chrome is a link', () => {
    expect(interpretShared({ text: 'https://www.cbc.ca/news/canada/toronto/story-1.234' })).toEqual({ kind: 'url', url: 'https://www.cbc.ca/news/canada/toronto/story-1.234', title: '' });
  });
  it('a title then the address is a link, with the title kept', () => {
    const r = interpretShared({ text: 'Transit plan approved\nhttps://example.ca/a?b=1' });
    expect(r).toEqual({ kind: 'url', url: 'https://example.ca/a?b=1', title: 'Transit plan approved' });
  });
  it('the subject line wins as the title', () => {
    expect(interpretShared({ text: 'https://example.ca/x', subject: 'Page title' }).title).toBe('Page title');
  });
  it('drops punctuation stuck to the end of the address', () => {
    expect(interpretShared({ text: 'See (https://example.ca/x).' }).url).toBe('https://example.ca/x');
  });
  it('a long passage that contains a link is read as text', () => {
    const passage = 'This is a long passage. '.repeat(20) + 'https://example.ca/x';
    const r = interpretShared({ text: passage });
    expect(r.kind).toBe('text');
    expect(r.text).toBe(passage.trim());
  });
  it('plain text is text, titled by its first words', () => {
    const r = interpretShared({ text: 'Section 34 of the Planning Act sets out how zoning by-law amendments are made and appealed.' });
    expect(r.kind).toBe('text');
    expect(r.title.endsWith('…')).toBe(true);
    expect(r.title.length).toBeLessThanOrEqual(61);
  });
  it('ignores empty shares and non-web links', () => {
    expect(interpretShared({ text: '   ' })).toBeNull();
    expect(interpretShared({ text: 'javascript:alert(1)' }).kind).toBe('text');
    expect(firstWords('Short')).toBe('Short');
  });
});

const ARTICLE = `<!doctype html><html><head><title>Ignored site title</title>
<script>window.bad = 1</script></head><body>
<nav>Home News Sport</nav>
<article><h1>Council approves the new plan</h1>
<p>${'The council voted on Tuesday to approve the official plan amendment for the waterfront. '.repeat(4)}</p>
<p onclick="bad()">${'Residents spoke for and against the proposal at the public meeting. '.repeat(4)}</p>
<img src="x.png" onerror="bad()"><p>Final sentence.</p></article>
<footer>Copyright</footer></body></html>`;

describe('a shared web page', () => {
  it('reads the article text, not the scripts or the menus', () => {
    const a = articleFromHtml(ARTICLE, 'https://www.example.ca/news/1');
    expect(a.source).toBe('example.ca');
    const text = a.blocks.map((b) => b.text).join('\n');
    expect(text).toContain('The council voted on Tuesday');
    expect(text).toContain('Final sentence.');
    expect(text).not.toContain('window.bad');
    expect(globalThis.bad).toBeUndefined();
  });
  it('falls back to the page text when there is no article', () => {
    const a = articleFromHtml('<html><body><p>Just one short line.</p></body></html>', 'https://x.ca/');
    expect(a.blocks.map((b) => b.text)).toEqual(['Just one short line.']);
    expect(a.title).toBe('x.ca');
  });
  it('says so when there is no text at all', () => {
    expect(() => articleFromHtml('<html><body><img src=a></body></html>', 'https://x.ca/')).toThrow(ArticleError);
  });
  it('fetches only web addresses, and reports failures by code', async () => {
    const http = { get: vi.fn() };
    await expect(fetchArticle('file:///etc/passwd', http)).rejects.toMatchObject({ code: 'bad-url' });
    expect(http.get).not.toHaveBeenCalled();
    http.get.mockRejectedValueOnce(new Error('no network'));
    await expect(fetchArticle('https://x.ca/', http)).rejects.toMatchObject({ code: 'offline' });
    http.get.mockResolvedValueOnce({ status: 404, headers: {}, data: '' });
    await expect(fetchArticle('https://x.ca/', http)).rejects.toMatchObject({ code: 'http' });
    http.get.mockResolvedValueOnce({ status: 200, headers: { 'Content-Type': 'application/pdf' }, data: '' });
    await expect(fetchArticle('https://x.ca/', http)).rejects.toMatchObject({ code: 'not-html' });
    http.get.mockResolvedValueOnce({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, data: ARTICLE, url: 'https://x.ca/final' });
    const a = await fetchArticle('https://x.ca/', http);
    expect(a.blocks.length).toBeGreaterThan(1);
    expect(http.get.mock.calls.at(-1)[0]).toMatchObject({ url: 'https://x.ca/', responseType: 'text' });
  });
});

/** A stand-in for the Capacitor text-to-speech plugin that speaks instantly on request. */
function fakeTts(voices) {
  const listeners = {};
  const calls = [];
  let pending = null;
  return {
    calls,
    addListener: (name, fn) => (listeners[name] = fn),
    getSupportedVoices: async () => ({ voices }),
    speak: (o) => {
      calls.push(o);
      return new Promise((resolve, reject) => (pending = { resolve, reject }));
    },
    stop: vi.fn(async () => {}),
    word: (start) => listeners.onRangeStart?.({ start, end: start + 1, spokenWord: '' }),
    finish: () => pending?.resolve(),
  };
}
const VOICES = [
  { voiceURI: 'en-us-x-net', name: 'US net', lang: 'en-US', localService: false, default: false },
  { voiceURI: 'en-gb-x-local', name: 'UK local', lang: 'en-GB', localService: true, default: false },
  { voiceURI: 'en-ca-x-local', name: 'CA local', lang: 'en-CA', localService: true, default: true },
];
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('the Basic voice on Android', () => {
  it('offers offline voices only', async () => {
    const e = new NativeTtsEngine(fakeTts(VOICES));
    expect((await e.voices()).map((v) => v.uri)).toEqual(['en-gb-x-local', 'en-ca-x-local']);
  });
  it('speaks with the chosen voice by its place in the full list, and reports words', async () => {
    const tts = fakeTts(VOICES);
    const e = new NativeTtsEngine(tts);
    const words = [];
    const done = e.speak('Hello there world', { voiceURI: 'en-ca-x-local', rate: 1.2, onBoundary: (b) => words.push(b.charIndex) });
    await tick();
    expect(tts.calls[0]).toMatchObject({ text: 'Hello there world', voice: 2, lang: 'en-CA', rate: 1.2 });
    tts.word(0);
    tts.word(6);
    tts.finish();
    await done;
    expect(words).toEqual([0, 6]);
  });
  it('pause stops the voice, and resume starts again from the word it reached', async () => {
    const tts = fakeTts(VOICES);
    const e = new NativeTtsEngine(tts);
    const words = [];
    let ended = false;
    const done = e.speak('Hello there world', { voiceURI: 'en-gb-x-local', rate: 1, onBoundary: (b) => words.push(b.charIndex) }).then(() => (ended = true));
    await tick();
    tts.word(6);
    e.pause();
    expect(tts.stop).toHaveBeenCalled();
    tts.finish(); // the stopped utterance must not count as the end of the sentence
    await tick();
    expect(ended).toBe(false);
    e.resume();
    await tick();
    expect(tts.calls.at(-1).text).toBe('there world');
    tts.word(6); // "world", relative to the resumed text
    tts.finish();
    await done;
    expect(words).toEqual([6, 12]);
  });
  it('cancel rejects with the shared CANCELED code', async () => {
    const e = new NativeTtsEngine(fakeTts(VOICES));
    const p = e.speak('Hi', { voiceURI: '', rate: 1 });
    e.cancel();
    await expect(p).rejects.toThrow(CANCELED);
  });
});

describe('recent items', () => {
  const at = (days) => Date.UTC(2026, 11, 5) - days * DAY;
  it('keeps 30 items at most, newest first, and drops what was not opened for 30 days', () => {
    const items = Array.from({ length: 35 }, (_, i) => ({ id: `i${i}`, openedAt: at(i * 0.5) }));
    items.push({ id: 'old', openedAt: at(31) });
    const { keep, drop } = prune(items, at(0));
    expect(keep).toHaveLength(HISTORY.MAX_ITEMS);
    expect(keep[0].id).toBe('i0');
    expect(drop).toContain('old');
    expect(drop).toContain('i34');
  });
  it('treats the same page with tracking tags as one item', () => {
    expect(normaliseUrl('https://x.ca/a?utm_source=t&id=3#top')).toBe('https://x.ca/a?id=3');
    expect(itemKey({ kind: 'url', url: 'https://x.ca/a?utm_medium=s' })).toBe(itemKey({ kind: 'url', url: 'https://x.ca/a' }));
    expect(itemKey({ kind: 'text', blocks: [{ text: 'a' }] })).not.toBe(itemKey({ kind: 'text', blocks: [{ text: 'b' }] }));
  });
  it('saves, reopens where Robert left off, forgets old items, and clears', async () => {
    const h = createHistory();
    await h.clear();
    const blocks = [{ id: 0, type: 'paragraph', text: 'One. Two.' }];
    const id = await h.save({ kind: 'text', title: 'One', blocks, sentences: 2 }, at(40));
    await h.setPosition(id, 1);
    expect((await h.get(id)).position).toBe(1);
    const id2 = await h.save({ kind: 'url', url: 'https://x.ca/', title: 'X', blocks }, at(1));
    expect((await h.list(at(0))).map((i) => i.id)).toEqual([id2]); // the 40-day-old item is gone
    expect((await h.list(at(0)))[0].blocks).toBeUndefined(); // the list carries no text
    await h.save({ kind: 'text', title: 'One', blocks }, at(0));
    expect((await h.get(id)).position).toBe(0); // forgotten, so it starts again
    await h.clear();
    expect(await h.list(at(0))).toEqual([]);
  });
});

describe('settings on the phone', () => {
  it('start bright, are validated, and use the app prefix', () => {
    const store = new Map();
    const s = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    expect(loadPrefs(s).background).toBe('white');
    savePrefs({ ...loadPrefs(s), size: 999, background: 'nope' }, s);
    const p = loadPrefs(s);
    expect(p.size).toBe(32);
    expect(p.background).toBe('paper');
    expect(updatePrefs({ speed: 1.5 }, s).speed).toBe(1.5);
    expect([...store.keys()]).toEqual([PREFS_KEY]);
    expect(PREFS_KEY.startsWith('lector-')).toBe(true);
    store.set(PREFS_KEY, '{broken');
    expect(loadPrefs(s).background).toBe('white');
  });
});
