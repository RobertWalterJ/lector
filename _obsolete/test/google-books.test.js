// Google Play Books connection (v0.4). Fake auth and http only; the real API is never called.
import { describe, it, expect } from 'vitest';
import { createGoogleBooks, mapVolume, GoogleBooksError } from '../mobile/web/lib/google-books.js';

const memoryStore = (initial = {}) => {
  let v = initial;
  return { get: () => v, set: (x) => (v = x), clear: () => (v = {}) };
};

function fakeAuth({ fail = null } = {}) {
  const calls = [];
  let n = 0;
  return {
    calls,
    async authorize(o) {
      calls.push(o);
      if (fail) throw Object.assign(new Error('x'), { code: fail });
      n += 1;
      return { accessToken: `tok${n}`, expiresAt: Date.now() + 3_000_000 };
    },
    async signOut() {
      calls.push('signOut');
    },
  };
}

/** routes: array of (url, headers) => {status, data} | throws */
function fakeHttp(handler) {
  const seen = [];
  return {
    seen,
    async get(o) {
      seen.push(o);
      return handler(o, seen.length);
    },
  };
}

const connected = () => memoryStore({ connected: true });

describe('mapping a volume', () => {
  it('an EPUB with a download link is readable', () => {
    const v = mapVolume({ id: 'a1', volumeInfo: { title: 'Free Book', authors: ['A. Writer'], imageLinks: { thumbnail: 'http://books.google.com/c.jpg' }, canonicalVolumeLink: 'https://books.google.com/books?id=a1' }, accessInfo: { epub: { isAvailable: true, downloadLink: 'https://books.google.com/dl/epub' } } });
    expect(v).toMatchObject({ id: 'a1', title: 'Free Book', authors: ['A. Writer'], cover: 'https://books.google.com/c.jpg', format: 'epub', locked: false, playUrl: 'https://books.google.com/books?id=a1' });
  });
  it('a PDF-only book is a readable PDF; the EPUB wins when both exist', () => {
    expect(mapVolume({ id: 'p', volumeInfo: {}, accessInfo: { pdf: { downloadLink: 'https://books.google.com/dl/pdf' } } })).toMatchObject({ format: 'pdf', locked: false });
    expect(mapVolume({ id: 'b', volumeInfo: {}, accessInfo: { pdf: { downloadLink: 'p' }, epub: { downloadLink: 'e' } } }).format).toBe('epub');
  });
  it('a book with only an Adobe DRM token link is locked', () => {
    const v = mapVolume({ id: 'd', volumeInfo: { title: 'Bought' }, accessInfo: { epub: { isAvailable: true, acsTokenLink: 'https://x/acs' } } });
    expect(v.locked).toBe(true);
    expect(v.format).toBe('epub');
  });
  it('a book with no files is locked with no format, and gets a Play Store link', () => {
    const v = mapVolume({ id: 'z z', volumeInfo: { title: 'Sample only' }, accessInfo: {} });
    expect(v).toMatchObject({ format: null, locked: true, playUrl: 'https://play.google.com/store/books/details?id=z%20z' });
  });
  it('copes with missing fields', () => {
    expect(mapVolume({ id: 'q' })).toMatchObject({ title: 'Untitled', authors: [], cover: '' });
  });
});

describe('connecting', () => {
  it('connect asks interactively and remembers it; disconnect forgets', async () => {
    const auth = fakeAuth();
    const store = memoryStore();
    const gb = createGoogleBooks({ auth, http: fakeHttp(() => ({ status: 200, data: {} })), store });
    expect(await gb.isConnected()).toBe(false);
    await gb.connect();
    expect(auth.calls[0]).toEqual({ interactive: true });
    expect(await gb.isConnected()).toBe(true);
    await gb.disconnect();
    expect(await gb.isConnected()).toBe(false);
    expect(auth.calls).toContain('signOut');
  });
  it('passes on the plugin error codes and does not mark connected', async () => {
    for (const code of ['not-configured', 'cancelled', 'offline']) {
      const store = memoryStore();
      const gb = createGoogleBooks({ auth: fakeAuth({ fail: code }), http: fakeHttp(() => ({})), store });
      await expect(gb.connect()).rejects.toMatchObject({ code });
      expect(store.get().connected).toBeUndefined();
    }
    const gb = createGoogleBooks({ auth: fakeAuth({ fail: 'weird' }), http: fakeHttp(() => ({})), store: memoryStore() });
    await expect(gb.connect()).rejects.toMatchObject({ code: 'failed' });
  });
  it('refuses to call the API when not connected', async () => {
    const http = fakeHttp(() => ({ status: 200, data: {} }));
    const gb = createGoogleBooks({ auth: fakeAuth(), http, store: memoryStore() });
    await expect(gb.shelves()).rejects.toMatchObject({ code: 'not-connected' });
    expect(http.seen).toHaveLength(0);
  });
});

