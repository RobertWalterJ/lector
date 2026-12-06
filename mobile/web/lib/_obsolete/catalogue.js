// SPDX-License-Identifier: GPL-3.0-or-later
// Free books: an OPDS 1.2 (Atom) client for Project Gutenberg and Standard Ebooks, both public
// domain. It talks to those two sites only, only when the user browses or downloads, over HTTPS,
// with no account and nothing sent but the address (a search is part of the address). Responses are
// parsed with DOMParser and read as text; nothing in a feed is ever run or inserted as markup.
//
//   const cat = createCatalogue({ http: CapacitorHttp });
//   const feed = await cat.popular('gutenberg');          // {title, entries, next, search}
//   const more = await cat.next(feed);                    // next page, or null
//   const found = await cat.search('standardebooks', 'austen');
//   const book = await cat.details(entry);                // fills in summary and links when the list lacked them
//   const { bytes, name } = await cat.download(book);     // an EPUB, ready for openDocument or openBook
import { base64ToBytes } from './article.js';

export const CATALOGUES = Object.freeze({
  gutenberg: Object.freeze({
    id: 'gutenberg',
    name: 'Project Gutenberg',
    host: 'www.gutenberg.org',
    root: 'https://www.gutenberg.org/ebooks.opds/',
    search: 'https://www.gutenberg.org/ebooks/search.opds/?query={searchTerms}',
    popular: 'https://www.gutenberg.org/ebooks/search.opds/?sort_order=downloads',
    latest: 'https://www.gutenberg.org/ebooks/search.opds/?sort_order=release_date',
  }),
  standardebooks: Object.freeze({
    id: 'standardebooks',
    name: 'Standard Ebooks',
    host: 'standardebooks.org',
    root: 'https://standardebooks.org/feeds/opds',
    search: 'https://standardebooks.org/feeds/opds/all?query={searchTerms}',
    popular: 'https://standardebooks.org/feeds/opds/all', // there is no popularity feed; the full list is the browse view
    latest: 'https://standardebooks.org/feeds/opds/new-releases',
  }),
});

export const LIMITS = Object.freeze({ MAX_FEED_BYTES: 4 * 1024 * 1024, MAX_BOOK_BYTES: 60 * 1024 * 1024, MAX_ENTRIES: 200 });

export class CatalogueError extends Error {
  /** @param {'offline'|'http'|'bad-feed'|'blocked'|'no-epub'|'too-big'|'unknown-catalogue'} code */
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'CatalogueError';
    this.code = code;
  }
}

const REL = {
  acquisition: 'http://opds-spec.org/acquisition',
  image: 'http://opds-spec.org/image',
  thumbnail: 'http://opds-spec.org/image/thumbnail',
};
const ALLOWED_HOSTS = /(^|\.)(gutenberg\.org|standardebooks\.org)$/i;

/** Only https, only the two public-domain sites. Anything else in a feed is dropped. */
export function isAllowedUrl(href) {
  try {
    const u = new URL(href);
    return u.protocol === 'https:' && ALLOWED_HOSTS.test(u.hostname);
  } catch {
    return false;
  }
}

const text = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const kids = (el, name) => [...el.children].filter((c) => c.localName === name);
const kid = (el, name) => kids(el, name)[0] ?? null;

function absolute(href, base) {
  if (!href) return '';
  try {
    const u = new URL(href, base);
    u.protocol = 'https:'; // protocol-relative or http links on these sites all work over https
    return isAllowedUrl(u.href) ? u.href : '';
  } catch {
    return '';
  }
}

/** "application/epub+zip" -> 'epub'. */
function formatOf(type = '', href = '') {
  if (/epub/i.test(type) || /\.epub\b/i.test(href)) return 'epub';
  if (/mobi|kindle|x-mobipocket/i.test(type) || /\.(mobi|azw3?)\b/i.test(href)) return 'kindle';
  if (/pdf/i.test(type)) return 'pdf';
  if (/html/i.test(type)) return 'html';
  return 'other';
}

/**
 * Picks the EPUB to download: with pictures over without, the plain one over "advanced" builds,
 * EPUB 3 over EPUB 2 when all else is equal. Standard Ebooks calls its plain one "Recommended".
 * @param {{href: string, type: string, title: string, format: string}[]} acquisitions
 */
