// @vitest-environment jsdom
// Android shell (mobile/web/lib): the extension's reading core as an Android app, opened from the
// share menu, with recent items kept about a month.
import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';
import { interpretShared, firstWords, isPlayBooksShare } from '../mobile/web/lib/shared-input.js';
import { articleFromHtml, fetchArticle, pdfNameOf, ArticleError } from '../mobile/web/lib/article.js';
import { runPdfWorker } from '../mobile/web/lib/documents.js';
import { NativeTtsEngine } from '../mobile/web/lib/native-tts-engine.js';
import { prune, itemKey, normaliseUrl, createHistory, HISTORY, progressOf, filterItems, sortItems, searchItems, shelfKindOf, BOOK_MIN_SENTENCES } from '../mobile/web/lib/history.js';
import { loadPrefs, savePrefs, updatePrefs, PREFS_KEY, effectivePrefs, wordSpacingFor } from '../mobile/web/lib/prefs.js';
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
    // A type Lector cannot read is still "not a web page". (A PDF is no longer one: see below.)
    http.get.mockResolvedValueOnce({ status: 200, headers: { 'Content-Type': 'application/zip' }, data: '' });
    await expect(fetchArticle('https://x.ca/', http)).rejects.toMatchObject({ code: 'not-html' });
    http.get.mockResolvedValueOnce({ status: 200, headers: { 'Content-Type': 'application/octet-stream' }, data: '' });
    await expect(fetchArticle('https://x.ca/file.bin', http)).rejects.toMatchObject({ code: 'not-html' });
    http.get.mockResolvedValueOnce({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, data: ARTICLE, url: 'https://x.ca/final' });
    const a = await fetchArticle('https://x.ca/', http);
    expect(a.blocks.length).toBeGreaterThan(1);
    expect(http.get.mock.calls.at(-1)[0]).toMatchObject({ url: 'https://x.ca/', responseType: 'text' });
  });
});

describe('a link to a PDF', () => {
  const b64 = (u8) => Buffer.from(u8).toString('base64');
  const PDF = new TextEncoder().encode('%PDF-1.4 fake');
  it('is fetched again as bytes (base64 from the native layer) and handed to the document reader', async () => {
    const http = { get: vi.fn() };
    http.get.mockResolvedValueOnce({ status: 200, headers: { 'Content-Type': 'application/pdf' }, data: '' });
    http.get.mockResolvedValueOnce({ status: 200, headers: { 'Content-Type': 'application/pdf' }, data: b64(PDF) });
    const a = await fetchArticle('https://www.toronto.ca/legdocs/mmis/2026/pg/bgrd/report%20one.pdf?x=1', http);
    expect(a.kind).toBe('pdf-bytes');
    expect(a.name).toBe('report one.pdf');
    expect([...a.bytes]).toEqual([...PDF]);
    expect(http.get.mock.calls[1][0]).toMatchObject({ responseType: 'arraybuffer' });
  });
  it('also when the type is octet-stream and the address ends in .pdf', async () => {
    const http = { get: vi.fn() };
    http.get.mockResolvedValueOnce({ status: 200, headers: { 'content-type': 'application/octet-stream' }, data: '' });
    http.get.mockResolvedValueOnce({ status: 200, headers: {}, data: b64(PDF) });
    expect((await fetchArticle('https://x.ca/a/b.pdf', http)).kind).toBe('pdf-bytes');
  });
  it('reports a failed second fetch, an empty body and bad base64 by code', async () => {
    const pdf = { status: 200, headers: { 'content-type': 'application/pdf' }, data: '' };
    const http = { get: vi.fn() };
    http.get.mockResolvedValueOnce(pdf).mockRejectedValueOnce(new Error('gone'));
    await expect(fetchArticle('https://x.ca/a.pdf', http)).rejects.toMatchObject({ code: 'offline' });
    http.get.mockResolvedValueOnce(pdf).mockResolvedValueOnce({ status: 503, headers: {}, data: '' });
    await expect(fetchArticle('https://x.ca/a.pdf', http)).rejects.toMatchObject({ code: 'http' });
    http.get.mockResolvedValueOnce(pdf).mockResolvedValueOnce({ status: 200, headers: {}, data: '' });
    await expect(fetchArticle('https://x.ca/a.pdf', http)).rejects.toMatchObject({ code: 'no-text' });
    http.get.mockResolvedValueOnce(pdf).mockResolvedValueOnce({ status: 200, headers: {}, data: '***' });
    await expect(fetchArticle('https://x.ca/a.pdf', http)).rejects.toMatchObject({ code: 'no-text' });
  });
  it('names the file from the address, or the site', () => {
    expect(pdfNameOf('https://x.ca/')).toBe('x.ca.pdf');
    expect(pdfNameOf('https://x.ca/docs/Plan')).toBe('Plan.pdf');
  });
});

