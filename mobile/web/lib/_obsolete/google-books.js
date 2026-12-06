// SPDX-License-Identifier: GPL-3.0-or-later
// Google Play Books, read-only, after the user taps "Connect Google Play Books" (v0.4).
// Calls the Books API v1 (the user's own library) with a token from the native GoogleAuth plugin.
// Books bought from Google are locked by the publisher: they are listed, never downloaded or decrypted.
// Free and uploaded DRM-free books download as EPUB or PDF and are read like any other document.
import { base64ToBytes } from './article.js';

const API = 'https://www.googleapis.com/books/v1';
const PAGE = 40;
const MAX_PAGES = 25; // 1,000 books per shelf is plenty
export const STORE_KEY = 'lector-google-books';

export class GoogleBooksError extends Error {
  /** @param {'not-connected'|'not-configured'|'cancelled'|'offline'|'failed'|'http'|'locked'|'no-file'} code */
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'GoogleBooksError';
    this.code = code;
  }
}

/** A plain localStorage-backed store of the connected flag. */
export function localStore(storage = globalThis.localStorage) {
  return {
    get: () => {
      try {
        return JSON.parse(storage.getItem(STORE_KEY) || '{}');
      } catch {
        return {};
      }
    },
    set: (value) => storage.setItem(STORE_KEY, JSON.stringify(value)),
    clear: () => storage.removeItem(STORE_KEY),
  };
}

/**
 * @param {{ auth: {authorize(o:{interactive:boolean}):Promise<{accessToken:string,expiresAt:number}>, signOut():Promise<void>},
 *           http: {get(o:object):Promise<{status:number,data:any,url?:string}>},
 *           store?: {get():object, set(v:object):void, clear():void},
 *           now?: () => number }} deps
 */
export function createGoogleBooks({ auth, http, store = localStore(), now = () => Date.now() }) {
  let token = null; // { accessToken, expiresAt }, memory only

  async function authorize(interactive) {
    try {
      const t = await auth.authorize({ interactive });
      token = { accessToken: t.accessToken, expiresAt: t.expiresAt };
      return token;
    } catch (e) {
      token = null;
      const code = e?.code;
      if (code === 'not-configured' || code === 'cancelled' || code === 'offline') throw new GoogleBooksError(code);
      throw new GoogleBooksError('failed', e?.message || '');
    }
  }

  async function bearer() {
    if (!store.get().connected) throw new GoogleBooksError('not-connected');
    if (token && token.expiresAt - now() > 60_000) return token.accessToken;
    return (await authorize(false)).accessToken;
  }

  /** GET with the token; on a 401 the token is refreshed silently, once, and the call repeats. */
  async function get(url, extra = {}) {
    // The token only ever goes to Google. Read-only: this module makes GET requests and nothing else,
    // so it can never change, move or remove anything in the user's Google library.
    if (!isGoogleUrl(url)) throw new GoogleBooksError('no-file', 'not a Google address');
    let retried = false;
    for (;;) {
      const accessToken = await bearer();
      let res;
      try {
        res = await http.get({ url, headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }, connectTimeout: 15000, readTimeout: 30000, ...extra });
      } catch (e) {
        throw new GoogleBooksError('offline', e?.message || '');
      }
      if (res?.status === 401 && !retried) {
        retried = true;
        token = null;
        continue;
      }
      if (!res || res.status < 200 || res.status >= 300) throw new GoogleBooksError('http', String(res?.status ?? ''));
      return res;
    }
  }

  async function json(url) {
    const res = await get(url);
    const data = typeof res.data === 'string' ? safeParse(res.data) : res.data;
    if (!data || typeof data !== 'object') throw new GoogleBooksError('failed', 'unreadable reply');
    return data;
  }

  return {
    async isConnected() {
      return Boolean(store.get().connected);
    },

    async connect() {
      await authorize(true);
      store.set({ connected: true });
    },

    async disconnect() {
      token = null;
      store.clear();
      try {
        await auth.signOut();
      } catch {
        // Forgetting the flag is what matters; there is nothing else to clear.
      }
    },

    /** Shelves that have at least one book. */
    async shelves() {
      const data = await json(`${API}/mylibrary/bookshelves`);
      return (data.items || [])
        .map((s) => ({ id: String(s.id), title: s.title || `Shelf ${s.id}`, count: Number(s.volumeCount) || 0 }))
        .filter((s) => s.count > 0);
    },

    async volumes(shelfId) {
      const out = [];
      let startIndex = 0;
      for (let page = 0; page < MAX_PAGES; page++) {
        const url = `${API}/mylibrary/bookshelves/${encodeURIComponent(shelfId)}/volumes?maxResults=${PAGE}&startIndex=${startIndex}`;
        const data = await json(url);
        const items = data.items || [];
        for (const v of items) out.push(mapVolume(v));
        startIndex += items.length;
        if (!items.length || startIndex >= (Number(data.totalItems) || 0)) break;
      }
      return out;
    },

    async download(volume) {
      if (!volume?.format || volume.locked) throw new GoogleBooksError('locked');
      const link = volume.downloadLink;
      if (!link) throw new GoogleBooksError('no-file');
      const res = await get(link, { responseType: 'arraybuffer', readTimeout: 120000 });
      const d = res.data;
      const bytes = typeof d === 'string' ? base64ToBytes(d) : d instanceof ArrayBuffer ? new Uint8Array(d) : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : null;
      if (!bytes?.length) throw new GoogleBooksError('no-file');
      const ext = volume.format === 'epub' ? 'epub' : 'pdf';
      return { bytes, name: `${fileSafe(volume.title)}.${ext}`, mime: ext === 'epub' ? 'application/epub+zip' : 'application/pdf' };
    },
  };
}

/**
 * One API volume to a list row. `downloadLink` is carried along for download() (not part of the UI contract).
 * Readable means a download link exists and the book is not protected by Adobe DRM (acsTokenLink only).
 */
export function mapVolume(v) {
  const info = v.volumeInfo || {};
  const access = v.accessInfo || {};
  const epubLink = access.epub?.downloadLink || '';
  const pdfLink = access.pdf?.downloadLink || '';
  let format = null;
  let downloadLink = '';
  if (epubLink) {
    format = 'epub';
    downloadLink = epubLink;
  } else if (pdfLink) {
    format = 'pdf';
    downloadLink = pdfLink;
  }
  // Any Adobe rights token means the publisher protects this book. Lector then never fetches the
  // file or the token: fetching either can count against the publisher's device or download limits.
  const hasRights = Boolean(access.epub?.acsTokenLink || access.pdf?.acsTokenLink);
  if (hasRights) downloadLink = '';
  if (hasRights) format = access.epub?.acsTokenLink ? 'epub' : 'pdf';
  const id = String(v.id);
  const cover = (info.imageLinks?.thumbnail || info.imageLinks?.smallThumbnail || '').replace(/^http:/, 'https:');
  return {
    id,
    title: info.subtitle ? `${info.title || 'Untitled'}: ${info.subtitle}` : info.title || 'Untitled',
    authors: Array.isArray(info.authors) ? info.authors : [],
    cover,
    format,
    locked: !downloadLink,
    playUrl: info.canonicalVolumeLink || `https://play.google.com/store/books/details?id=${encodeURIComponent(id)}`,
    downloadLink,
  };
}

export function isGoogleUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /(^|\.)(google\.com|googleapis\.com|googleusercontent\.com)$/.test(u.hostname);
  } catch {
    return false;
  }
}

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function fileSafe(s) {
  return String(s || 'book').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'book';
}