export function chooseEpub(acquisitions) {
  const score = (a) => {
    const s = `${a.title} ${a.href}`.toLowerCase();
    let n = 0;
    if (/recommended/.test(s)) n += 4;
    if (/\.images\b|images/.test(s) && !/noimages|no images/.test(s)) n += 3;
    if (/noimages|no images/.test(s)) n -= 3;
    if (/advanced|kepub|\.kobo/.test(s)) n -= 5;
    if (/epub3/.test(s)) n += 1;
    return n;
  };
  const epubs = acquisitions.filter((a) => a.format === 'epub');
  return epubs.sort((a, b) => score(b) - score(a))[0] ?? null;
}

/**
 * @typedef {{id: string, title: string, authors: string[], summary: string, language: string, updated: string,
 *   cover: string, thumbnail: string, detail: string, subsection: string, acquisitions: object[], epub: object|null}} Entry
 */

/**
 * Reads one Atom/OPDS document.
 * @param {string} xml
 * @param {string} baseUrl the address it came from, for relative links
 * @returns {{title: string, kind: 'navigation'|'acquisition'|'entry', entries: Entry[], next: string, search: string, self: string}}
 */
export function parseFeed(xml, baseUrl) {
  let doc;
  try {
    doc = new DOMParser().parseFromString(xml, 'application/xml');
  } catch {
    throw new CatalogueError('bad-feed');
  }
  const root = doc.documentElement;
  if (!root || doc.getElementsByTagName('parsererror').length || !/^(feed|entry)$/.test(root.localName)) throw new CatalogueError('bad-feed');

  const linkOf = (el, test) => kids(el, 'link').find(test);
  const hrefOf = (l) => absolute(l?.getAttribute('href'), baseUrl);
  const relOf = (l) => l.getAttribute('rel') ?? '';

  const entryFrom = (e) => {
    const links = kids(e, 'link');
    const acquisitions = links
      .filter((l) => relOf(l).startsWith(REL.acquisition))
      .map((l) => ({ href: hrefOf(l), type: l.getAttribute('type') ?? '', title: l.getAttribute('title') ?? '', format: formatOf(l.getAttribute('type') ?? '', l.getAttribute('href') ?? '') }))
      .filter((a) => a.href);
    const content = kid(e, 'content');
    const summary = text(kid(e, 'summary')) || (content ? text(content) : '');
    const detail = linkOf(e, (l) => /type=entry/.test(l.getAttribute('type') ?? '') || (relOf(l) === 'alternate' && /opds/.test(l.getAttribute('type') ?? '')));
    const sub = linkOf(e, (l) => /^(subsection|http:\/\/opds-spec\.org\/(sort|crawlable|facet)|related|start)/.test(relOf(l)) || /opds-catalog/.test(l.getAttribute('type') ?? ''));
    const isNav = !acquisitions.length && sub && !detail;
    return {
      id: text(kid(e, 'id')),
      title: text(kid(e, 'title')),
      authors: kids(e, 'author').map((a) => text(kid(a, 'name'))).filter(Boolean),
      // A short line only: Gutenberg puts the author in <content>, which is not a summary.
      summary: summary.slice(0, 4000),
      language: text([...e.children].find((c) => c.localName === 'language')),
      updated: text(kid(e, 'updated')),
      cover: hrefOf(linkOf(e, (l) => relOf(l) === REL.image)),
      thumbnail: hrefOf(linkOf(e, (l) => relOf(l) === REL.thumbnail)),
      detail: hrefOf(detail),
      subsection: isNav ? hrefOf(sub) : '',
      acquisitions,
      epub: chooseEpub(acquisitions),
    };
  };

  if (root.localName === 'entry') return { title: text(kid(root, 'title')), kind: 'entry', entries: [entryFrom(root)], next: '', search: '', self: baseUrl };
  const entries = kids(root, 'entry').slice(0, LIMITS.MAX_ENTRIES).map(entryFrom);
  const feedLinks = kids(root, 'link');
  const find = (rel) => feedLinks.find((l) => relOf(l) === rel);
  const searchLink = feedLinks.find((l) => relOf(l) === 'search' && /atom|opds/.test(l.getAttribute('type') ?? '') && (l.getAttribute('href') ?? '').includes('{searchTerms}'));
  return {
    title: text(kid(root, 'title')),
    kind: entries.some((e) => e.acquisitions.length || e.detail) ? 'acquisition' : 'navigation',
    entries,
    next: hrefOf(find('next')),
    // URL() would percent-encode the braces of the template, so it is swapped out and back.
    search: searchLink ? absolute(searchLink.getAttribute('href').replace('{searchTerms}', 'SEARCHTERMS'), baseUrl).replace('SEARCHTERMS', '{searchTerms}') : '',
    self: hrefOf(find('self')) || baseUrl,
  };
}

