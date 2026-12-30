// @vitest-environment jsdom
// The OPDS client, against sample feeds written for these tests (test/fixtures/opds). No network.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFeed, searchUrl, chooseEpub, fileNameFor, isAllowedUrl, createCatalogue, CatalogueError, CATALOGUES } from '../mobile/web/lib/catalogue.js';

const fx = (n) => readFileSync(join(import.meta.dirname, 'fixtures/opds', n), 'utf8');
const GB = 'https://www.gutenberg.org';
const SE = 'https://standardebooks.org';

describe('parsing Project Gutenberg feeds', () => {
  it('reads the start page as shelves and drops links to other sites', () => {
    const f = parseFeed(fx('gutenberg-root.xml'), `${GB}/ebooks.opds/`);
    expect(f.kind).toBe('navigation');
    expect(f.search).toBe(`${GB}/ebooks/search.opds/?query={searchTerms}`);
    expect(f.entries.map((e) => e.title)).toEqual(['Popular', 'Latest', 'Authors', 'Off-site shelf (must be ignored)']);
    expect(f.entries[0].subsection).toBe(`${GB}/ebooks/search.opds/?sort_order=downloads`);
    expect(f.entries[2].subsection).toBe(`${GB}/ebooks/authors/search.opds/`);
    expect(f.entries[3].subsection).toBe('');
  });
  it('reads a result page: covers, detail links and the next page', () => {
    const f = parseFeed(fx('gutenberg-search.xml'), `${GB}/ebooks/search.opds/?query=lantern`);
    expect(f.kind).toBe('acquisition');
    expect(f.next).toBe(`${GB}/ebooks/search.opds/?query=lantern&start_index=26`);
    const [a, b] = f.entries;
    expect(a.title).toBe('The Lantern Keeper');
    expect(a.detail).toBe(`${GB}/ebooks/90001.opds`);
    expect(a.cover).toBe(`${GB}/cache/epub/90001/pg90001.cover.medium.jpg`);
    expect(a.thumbnail).toBe(`${GB}/cache/epub/90001/pg90001.cover.small.jpg`);
    expect(a.subsection).toBe('');
    expect(b.cover).toBe('');
  });
  it('reads a single book and prefers EPUB 3 with pictures', () => {
    const f = parseFeed(fx('gutenberg-book.xml'), `${GB}/ebooks/90001.opds`);
    const e = f.entries[0];
    expect(f.kind).toBe('entry');
    expect(e.authors).toEqual(['Example, A.']);
    expect(e.language).toBe('en');
    expect(e.summary).toMatch(/invented summary/);
    expect(e.acquisitions.map((a) => a.format)).toEqual(['epub', 'epub', 'epub', 'kindle']);
    expect(e.epub.href).toBe(`${GB}/ebooks/90001.epub3.images`);
  });
});

describe('parsing Standard Ebooks feeds', () => {
  it('reads the start page', () => {
    const f = parseFeed(fx('standardebooks-root.xml'), `${SE}/feeds/opds`);
    expect(f.entries.map((e) => e.subsection)).toEqual([`${SE}/feeds/opds/new-releases`, `${SE}/feeds/opds/all`]);
    expect(f.search).toBe(`${SE}/feeds/opds/all?query={searchTerms}`);
  });
  it('reads books and picks the recommended EPUB, not the advanced or Kobo one', () => {
    const f = parseFeed(fx('standardebooks-all.xml'), `${SE}/feeds/opds/all`);
    const [a, b] = f.entries;
    expect(f.kind).toBe('acquisition');
    expect(a.title).toBe('The Lantern Keeper');
    expect(a.language).toBe('en-GB');
    expect(a.summary).toBe('An invented summary for tests.');
    expect(a.epub.title).toBe('Recommended compatible epub');
    expect(a.epub.href).toBe(`${SE}/ebooks/a-example/the-lantern-keeper/downloads/a-example_the-lantern-keeper.epub?source=feed`);
    expect(a.cover).toContain('/downloads/cover.jpg');
    expect(a.acquisitions.find((x) => /azw3/.test(x.href)).format).toBe('kindle');
    expect(b.epub.href).toMatch(/short-stories\.epub/);
  });
  it('rejects text that is not a feed', () => {
    expect(() => parseFeed('<html><body>no</body></html>', SE)).toThrow(CatalogueError);
    expect(() => parseFeed('<feed><entry>', SE)).toThrow(CatalogueError);
  });
});

