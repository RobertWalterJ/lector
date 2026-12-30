// SPDX-License-Identifier: GPL-3.0-or-later
// Safety rules: limits in one place, URL checks, zip and markup guards, CSPs, and the vendored-library patches.
// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from 'fflate';
import { DOC_LIMITS, markupDepth, hasDangerousEntities, breakLongWords } from '../src/documents/limits.js';
import { isSafeEntryName, inspectZip } from '../src/documents/zip.js';
import { checkFetchUrl, safeLinkUrl, isPrivateIpv4, isPrivateIpv6, URL_LIMITS } from '../src/shared/url-safety.js';
import { getWithRedirects, ArticleError, articleFromHtml } from '../mobile/web/lib/article.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('limits', () => {
  it('are frozen and sane', () => {
    expect(Object.isFrozen(DOC_LIMITS)).toBe(true);
    expect(DOC_LIMITS.MAX_FILE_BYTES).toBe(60 * 1024 * 1024);
    expect(DOC_LIMITS.ZIP_MAX_TOTAL_BYTES).toBeGreaterThanOrEqual(DOC_LIMITS.ZIP_MAX_PART_BYTES);
    expect(DOC_LIMITS.PDF_MAX_PAGES).toBe(5000);
    expect(DOC_LIMITS.ARTICLE_MAX_REDIRECTS).toBe(5);
  });
  it('markupDepth counts nesting and stops early', () => {
    expect(markupDepth('<a><b><c/></b></a>')).toBe(2);
    expect(markupDepth(`${'<a>'.repeat(300)}`, 1000)).toBe(300);
    expect(() => markupDepth('<a>'.repeat(300), 256)).toThrow('too-deep');
    expect(markupDepth('<!-- <a><a><a> --><a/>')).toBe(0);
    expect(markupDepth('<![CDATA[<a><a><a>]]><b/>')).toBe(0);
    expect(markupDepth('<a x="<b>"><b/></a>')).toBe(1);
  });
  it('markupDepth in HTML mode ignores void and implied-end elements', () => {
    expect(markupDepth('<p>one<p>two<br><img src=x><li>a<li>b', 3, true)).toBe(0);
    expect(() => markupDepth('<div>'.repeat(3001), DOC_LIMITS.HTML_MAX_DEPTH, true)).toThrow('too-deep');
  });
  it('hasDangerousEntities flags external, recursive and huge entities', () => {
    expect(hasDangerousEntities('<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]><x>&a;</x>')).toBe(true);
    expect(hasDangerousEntities('<!DOCTYPE x [<!ENTITY a "lol"><!ENTITY b "&a;&a;">]><x/>')).toBe(true);
    expect(hasDangerousEntities('<!DOCTYPE x [<!ENTITY % p "x">]><x/>')).toBe(true);
    expect(hasDangerousEntities('<p>Fish &amp; chips &nbsp; ok</p>')).toBe(false);
  });
  it('breakLongWords splits a megabyte word', () => {
    const out = breakLongWords('x'.repeat(1000), 200);
    expect(Math.max(...out.split(/\s+/).map((w) => w.length))).toBeLessThanOrEqual(200);
  });
});

describe('zip guards', () => {
  it('refuses unsafe entry names', () => {
    for (const n of ['../evil', '/abs', 'a/../../b', 'C:\\x', 'a\\b', 'a\u0000b', 'x'.repeat(600)]) expect(isSafeEntryName(n)).toBe(false);
    for (const n of ['OEBPS/c1.xhtml', 'mimetype', 'a b/c.png']) expect(isSafeEntryName(n)).toBe(true);
  });
  it('inspectZip refuses a ratio bomb without inflating it', () => {
    const bomb = zipSync({ 'a.xhtml': new Uint8Array(30 * 1024 * 1024) }, { level: 9 });
    expect(() => inspectZip(bomb)).toThrow();
  });
  it('inspectZip accepts a normal archive', () => {
    const ok = zipSync({ 'a.txt': strToU8('hello world, an ordinary file') });
    expect(() => inspectZip(ok)).not.toThrow();
  });
});

describe('address checks', () => {
  it('allows ordinary https and http (upgraded)', () => {
    expect(checkFetchUrl('https://example.com/a?b=1')).toMatchObject({ ok: true });
    const r = checkFetchUrl('http://example.com/x');
    expect(r.ok).toBe(true);
    expect(r.url.startsWith('https://')).toBe(true);
  });
  it('refuses private, loopback, link-local and odd addresses', () => {
    const bad = [
      'http://localhost/', 'http://127.0.0.1/', 'http://10.0.0.5/', 'http://192.168.1.1/', 'http://172.16.0.1/',
      'http://169.254.169.254/latest/meta-data', 'http://100.64.0.1/', 'http://0.0.0.0/', 'http://[::1]/', 'http://[fe80::1]/',
      'http://[fc00::1]/', 'http://[::ffff:127.0.0.1]/', 'http://2130706433/', 'http://0x7f.1/', 'http://router/', 'http://printer.local/',
      'http://nas.internal/', 'https://example.com:22/', 'https://example.com:3000/', 'https://user:pw@example.com/',
      'ftp://example.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hi', 'content://x/y', 'intent://x#Intent;end',
      '', 'not a url', `https://example.com/${'a'.repeat(URL_LIMITS.MAX_CHARS)}`,
    ];
    for (const u of bad) expect(checkFetchUrl(u), u).toMatchObject({ ok: false });
  });
  it('knows private ranges', () => {
    expect(isPrivateIpv4([10, 1, 2, 3])).toBe(true);
    expect(isPrivateIpv4([8, 8, 8, 8])).toBe(false);
    expect(isPrivateIpv6('::1')).toBe(true);
    expect(isPrivateIpv6('2606:4700::1')).toBe(false);
  });
  it('safeLinkUrl passes only http and https', () => {
    expect(safeLinkUrl('https://example.com/a')).toBe('https://example.com/a');
    expect(safeLinkUrl('http://example.com/a')).toBeTruthy();
    for (const u of ['javascript:alert(1)', 'file:///x', 'content://a/b', 'intent://x', 'data:text/html,x', 'tel:123', 'mailto:a@b.c', '']) expect(safeLinkUrl(u), u).toBeFalsy();
  });
});

