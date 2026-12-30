// SPDX-License-Identifier: GPL-3.0-or-later
// Boundary tests for the address checks, written after mutation testing (Stryker) showed the reserved ranges and a few
// reasons were never exercised: every edge of every range, the reason codes, and the http to https port mapping.
import { describe, it, expect } from 'vitest';
import { checkFetchUrl, isPrivateIpv4, isPrivateIpv6, safeLinkUrl } from '../src/shared/url-safety.js';

const p = (s) => s.split('.').map(Number);

describe('isPrivateIpv4 range edges', () => {
  const PRIVATE = ['0.0.0.0', '0.255.255.255', '10.0.0.0', '10.255.255.255', '127.0.0.1', '127.255.255.255', '100.64.0.0', '100.127.255.255', '169.254.0.0', '169.254.255.255', '172.16.0.0', '172.31.255.255', '192.168.0.0', '192.168.255.255', '192.0.0.0', '192.0.0.255', '192.0.2.0', '192.0.2.255', '198.18.0.0', '198.19.255.255', '198.51.100.0', '198.51.100.255', '203.0.113.0', '203.0.113.255', '224.0.0.0', '239.255.255.255', '255.255.255.255'];
  const PUBLIC = ['1.0.0.0', '9.255.255.255', '11.0.0.0', '126.255.255.255', '128.0.0.0', '100.63.255.255', '100.128.0.0', '169.253.255.255', '169.255.0.0', '172.15.255.255', '172.32.0.0', '192.167.255.255', '192.169.0.0', '192.0.1.0', '192.0.3.0', '198.17.255.255', '198.20.0.0', '198.51.99.255', '198.51.101.0', '203.0.112.255', '203.0.114.0', '223.255.255.255', '8.8.8.8', '93.184.216.34'];
  it.each(PRIVATE)('%s is not public', (a) => expect(isPrivateIpv4(p(a))).toBe(true));
  it.each(PUBLIC)('%s is public', (a) => expect(isPrivateIpv4(p(a))).toBe(false));
  it.each(PRIVATE)('https://%s/ is refused', (a) => expect(checkFetchUrl(`https://${a}/`)).toEqual({ ok: false, reason: 'private-address' }));
  it.each(PUBLIC.slice(0, 22))('https://%s/ is accepted', (a) => expect(checkFetchUrl(`https://${a}/`).ok).toBe(true));
});

describe('isPrivateIpv6', () => {
  it.each(['::1', '::', 'fe80::1', 'fc00::1', 'fd00::1', '::ffff:7f00:1', '2002:7f00:1::', '2001:db8::1', '2001:0:1::1', '2001::1', '64:ff9b::1'])('%s is not public', (h) => expect(isPrivateIpv6(h)).toBe(true));
  it.each(['2606:4700::1111', '2a00:1450:4001::200e'])('%s is public', (h) => expect(isPrivateIpv6(h)).toBe(false));
});

describe('checkFetchUrl reasons and rewriting', () => {
  it.each([
    ['', 'length'], [null, 'length'], ['https://a.com/' + 'x'.repeat(2100), 'length'],
    ['https://a.com/\u0000', 'characters'], ['https://a.com/a b', 'characters'], ['https://a.com/\n', 'characters'],
    ['not a url', 'characters'], ['https://', 'parse'], ['http://[::1', 'parse'],
    ['ftp://a.com/', 'scheme'], ['javascript:alert(1)', 'scheme'], ['file:///etc/passwd', 'scheme'],
    ['https://u:p@a.com/', 'credentials'], ['https://u@a.com/', 'credentials'],
    ['https://a.com:22/', 'port'], ['https://a.com:8081/', 'port'],
    ['https://[::1]/', 'private-address'], ['https://[fe80::1]/', 'private-address'], ['https://127.1/', 'private-address'],
    ['https://localhost/', 'private-name'], ['https://intranet/', 'private-name'], ['https://a.com./', 'private-name'], ['https://x.local/', 'private-name'], ['https://x.home.arpa/', 'private-name'],
  ])('%j gives %s', (u, reason) => expect(checkFetchUrl(u)).toEqual({ ok: false, reason }));
  it('http becomes https, and the port follows', () => {
    expect(checkFetchUrl('http://a.com/x').url).toBe('https://a.com/x');
    expect(checkFetchUrl('http://a.com:80/x').url).toBe('https://a.com/x');
    expect(checkFetchUrl('http://a.com:8080/x').url).toBe('https://a.com:8443/x');
    expect(checkFetchUrl('https://a.com:8443/x').url).toBe('https://a.com:8443/x');
    expect(checkFetchUrl('  https://a.com/x  ').url).toBe('https://a.com/x');
  });
  it('a public address in brackets is accepted', () => expect(checkFetchUrl('https://[2606:4700::1111]/').ok).toBe(true));
});

describe('safeLinkUrl', () => {
  it('keeps ordinary links and resolves relative ones', () => {
    expect(safeLinkUrl('https://a.com/x?y=1#z')).toBe('https://a.com/x?y=1#z');
    expect(safeLinkUrl('http://a.com/')).toBe('http://a.com/');
    expect(safeLinkUrl('../b', 'https://a.com/c/d')).toBe('https://a.com/b');
  });
  it.each(['', 'javascript:alert(1)', 'mailto:a@b.c', 'https://u:p@a.com/', 'https://a.com/\u0001', 'x'.repeat(2100), 'https://'])('refuses %j', (h) => expect(safeLinkUrl(h)).toBeNull());
  it('refuses non-strings', () => expect([undefined, null, 5, {}, []].map((v) => safeLinkUrl(v))).toEqual([null, null, null, null, null]));
});
