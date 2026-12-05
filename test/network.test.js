import { describe, it, expect, afterEach, vi } from 'vitest';
import { downloadVerified, isAllowedHost, sha256Hex, NetworkError } from '../src/shared/network.js';

const enc = (s) => new TextEncoder().encode(s);
const HOST = 'https://huggingface.co/onnx-community/x/resolve/abc/file.bin';

/** A fetch result shaped like a streamed Response. */
function fakeResponse(bytes, { url = HOST, ok = true, status = 200, chunk = 4 } = {}) {
  let at = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(at, at + chunk));
      at += chunk;
    },
  });
  return { ok, status, url, body };
}

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

async function spec(content) {
  const bytes = enc(content);
  return { bytes: bytes.length, sha256: await sha256Hex(bytes.buffer), data: bytes };
}

describe('isAllowedHost', () => {
  it('allows the domain and its subdomains over https only', () => {
    expect(isAllowedHost('https://huggingface.co/a')).toBe(true);
    expect(isAllowedHost('https://us.aws.cdn.hf.co/a')).toBe(true);
    expect(isAllowedHost('http://huggingface.co/a')).toBe(false);
  });
  it('rejects look-alikes and everything else', () => {
    for (const bad of ['https://evilhuggingface.co/a', 'https://huggingface.co.evil.example/a', 'https://example.com/', 'https://hf.co.attacker.io/', 'chrome-extension://abc/x', 'not a url']) {
      expect(isAllowedHost(bad), bad).toBe(false);
    }
  });
});

describe('downloadVerified', () => {
  it('returns the bytes when size and hash match, reporting progress', async () => {
    const f = await spec('hello natural voice');
    globalThis.fetch = vi.fn(async () => fakeResponse(f.data));
    const seen = [];
    const buf = await downloadVerified({ url: HOST, bytes: f.bytes, sha256: f.sha256, onProgress: (n) => seen.push(n) });
    expect(new TextDecoder().decode(buf)).toBe('hello natural voice');
    expect(seen.at(-1)).toBe(f.bytes);
  });

  it('discards a file whose hash is wrong', async () => {
    const f = await spec('genuine');
    globalThis.fetch = vi.fn(async () => fakeResponse(enc('forged!')));
    await expect(downloadVerified({ url: HOST, bytes: f.bytes, sha256: f.sha256 })).rejects.toMatchObject({ code: 'hash-mismatch' });
  });

  it('refuses more bytes than expected, without reading them all', async () => {
    const f = await spec('short');
    globalThis.fetch = vi.fn(async () => fakeResponse(enc('far too many bytes arrived here')));
    await expect(downloadVerified({ url: HOST, bytes: f.bytes, sha256: f.sha256 })).rejects.toMatchObject({ code: 'size-mismatch' });
  });

  it('refuses a file that ends early', async () => {
    const f = await spec('a complete file');
    globalThis.fetch = vi.fn(async () => fakeResponse(enc('a comp')));
    await expect(downloadVerified({ url: HOST, bytes: f.bytes, sha256: f.sha256 })).rejects.toMatchObject({ code: 'size-mismatch' });
  });

  it('never even asks for an address off the allowlist', async () => {
    globalThis.fetch = vi.fn();
    await expect(downloadVerified({ url: 'https://example.com/file.bin', bytes: 1, sha256: 'x' })).rejects.toMatchObject({ code: 'host-not-allowed' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('rejects a redirect that lands on another host', async () => {
    const f = await spec('payload');
    globalThis.fetch = vi.fn(async () => fakeResponse(f.data, { url: 'https://cdn.attacker.example/payload' }));
    await expect(downloadVerified({ url: HOST, bytes: f.bytes, sha256: f.sha256 })).rejects.toMatchObject({ code: 'host-not-allowed' });
  });

  it('accepts a redirect to the allowed CDN', async () => {
    const f = await spec('payload');
    globalThis.fetch = vi.fn(async () => fakeResponse(f.data, { url: 'https://us.aws.cdn.hf.co/xet/abc' }));
    await expect(downloadVerified({ url: HOST, bytes: f.bytes, sha256: f.sha256 })).resolves.toBeInstanceOf(ArrayBuffer);
  });

  it('reports server errors and being offline plainly', async () => {
    globalThis.fetch = vi.fn(async () => fakeResponse(enc(''), { ok: false, status: 503 }));
    await expect(downloadVerified({ url: HOST, bytes: 1, sha256: 'x' })).rejects.toMatchObject({ code: 'http', detail: 503 });
    globalThis.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    await expect(downloadVerified({ url: HOST, bytes: 1, sha256: 'x' })).rejects.toMatchObject({ code: 'offline' });
  });

  it('stops when cancelled', async () => {
    const controller = new AbortController();
    globalThis.fetch = vi.fn(async (_url, init) => {
      controller.abort();
      if (init.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      return fakeResponse(enc('x'));
    });
    await expect(downloadVerified({ url: HOST, bytes: 1, sha256: 'x', signal: controller.signal })).rejects.toBeInstanceOf(NetworkError);
    await expect(downloadVerified({ url: HOST, bytes: 1, sha256: 'x', signal: controller.signal })).rejects.toMatchObject({ code: 'aborted' });
  });

  it('sends no cookies and no referrer', async () => {
    const f = await spec('x');
    globalThis.fetch = vi.fn(async () => fakeResponse(f.data));
    await downloadVerified({ url: HOST, bytes: f.bytes, sha256: f.sha256 });
    expect(globalThis.fetch.mock.calls[0][1]).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
  });
});