describe('article fetching', () => {
  const page = '<html><body><article>' + '<p>Some readable article text goes here for the test. </p>'.repeat(20) + '</article></body></html>';
  const res = (status, headers = {}, data = '') => ({ status, headers, data });
  it('follows redirects, checking every hop', async () => {
    const seen = [];
    const http = { get: async (o) => { seen.push(o.url); return seen.length === 1 ? res(302, { Location: 'https://example.org/b' }) : res(200, { 'content-type': 'text/html' }, page); } };
    const { res: r, url } = await getWithRedirects('https://example.com/a', http, {});
    expect(r.status).toBe(200);
    expect(url).toBe('https://example.org/b');
  });
  it('refuses a redirect to a private address or another scheme', async () => {
    for (const to of ['http://169.254.169.254/', 'http://localhost:8080/', 'file:///etc/passwd', 'https://intranet/']) {
      const http = { get: async () => res(302, { location: to }) };
      await expect(getWithRedirects('https://example.com/a', http, {}), to).rejects.toMatchObject({ code: 'bad-url' });
    }
  });
  it('stops redirect loops', async () => {
    let n = 0;
    const http = { get: async () => { n += 1; return res(302, { location: `https://example.com/${n}` }); } };
    await expect(getWithRedirects('https://example.com/', http, {})).rejects.toBeInstanceOf(ArticleError);
    expect(n).toBeLessThanOrEqual(URL_LIMITS.MAX_REDIRECTS + 1);
  });
  it('always asks the native client not to follow redirects', async () => {
    let opts;
    await getWithRedirects('https://example.com/', { get: async (o) => { opts = o; return res(200); } }, {});
    expect(opts.disableRedirects).toBe(true);
  });
  it('refuses absurdly nested pages', () => {
    expect(() => articleFromHtml(`<body>${'<div>'.repeat(5000)}text</body>`, 'https://example.com/')).toThrow(ArticleError);
  });
});

describe('content security policies', () => {
  const html = read('mobile/web/index.html');
  const csp = /Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? '';
  const directive = (name) => new RegExp(`(?:^|;)\\s*${name}\\s+([^;]*)`).exec(csp)?.[1] ?? null;
  it('the mobile page has a strict policy', () => {
    expect(csp).not.toBe('');
    expect(directive('default-src')).toBe("'none'");
    expect(directive('object-src')).toBe("'none'");
    expect(directive('base-uri')).toBe("'none'");
    expect(directive('form-action')).toBe("'none'");
    expect(directive('script-src').replace("'wasm-unsafe-eval'", '')).not.toMatch(/unsafe-inline|unsafe-eval|https?:|\*/);
    expect(csp).not.toMatch(/https?:|\*(?!\/)/);
    expect(html).toMatch(/name="referrer"\s+content="no-referrer"/);
  });
  it('the extension policy allows no remote script and only the model host', () => {
    const ext = JSON.parse(read('src/manifest.json')).content_security_policy.extension_pages;
    expect(ext).toMatch(/object-src 'none'/);
    expect(ext).toMatch(/base-uri 'none'/);
    expect(ext).toMatch(/script-src 'self' 'wasm-unsafe-eval'/);
    expect(ext.replace("'wasm-unsafe-eval'", '')).not.toMatch(/unsafe-(eval|inline)/);
    const hosts = ext.match(/https:\/\/[^\s;]+/g) ?? [];
    for (const h of hosts) expect(h).toMatch(/huggingface\.co|hf\.co/);
  });
});

describe('vendored reader patches', () => {
  const dir = 'mobile/web/vendor/foliate-js';
  it('book frames are sandboxed without scripts', () => {
    for (const f of ['paginator.js', 'fixed-layout.js']) {
      const src = read(`${dir}/${f}`);
      const code = src.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
      expect(code, f).not.toMatch(/allow-scripts/);
      expect(code, f).toMatch(/setAttribute\('sandbox', 'allow-same-origin'\)|sandbox = 'allow-same-origin'/);
    }
  });
  it('book content is cleaned and external loads are blocked', () => {
    const src = read(`${dir}/epub.js`);
    expect(src).toMatch(/LECTOR PATCH \(security\)/);
    expect(src).toMatch(/hardenDoc/);
    expect(src).toMatch(/default-src 'none'/);
  });
  it('the viewer never opens windows itself', () => {
    expect(read(`${dir}/view.js`)).not.toMatch(/globalThis\.open\(/);
  });
});

describe('app code', () => {
  const walk = (d, out = []) => {
    for (const n of readdirSync(d)) {
      if (['vendor', 'node_modules', '_obsolete', 'dist'].includes(n)) continue;
      const p = join(d, n);
      statSync(p).isDirectory() ? walk(p, out) : /\.(js|mjs)$/.test(n) && out.push(p);
    }
    return out;
  };
  it('mobile/web has no innerHTML, eval or Function constructor', () => {
    const root = join(ROOT, 'mobile/web');
    for (const f of walk(root)) {
      if (/pdf-worker\.js$|\.bundle\.js$/.test(f)) continue;
      const code = readFileSync(f, 'utf8');
      expect(code, f).not.toMatch(/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write\(|\beval\(|new Function\(/);
    }
  });
});
