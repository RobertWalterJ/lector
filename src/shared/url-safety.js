// SPDX-License-Identifier: GPL-3.0-or-later
// What Lector will fetch for a shared link, and what it will hand to the system browser. One place,
// plain functions, no network. The checks work on the address as written; they cannot see what a
// name resolves to (see SECURITY.md, "Known limits").

export const URL_LIMITS = Object.freeze({
  MAX_CHARS: 2048,
  /** Ports a web page is fetched from. Anything else is refused. */
  PORTS: Object.freeze([80, 443, 8080, 8443]),
  MAX_REDIRECTS: 5,
});

const PRIVATE_SUFFIXES = ['.local', '.localhost', '.internal', '.lan', '.home', '.localdomain', '.corp', '.intranet', '.home.arpa', '.test', '.invalid', '.example'];

/** @param {string} h dotted-quad text @returns {number[]|null} */
function ipv4(h) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  return p.every((n) => n <= 255) ? p : null;
}

/** True for an IPv4 address that is not a public one: private, loopback, link-local, CGNAT, multicast, reserved. */
export function isPrivateIpv4(p) {
  const [a, b, c] = p;
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

/** An IPv6 literal (as URL gives it, without brackets) that is not ordinary global unicast. */
export function isPrivateIpv6(h) {
  const first = parseInt(h.split(':')[0] || '0', 16);
  if (!Number.isFinite(first) || (first & 0xe000) !== 0x2000) return true; // ::1, fc00::/7, fe80::/10, ::ffff:x.x.x.x ...
  const lower = h.toLowerCase();
  return lower.startsWith('2002:') || lower.startsWith('2001:db8') || lower.startsWith('2001:0:') || lower.startsWith('2001::');
}

/**
 * Checks an address Lector is about to fetch. Returns the address to use (http becomes https: the app
 * does not allow clear-text traffic) or the reason it was refused.
 * @param {unknown} input
 * @returns {{ok: true, url: string} | {ok: false, reason: string}}
 */
export function checkFetchUrl(input) {
  if (typeof input !== 'string' || !input || input.length > URL_LIMITS.MAX_CHARS) return { ok: false, reason: 'length' };
  if (/[\u0000- \u007f]/.test(input.trim()) || /[\u0000-\u001f\u007f]/.test(input)) return { ok: false, reason: 'characters' };
  let u;
  try {
    u = new URL(input.trim());
  } catch {
    return { ok: false, reason: 'parse' };
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, reason: 'scheme' };
  if (u.username || u.password) return { ok: false, reason: 'credentials' };
  const host = u.hostname.toLowerCase();
  if (!host) return { ok: false, reason: 'host' };
  const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  if (!URL_LIMITS.PORTS.includes(port)) return { ok: false, reason: 'port' };
  if (host.startsWith('[')) {
    if (isPrivateIpv6(host.slice(1, -1))) return { ok: false, reason: 'private-address' };
  } else {
    const v4 = ipv4(host);
    if (v4) {
      if (isPrivateIpv4(v4)) return { ok: false, reason: 'private-address' };
    } else {
      if (!host.includes('.') || host.endsWith('.')) return { ok: false, reason: 'private-name' }; // "intranet", "router"
      if (host === 'localhost' || PRIVATE_SUFFIXES.some((s) => host.endsWith(s))) return { ok: false, reason: 'private-name' };
      if (/^[\d.]+$/.test(host)) return { ok: false, reason: 'private-address' }; // a number the URL parser left alone
    }
  }
  if (u.protocol === 'http:') {
    u.protocol = 'https:';
    if (port === 80) u.port = '';
    else if (port === 8080) u.port = '8443';
  }
  return { ok: true, url: u.href };
}

/**
 * The address to give the system browser for a link in a document: http or https only, a host, no
 * password, a sensible length, no control characters. Relative links are resolved against `base` when
 * one is given. Returns null when the link must not be opened.
 * @param {unknown} href
 * @param {string} [base]
 * @returns {string|null}
 */
export function safeLinkUrl(href, base) {
  if (typeof href !== 'string' || !href || href.length > URL_LIMITS.MAX_CHARS) return null;
  if (/[\u0000-\u001f\u007f]/.test(href)) return null;
  let u;
  try {
    u = new URL(href.trim(), base);
  } catch {
    return null;
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !u.hostname || u.username || u.password) return null;
  return u.href;
}
