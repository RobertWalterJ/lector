// SPDX-License-Identifier: GPL-3.0-or-later
// Fuzzing of the address checks (SSRF defence): src/shared/url-safety.js.
import { describe, it, expect } from 'vitest';
import { fc, params, anyText } from './arb.js';
import { checkFetchUrl, safeLinkUrl, isPrivateIpv4, URL_LIMITS } from '../../src/shared/url-safety.js';

const octet = fc.integer({ min: 0, max: 255 });
const privateV4 = fc.oneof(
  fc.tuple(fc.constant(127), octet, octet, octet),
  fc.tuple(fc.constant(10), octet, octet, octet),
  fc.tuple(fc.constant(192), fc.constant(168), octet, octet),
  fc.tuple(fc.constant(172), fc.integer({ min: 16, max: 31 }), octet, octet),
  fc.tuple(fc.constant(169), fc.constant(254), octet, octet),
  fc.tuple(fc.constant(100), fc.integer({ min: 64, max: 127 }), octet, octet),
  fc.tuple(fc.constant(0), octet, octet, octet),
  fc.tuple(fc.integer({ min: 224, max: 255 }), octet, octet, octet),
);
/** The ways a browser's URL parser accepts the same IPv4 address. */
const encodings = (p) => {
  const n = ((p[0] * 256 + p[1]) * 256 + p[2]) * 256 + p[3];
  return [
    p.join('.'),
    String(n), // 2130706433
    `0x${n.toString(16)}`, // 0x7f000001
    p.map((o) => `0${o.toString(8)}`).join('.'), // octal
    p.map((o) => `0x${o.toString(16)}`).join('.'),
    `${p[0]}.${(p[1] * 65536) + (p[2] * 256) + p[3]}`, // 127.1 style
    `${p[0]}.${p[1]}.${(p[2] * 256) + p[3]}`,
    p.join('\u3002'), // ideographic full stop
    p.join('\uff0e'),
  ];
};

describe('checkFetchUrl', () => {
  it('never throws, and accepts only https URLs on allowed ports without credentials', async () => {
    await fc.assert(fc.property(fc.oneof(anyText(80), fc.webUrl(), fc.constantFrom('http://', 'https://', '//x.com', 'https://x.com:99999', 'https://[::1', 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'ftp://x.com')), (s) => {
      const r = checkFetchUrl(s);
      expect(typeof r.ok).toBe('boolean');
      if (r.ok) {
        const u = new URL(r.url);
        expect(u.protocol).toBe('https:');
        expect(u.username + u.password).toBe('');
        expect(r.url.length).toBeLessThanOrEqual(URL_LIMITS.MAX_CHARS + 16);
        expect(URL_LIMITS.PORTS.includes(u.port ? Number(u.port) : 443)).toBe(true);
        expect(u.hostname).toMatch(/\./);
      } else expect(typeof r.reason).toBe('string');
    }), params());
  });
  it('refuses every private IPv4 address in every notation the URL parser accepts', async () => {
    await fc.assert(fc.property(privateV4, fc.constantFrom('http', 'https'), fc.constantFrom('', ':443', ':8080', ':80'), fc.constantFrom('', '/x', '/a?b=1#c'), (p, scheme, port, path) => {
      for (const host of encodings(p)) {
        const r = checkFetchUrl(`${scheme}://${host}${port}${path}`);
        expect(r.ok, `${scheme}://${host}${port}${path} -> ${r.url}`).toBe(false);
      }
    }), params());
  });
  it('refuses IPv4 addresses hidden in IPv6 forms and other private IPv6 ranges', async () => {
    for (const h of ['[::1]', '[::]', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[::ffff:10.0.0.1]', '[fe80::1]', '[fc00::1]', '[fd12:3456::1]', '[2002:7f00:1::]', '[64:ff9b::7f00:1]', '[0:0:0:0:0:0:0:1]', '[::127.0.0.1]', '[fe80::1%25eth0]']) {
      expect(checkFetchUrl(`https://${h}/`).ok, h).toBe(false);
    }
  });
  it('refuses userinfo tricks, local names and trailing-dot or case variants', async () => {
    for (const u of ['https://user@example.com/', 'https://user:pw@example.com/', 'https://example.com@127.0.0.1/', 'https://127.0.0.1#@example.com/', 'https://LOCALHOST/', 'https://localhost./', 'https://a.localhost/', 'https://printer.local/', 'https://router/', 'https://example.com./', 'https://x.internal/', 'https://x.home.arpa/', 'https://metadata.google.internal/', 'https://169.254.169.254/latest/meta-data/', 'https://[::ffff:169.254.169.254]/', 'https://example.com:22/', 'https://example.com:0/', 'http://example.com:8081/']) {
      expect(checkFetchUrl(u).ok, u).toBe(false);
    }
  });
  it('a public IPv4 address passes (the check is not just refusing everything)', async () => {
    await fc.assert(fc.property(fc.constantFrom('93.184.216.34', '8.8.8.8', '1.1.1.1', '151.101.1.69'), (h) => {
      expect(checkFetchUrl(`https://${h}/`).ok).toBe(true);
      expect(isPrivateIpv4(h.split('.').map(Number))).toBe(false);
    }), params());
  });
  it('rejects control characters and over-long input anywhere in the string', async () => {
    await fc.assert(fc.property(fc.integer({ min: 0, max: 19 }), fc.constantFrom('\u0000', '\n', '\r', '\t', '\u001f', '\u007f', ' '), (at, c) => {
      const base = 'https://example.com/path';
      const s = `${base.slice(0, at)}${c}${base.slice(at)}`;
      if (at === 0 && c === ' ') return; // leading space is trimmed
      expect(checkFetchUrl(s).ok, JSON.stringify(s)).toBe(false);
    }), params());
    expect(checkFetchUrl(`https://example.com/${'a'.repeat(URL_LIMITS.MAX_CHARS)}`).ok).toBe(false);
  });
  it('non-string input is refused', async () => {
    await fc.assert(fc.property(fc.anything().filter((v) => typeof v !== 'string'), (v) => { expect(checkFetchUrl(v).ok).toBe(false); }), params());
  });
});

describe('safeLinkUrl', () => {
  it('never throws; returns null or an http(s) address with no credentials and a host', async () => {
    await fc.assert(fc.property(fc.oneof(anyText(60), fc.webUrl(), fc.constantFrom('javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:1', 'data:text/html,1', 'blob:https://x/y', 'vbscript:x', 'file:///x', 'intent://x#Intent;end', 'tel:1', 'mailto:a@b.c', '//evil.test/x', '\\\\evil.test\\x')), fc.option(fc.constantFrom('https://base.test/dir/', 'about:blank', 'not a url'), { nil: undefined }), (h, base) => {
      const r = safeLinkUrl(h, base);
      if (r === null) return;
      const u = new URL(r);
      expect(['https:', 'http:']).toContain(u.protocol);
      expect(u.hostname).not.toBe('');
      expect(u.username + u.password).toBe('');
    }), params());
  });
  it('script-like schemes never survive, in any case or with whitespace and control padding', async () => {
    await fc.assert(fc.property(fc.constantFrom('javascript', 'JAVASCRIPT', 'data', 'vbscript', 'blob', 'file', 'intent', 'content'), fc.constantFrom('', ' ', '\t', '\n', '\u0000', '\u0001'), anyText(20), (scheme, pad, rest) => {
      expect(safeLinkUrl(`${pad}${scheme}:${rest}`)).toBeNull();
      expect(safeLinkUrl(`${scheme}:${rest}`, 'https://base.test/')).toBeNull();
    }), params());
  });
});