describe('helpers', () => {
  it('encodes search words and names downloads', () => {
    expect(searchUrl(CATALOGUES.gutenberg.search, '  jane  austen & co ')).toBe(`${GB}/ebooks/search.opds/?query=jane%20austen%20%26%20co`);
    expect(fileNameFor({ title: 'Why? Because: "yes"', authors: ['A/B'] })).toBe('Why Because yes - AB.epub');
    expect(fileNameFor({ title: '', authors: [] })).toBe('book.epub');
  });
  it('only allows the two public-domain sites over https', () => {
    expect(isAllowedUrl(`${GB}/x`)).toBe(true);
    expect(isAllowedUrl(`${SE}/x`)).toBe(true);
    expect(isAllowedUrl('http://www.gutenberg.org/x')).toBe(false);
    expect(isAllowedUrl('https://gutenberg.org.evil.example/x')).toBe(false);
    expect(isAllowedUrl('https://evil.example/?u=gutenberg.org')).toBe(false);
  });
  it('chooses no EPUB when there is none', () => {
    expect(chooseEpub([{ format: 'kindle', href: 'x', title: '', type: '' }])).toBe(null);
  });
});

describe('the client', () => {
  const calls = [];
  const http = (routes) => ({
    async get(o) {
      calls.push(o);
      const r = routes[o.url];
      if (!r) return { status: 404, data: '', url: o.url };
      return { status: 200, data: r, url: o.url };
    },
  });
  const pages = {
    [`${GB}/ebooks/search.opds/?sort_order=downloads`]: fx('gutenberg-search.xml'),
    [`${GB}/ebooks/search.opds/?query=lantern`]: fx('gutenberg-search.xml'),
    [`${GB}/ebooks/search.opds/?query=lantern&start_index=26`]: fx('gutenberg-search.xml'),
    [`${GB}/ebooks/90001.opds`]: fx('gutenberg-book.xml'),
    [`${SE}/feeds/opds/all?query=lantern`]: fx('standardebooks-all.xml'),
    [`${GB}/ebooks/90001.epub3.images`]: btoa('PK-not-really'),
  };

  it('browses, searches, pages and fetches details', async () => {
    calls.length = 0;
    const cat = createCatalogue({ http: http(pages) });
    const pop = await cat.popular('gutenberg');
    expect(pop.entries.length).toBe(2);
    const found = await cat.search('gutenberg', 'lantern');
    expect(found.next).toBeTruthy();
    expect((await cat.next(found)).entries.length).toBe(2);
    expect(await cat.next({ next: '' })).toBe(null);
    expect((await cat.search('gutenberg', '   ')).entries).toEqual([]);
    const full = await cat.details(found.entries[0]);
    expect(full.epub.href).toBe(`${GB}/ebooks/90001.epub3.images`);
    expect(full.summary).toMatch(/invented/);
    expect(full.cover).toBe(`${GB}/cache/epub/90001/pg90001.cover.medium.jpg`);
    const se = await cat.search('standardebooks', 'lantern');
    expect(se.entries[0].epub).toBeTruthy();
    expect(calls.every((c) => c.url.startsWith('https://'))).toBe(true);
    expect(calls.some((c) => c.headers && Object.keys(c.headers).some((h) => /cookie|authorization/i.test(h)))).toBe(false);
  });

  it('downloads an EPUB as bytes with a readable name', async () => {
    const cat = createCatalogue({ http: http(pages) });
    const full = await cat.details((await cat.search('gutenberg', 'lantern')).entries[0]);
    const d = await cat.download(full);
    expect(new TextDecoder().decode(d.bytes)).toBe('PK-not-really');
    expect(d.name).toBe('The Lantern Keeper - Example, A..epub');
    expect(d.mime).toBe('application/epub+zip');
  });

  it('refuses addresses off the two sites and reports failures plainly', async () => {
    const cat = createCatalogue({ http: http(pages) });
    await expect(cat.open('https://evil.example/feed')).rejects.toMatchObject({ code: 'blocked' });
    await expect(cat.download({ acquisitions: [{ format: 'epub', href: 'https://evil.example/b.epub', title: '', type: '' }] })).rejects.toMatchObject({ code: 'blocked' });
    await expect(cat.download({ acquisitions: [] })).rejects.toMatchObject({ code: 'no-epub' });
    await expect(cat.open(`${GB}/missing`)).rejects.toMatchObject({ code: 'http' });
    await expect(createCatalogue({ http: { get: async () => { throw new Error('net'); } } }).popular('gutenberg')).rejects.toMatchObject({ code: 'offline' });
    await expect(cat.popular('nope')).rejects.toMatchObject({ code: 'unknown-catalogue' });
  });
});