/** The address for a search; the words are encoded, nothing else is added. */
export function searchUrl(template, query) {
  return template.replace('{searchTerms}', encodeURIComponent(String(query).trim().replace(/\s+/g, ' ')));
}

/** A file name for a download: "Pride and Prejudice - Jane Austen.epub". */
export function fileNameFor(entry) {
  const base = [entry.title, entry.authors?.[0]].filter(Boolean).join(' - ').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
  return `${base || 'book'}.epub`;
}

/**
 * @param {{http: {get(o: object): Promise<{status: number, data: any, url?: string}>}}} deps
 *   `http` is CapacitorHttp in the app. A text request goes with responseType 'text'; a book with 'blob',
 *   which on Android comes back as base64.
 */
export function createCatalogue({ http }) {
  const guard = (url) => {
    if (!isAllowedUrl(url)) throw new CatalogueError('blocked', url);
    return url;
  };
  const getFeed = async (url) => {
    let res;
    try {
      res = await http.get({ url: guard(url), responseType: 'text', headers: { Accept: 'application/atom+xml, application/xml;q=0.9' }, readTimeout: 20000, connectTimeout: 15000 });
    } catch (e) {
      if (e instanceof CatalogueError) throw e;
      throw new CatalogueError('offline', e?.message);
    }
    if (!res || res.status < 200 || res.status >= 300) throw new CatalogueError('http', String(res?.status));
    const body = typeof res.data === 'string' ? res.data : '';
    if (!body || body.length > LIMITS.MAX_FEED_BYTES) throw new CatalogueError('bad-feed');
    return parseFeed(body, res.url || url);
  };
  const cat = (id) => CATALOGUES[id] ?? (() => { throw new CatalogueError('unknown-catalogue', id); })();

  return {
    catalogues: Object.values(CATALOGUES),
    /** Top-level shelves of a catalogue (navigation feed). */
    root: async (id) => getFeed(cat(id).root),
    popular: async (id) => getFeed(cat(id).popular),
    latest: async (id) => getFeed(cat(id).latest),
    search: async (id, query) => (String(query).trim() ? getFeed(searchUrl(cat(id).search, query)) : { title: '', kind: 'acquisition', entries: [], next: '', search: '', self: '' }),
    /** Opens a navigation entry's `subsection`, or any feed address from a previous result. */
    open: (url) => getFeed(url),
    /** The next page of a result, or null when it was the last. Pages are cumulative only if the caller concatenates. */
    next: async (feed) => (feed?.next ? getFeed(feed.next) : null),
    /** A book's own page: description and every download link. Returns the entry as it was when the list had everything. */
    async details(entry) {
      if (!entry.detail || (entry.summary && entry.epub)) return entry;
      const feed = await getFeed(entry.detail);
      const full = feed.entries[0];
      return full ? { ...entry, ...full, cover: full.cover || entry.cover, thumbnail: full.thumbnail || entry.thumbnail, authors: full.authors.length ? full.authors : entry.authors } : entry;
    },
    /** @returns {Promise<{bytes: Uint8Array, name: string, mime: string}>} */
    async download(entry) {
      const epub = entry.epub ?? chooseEpub(entry.acquisitions ?? []);
      if (!epub) throw new CatalogueError('no-epub');
      let res;
      try {
        res = await http.get({ url: guard(epub.href), responseType: 'blob', readTimeout: 120000, connectTimeout: 15000 });
      } catch (e) {
        if (e instanceof CatalogueError) throw e;
        throw new CatalogueError('offline', e?.message);
      }
      if (!res || res.status < 200 || res.status >= 300) throw new CatalogueError('http', String(res?.status));
      const d = res.data;
      const bytes = typeof d === 'string' ? base64ToBytes(d) : d instanceof ArrayBuffer ? new Uint8Array(d) : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : null;
      if (!bytes?.length) throw new CatalogueError('bad-feed', 'empty download');
      if (bytes.length > LIMITS.MAX_BOOK_BYTES) throw new CatalogueError('too-big');
      return { bytes, name: fileNameFor(entry), mime: 'application/epub+zip' };
    },
  };
}
