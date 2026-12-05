// SPDX-License-Identifier: GPL-3.0-or-later
// The one network module (spec 7.2). No other code in the extension calls fetch.
// It does two things only: read files packaged inside the extension, and download the Natural
// voice files from the fixed host allowlist, verifying size and SHA-256 before anything is
// kept (spec 1.1 Network, 2.7).
import { ALLOWED_HOSTS } from '../constants.js';

export class NetworkError extends Error {
  /** @param {'offline'|'http'|'host-not-allowed'|'size-mismatch'|'hash-mismatch'|'aborted'|'not-packaged'|'read-failed'} code */
  constructor(code, detail) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

/** Reads a text file shipped inside the extension (for example the licence notices). */
export async function readPackagedText(path) {
  const url = chrome.runtime.getURL(path);
  // Only files inside this extension; never an arbitrary address.
  if (!url.startsWith(chrome.runtime.getURL('')) || path.includes('..') || /^[a-z]+:/i.test(path)) throw new NetworkError('not-packaged');
  const res = await fetch(url);
  if (!res.ok) throw new NetworkError('read-failed');
  return res.text();
}

/** True only for https addresses on the fixed allowlist (the domain itself or a subdomain). */
export function isAllowedHost(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    return ALLOWED_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

export async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Downloads one pinned file. Rejects (and keeps nothing) if the address or any redirect lands off
 * the allowlist, if more bytes arrive than expected, or if the SHA-256 does not match.
 * @param {{url: string, bytes: number, sha256: string, onProgress?: (received: number) => void, signal?: AbortSignal}} o
 * @returns {Promise<ArrayBuffer>}
 */
export async function downloadVerified({ url, bytes, sha256, onProgress, signal }) {
  if (!isAllowedHost(url)) throw new NetworkError('host-not-allowed', url);
  let res;
  try {
    res = await fetch(url, { signal, credentials: 'omit', redirect: 'follow', cache: 'no-store', referrerPolicy: 'no-referrer' });
  } catch (e) {
    throw new NetworkError(signal?.aborted || e?.name === 'AbortError' ? 'aborted' : 'offline');
  }
  if (!res.ok) throw new NetworkError('http', res.status);
  // Redirects are followed by the browser, so check where we actually ended up.
  if (!isAllowedHost(res.url)) throw new NetworkError('host-not-allowed', new URL(res.url).hostname);

  const out = new Uint8Array(bytes);
  let received = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (received + value.length > bytes) {
        reader.cancel().catch(() => {});
        throw new NetworkError('size-mismatch');
      }
      out.set(value, received);
      received += value.length;
      onProgress?.(received);
    }
  } catch (e) {
    if (e instanceof NetworkError) throw e;
    throw new NetworkError(signal?.aborted || e?.name === 'AbortError' ? 'aborted' : 'offline');
  }
  if (received !== bytes) throw new NetworkError('size-mismatch');
  if ((await sha256Hex(out.buffer)) !== sha256) throw new NetworkError('hash-mismatch');
  return out.buffer;
}