describe('shelves and volumes', () => {
  it('lists shelves and skips empty ones', async () => {
    const http = fakeHttp(() => ({ status: 200, data: { items: [{ id: 0, title: 'Favorites', volumeCount: 2 }, { id: 3, title: 'Empty', volumeCount: 0 }, { id: 7, title: 'My Google eBooks', volumeCount: 5 }] } }));
    const gb = createGoogleBooks({ auth: fakeAuth(), http, store: connected() });
    expect(await gb.shelves()).toEqual([{ id: '0', title: 'Favorites', count: 2 }, { id: '7', title: 'My Google eBooks', count: 5 }]);
    expect(http.seen[0].url).toBe('https://www.googleapis.com/books/v1/mylibrary/bookshelves');
    expect(http.seen[0].headers.Authorization).toBe('Bearer tok1');
  });
  it('pages through a shelf 40 at a time', async () => {
    const mk = (from, n) => Array.from({ length: n }, (_, i) => ({ id: `v${from + i}`, volumeInfo: { title: `T${from + i}` }, accessInfo: { epub: { downloadLink: 'l' } } }));
    const http = fakeHttp((o) => {
      const start = Number(new URL(o.url).searchParams.get('startIndex'));
      return { status: 200, data: { totalItems: 95, items: mk(start, Math.min(40, 95 - start)) } };
    });
    const gb = createGoogleBooks({ auth: fakeAuth(), http, store: connected() });
    const list = await gb.volumes('7');
    expect(list).toHaveLength(95);
    expect(http.seen).toHaveLength(3);
    expect(http.seen[0].url).toContain('/mylibrary/bookshelves/7/volumes?maxResults=40&startIndex=0');
    expect(http.seen[2].url).toContain('startIndex=80');
  });
  it('stops on an empty page even if the total is wrong', async () => {
    const http = fakeHttp(() => ({ status: 200, data: { totalItems: 500, items: [] } }));
    const gb = createGoogleBooks({ auth: fakeAuth(), http, store: connected() });
    expect(await gb.volumes('0')).toEqual([]);
    expect(http.seen).toHaveLength(1);
  });
  it('an empty shelf with no items key is fine', async () => {
    const gb = createGoogleBooks({ auth: fakeAuth(), http: fakeHttp(() => ({ status: 200, data: { totalItems: 0 } })), store: connected() });
    expect(await gb.volumes('0')).toEqual([]);
  });
});

describe('tokens and errors', () => {
  it('on a 401 it refreshes silently once and repeats the call', async () => {
    const auth = fakeAuth();
    const http = fakeHttp((o) => (o.headers.Authorization === 'Bearer tok1' ? { status: 401, data: {} } : { status: 200, data: { items: [{ id: 1, title: 'S', volumeCount: 1 }] } }));
    const gb = createGoogleBooks({ auth, http, store: connected() });
    expect(await gb.shelves()).toHaveLength(1);
    expect(auth.calls).toEqual([{ interactive: false }, { interactive: false }]);
    expect(http.seen.map((s) => s.headers.Authorization)).toEqual(['Bearer tok1', 'Bearer tok2']);
  });
  it('a second 401 is an http error, not a loop', async () => {
    const http = fakeHttp(() => ({ status: 401, data: {} }));
    const gb = createGoogleBooks({ auth: fakeAuth(), http, store: connected() });
    await expect(gb.shelves()).rejects.toMatchObject({ code: 'http' });
    expect(http.seen).toHaveLength(2);
  });
  it('other statuses and network failures are reported', async () => {
    const gb1 = createGoogleBooks({ auth: fakeAuth(), http: fakeHttp(() => ({ status: 403, data: {} })), store: connected() });
    await expect(gb1.shelves()).rejects.toMatchObject({ code: 'http' });
    const gb2 = createGoogleBooks({ auth: fakeAuth(), http: fakeHttp(() => { throw new Error('net'); }), store: connected() });
    await expect(gb2.shelves()).rejects.toMatchObject({ code: 'offline' });
  });
  it('a failed silent refresh surfaces the plugin code', async () => {
    const gb = createGoogleBooks({ auth: fakeAuth({ fail: 'failed' }), http: fakeHttp(() => ({})), store: connected() });
    await expect(gb.shelves()).rejects.toBeInstanceOf(GoogleBooksError);
  });
  it('reuses a fresh token between calls', async () => {
    const auth = fakeAuth();
    const gb = createGoogleBooks({ auth, http: fakeHttp(() => ({ status: 200, data: { items: [] } })), store: connected() });
    await gb.shelves();
    await gb.shelves();
    expect(auth.calls).toHaveLength(1);
  });
});