describe('the PDF worker bridge', () => {
  const fakeWorker = (reply) => () => {
    const w = { terminate: vi.fn(), postMessage(msg) { queueMicrotask(() => reply(w, msg)); } };
    return w;
  };
  it('relays page progress and resolves with the result; the caller keeps its bytes', async () => {
    const seen = [];
    const bytes = new Uint8Array([1, 2, 3]);
    const w = fakeWorker((w, m) => {
      w.onmessage({ data: { id: m.id, progress: { page: 1, total: 2 } } });
      w.onmessage({ data: { id: m.id + 99, done: true, result: 'other' } }); // someone else's reply is ignored
      w.onmessage({ data: { id: m.id, done: true, result: { blocks: [] } } });
    });
    const out = await runPdfWorker(bytes, (p, n) => seen.push([p, n]), w);
    expect(out).toEqual({ blocks: [] });
    expect(seen).toEqual([[1, 2]]);
    expect(bytes.length).toBe(3);
  });
  it('turns a worker failure into a document error, and a password PDF into its own code', async () => {
    await expect(runPdfWorker(new Uint8Array(1), null, fakeWorker((w, m) => w.onmessage({ data: { id: m.id, error: 'unreadable' } })))).rejects.toMatchObject({ code: 'unreadable' });
    await expect(runPdfWorker(new Uint8Array(1), null, fakeWorker((w, m) => w.onmessage({ data: { id: m.id, error: 'password' } })))).rejects.toMatchObject({ code: 'password' });
    await expect(runPdfWorker(new Uint8Array(1), null, () => { throw new Error('no workers'); })).rejects.toMatchObject({ code: 'unreadable' });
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
  it('has no cap on how many items it keeps, and drops only unprotected items opened over 30 days ago', () => {
    const items = Array.from({ length: 80 }, (_, i) => ({ id: `i${i}`, openedAt: at(i * 0.1) }));
    items.push({ id: 'old', openedAt: at(31) }, { id: 'oldProtected', openedAt: at(90) });
    const { keep, drop } = prune(items, at(0), 30, new Set(['oldProtected']));
    expect(keep).toHaveLength(81);
    expect(drop).toEqual(['old']);
    expect(HISTORY.MAX_ITEMS).toBeUndefined();
  });
  it('treats the same page with tracking tags as one item', () => {
    expect(normaliseUrl('https://x.ca/a?utm_source=t&id=3#top')).toBe('https://x.ca/a?id=3');
    expect(itemKey({ kind: 'url', url: 'https://x.ca/a?utm_medium=s' })).toBe(itemKey({ kind: 'url', url: 'https://x.ca/a' }));
    expect(itemKey({ kind: 'text', blocks: [{ text: 'a' }] })).not.toBe(itemKey({ kind: 'text', blocks: [{ text: 'b' }] }));
  });
  it('saves, reopens where the reader left off, forgets old items, and clears', async () => {
    const h = createHistory();
    await h.clear();
    const blocks = [{ id: 0, type: 'paragraph', text: 'One. Two.' }];
    const id = await h.save({ kind: 'text', title: 'One', blocks, sentences: 2 }, at(40));
    await h.setPosition(id, 1);
    expect((await h.get(id)).position).toBe(1);
    const id2 = await h.save({ kind: 'url', url: 'https://x.ca/', title: 'X', blocks }, at(1));
    expect((await h.list()).map((i) => i.id)).toEqual([id2, id]); // reading the list never deletes: the 40-day-old item stays
    expect((await h.list())[0].blocks).toBeUndefined(); // the list carries no text
    await h.remove(id);
    await h.save({ kind: 'text', title: 'One', blocks }, at(0));
    expect((await h.get(id)).position).toBe(0); // removed, so it starts again
    await h.clear();
    expect(await h.list()).toEqual([]);
  });
});

describe('recent documents', () => {
  it('a document is kept with its text and notes, keyed by content, so it reopens without the file', async () => {
    const h = createHistory();
    const blocks = [{ id: 0, type: 'heading', text: 'Findings', level: 1 }, { id: 1, type: 'paragraph', text: 'The report says so.' }];
    const notes = { setAside: { references: 4 }, scanPages: [3] };
    const id = await h.save({ kind: 'document', title: 'Staff report', source: 'PDF \u00b7 12 pages', blocks, notes, sentences: 2 });
    expect(id).toBe(itemKey({ kind: 'text', blocks }));
    expect(await h.save({ kind: 'document', title: 'Staff report', source: 'PDF \u00b7 12 pages', blocks, notes, sentences: 2 })).toBe(id);
    const got = await h.get(id);
    expect(got).toMatchObject({ kind: 'document', source: 'PDF \u00b7 12 pages', notes, blocks });
    const listed = (await h.list()).find((x) => x.id === id);
    expect(listed.blocks).toBeUndefined();
    expect(listed.kind).toBe('document');
    await h.remove(id);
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

describe('library helpers', () => {
  const items = [
    { id: 'a', kind: 'document', title: 'Zoning report', source: 'PDF', openedAt: 3, sentences: 11, position: 5 },
    { id: 'b', kind: 'url', title: 'apple news', source: 'cbc.ca', openedAt: 5, sentences: 1, position: 0 },
    { id: 'c', kind: 'text', title: 'Notes', source: '', openedAt: 1, sentences: 0 },
  ];
  it('works out progress, filters, sorts and searches', () => {
    expect(progressOf(items[0])).toBe(0.5);
    expect(progressOf(items[1])).toBe(0);
    expect(filterItems(items, 'papers').map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(filterItems(items, 'books')).toEqual([]);
    expect(filterItems(items, 'all')).toHaveLength(3);
    expect(sortItems(items, 'recent').map((i) => i.id)).toEqual(['b', 'a', 'c']);
    expect(sortItems(items, 'title').map((i) => i.id)).toEqual(['b', 'c', 'a']);
    expect(searchItems(items, 'cbc APPLE').map((i) => i.id)).toEqual(['b']);
  });
  it('shelves books and long documents as books, and everything else as papers', () => {
    expect(shelfKindOf({ kind: 'document', book: { key: 'k', format: 'epub' }, sentences: 10 })).toBe('books');
    expect(shelfKindOf({ kind: 'document', sentences: BOOK_MIN_SENTENCES })).toBe('books');
    expect(shelfKindOf({ kind: 'document', sentences: BOOK_MIN_SENTENCES - 1 })).toBe('papers');
    expect(shelfKindOf({ kind: 'url', sentences: 9000 })).toBe('papers');
    expect(shelfKindOf({ kind: 'text' })).toBe('papers');
    expect(shelfKindOf({ kind: 'document', sentences: 'junk' })).toBe('papers');
    const mixed = [{ id: 'e', kind: 'document', book: { key: 'k' } }, { id: 'p', kind: 'document', sentences: 4000 }, { id: 'w', kind: 'url', sentences: 30 }];
    expect(filterItems(mixed, 'books').map((i) => i.id)).toEqual(['e', 'p']);
    expect(filterItems(mixed, 'papers').map((i) => i.id)).toEqual(['w']);
  });
  it('keeps everything when the age limit is off, and puts a removed item back', async () => {
    expect(prune([{ id: 'old', openedAt: 0 }], Date.now(), Infinity).keep).toHaveLength(1);
    const h = createHistory();
    await h.clear();
    const blocks = [{ id: 0, type: 'paragraph', text: 'Back again.' }];
    const id = await h.save({ kind: 'document', title: 'B', blocks, cover: 'https://x.ca/c.jpg', origin: 'play-books', sentences: 1 });
    const item = await h.get(id);
    await h.remove(id);
    expect(await h.get(id)).toBeNull();
    await h.restore(item);
    expect((await h.list())[0]).toMatchObject({ id, cover: 'https://x.ca/c.jpg', origin: 'play-books', progress: 0 });
    await h.clear();
  });
});

describe('phone-only settings', () => {
  it('letter spacing starts at 0.02 em, is clamped, and word spacing follows it', () => {
    const store = new Map();
    const s = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    expect(loadPrefs(s).letterSpacing).toBe(0.02);
    expect(updatePrefs({ letterSpacing: 0.5, followDark: true }, s)).toMatchObject({ letterSpacing: 0.12, followDark: true, academicPdf: true });
    expect(updatePrefs({ letterSpacing: -1 }, s).letterSpacing).toBe(0);
    expect(wordSpacingFor(0.02)).toBeGreaterThan(0.05);
  });
  it('uses Night only when following a dark phone', () => {
    const p = { background: 'white', followDark: true };
    expect(effectivePrefs(p, true).background).toBe('night');
    expect(effectivePrefs(p, false).background).toBe('white');
    expect(effectivePrefs({ ...p, followDark: false }, true).background).toBe('white');
  });
});

describe('Play Books shares', () => {
  it('spots a store link in the text or subject', () => {
    expect(isPlayBooksShare({ text: '"It was the best of times" https://play.google.com/store/books/details?id=abc' })).toBe(true);
    expect(isPlayBooksShare({ text: 'x', subject: 'https://books.google.com/books?id=1' })).toBe(true);
    expect(isPlayBooksShare({ text: 'Excerpt from Dune. This material may be protected by copyright.' })).toBe(true);
  });
  it('leaves ordinary links and text alone', () => {
    expect(isPlayBooksShare({ text: 'https://www.cbc.ca/news/story' })).toBe(false);
    expect(isPlayBooksShare({ text: 'A paragraph about books and Google.' })).toBe(false);
    expect(isPlayBooksShare({})).toBe(false);
  });
});