describe('download', () => {
  const book = (over = {}) => ({ id: 'a', title: 'A: Book/One', format: 'epub', locked: false, downloadLink: 'https://books.google.com/dl/epub', ...over });
  it('decodes base64 bytes and names the file', async () => {
    const http = fakeHttp(() => ({ status: 200, data: btoa('PK\u0003\u0004hello') }));
    const gb = createGoogleBooks({ auth: fakeAuth(), http, store: connected() });
    const r = await gb.download(book());
    expect(r.mime).toBe('application/epub+zip');
    expect(r.name).toBe('A Book One.epub');
    expect(new TextDecoder().decode(r.bytes.slice(4))).toBe('hello');
    expect(http.seen[0].responseType).toBe('arraybuffer');
    expect(http.seen[0].headers.Authorization).toBe('Bearer tok1');
  });
  it('accepts an ArrayBuffer and names PDFs', async () => {
    const gb = createGoogleBooks({ auth: fakeAuth(), http: fakeHttp(() => ({ status: 200, data: new Uint8Array([1, 2, 3]).buffer })), store: connected() });
    const r = await gb.download(book({ format: 'pdf' }));
    expect([...r.bytes]).toEqual([1, 2, 3]);
    expect(r.mime).toBe('application/pdf');
  });
  it('never fetches a locked book', async () => {
    const http = fakeHttp(() => ({ status: 200, data: '' }));
    const gb = createGoogleBooks({ auth: fakeAuth(), http, store: connected() });
    await expect(gb.download(book({ locked: true }))).rejects.toMatchObject({ code: 'locked' });
    await expect(gb.download(book({ format: null }))).rejects.toMatchObject({ code: 'locked' });
    expect(http.seen).toHaveLength(0);
  });
  it('an empty body is an error', async () => {
    const gb = createGoogleBooks({ auth: fakeAuth(), http: fakeHttp(() => ({ status: 200, data: '' })), store: connected() });
    await expect(gb.download(book())).rejects.toMatchObject({ code: 'no-file' });
  });
});

describe('rights safety', () => {
  it('a book with an Adobe rights token is locked even if a download link is present', () => {
    const v = mapVolume({ id: 'd', volumeInfo: { title: 'Bought' }, accessInfo: { epub: { downloadLink: 'https://books.google.com/dl/epub', acsTokenLink: 'https://books.google.com/acs' } } });
    expect(v).toMatchObject({ locked: true, format: 'epub', downloadLink: '' });
  });
  it('never sends the token outside Google', async () => {
    const http = fakeHttp(() => ({ status: 200, data: 'x' }));
    const gb = createGoogleBooks({ auth: fakeAuth(), http, store: connected() });
    await expect(gb.download({ id: 'a', title: 'A', format: 'epub', locked: false, downloadLink: 'https://evil.example/book.epub' })).rejects.toBeInstanceOf(GoogleBooksError);
    await expect(gb.download({ id: 'a', title: 'A', format: 'epub', locked: false, downloadLink: 'http://books.google.com/x' })).rejects.toBeInstanceOf(GoogleBooksError);
    expect(http.seen).toHaveLength(0);
  });
  it('is read-only: the module only ever calls http.get', async () => {
    const used = new Set();
    const http = new Proxy({}, { get: (_, k) => { used.add(k); return async () => ({ status: 200, data: { items: [] } }); } });
    const gb = createGoogleBooks({ auth: fakeAuth(), http, store: connected() });
    await gb.shelves();
    await gb.volumes('7');
    expect([...used]).toEqual(['get']);
  });
});
