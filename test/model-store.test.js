import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createModelStore, fileUrl } from '../src/engines/model-store.js';
import { sha256Hex } from '../src/shared/network.js';

const enc = (s) => new TextEncoder().encode(s);

/** A small in-memory CacheStorage, enough for the store. */
function fakeCaches() {
  const stores = new Map();
  return {
    stores,
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const m = stores.get(name);
      // Like the real Cache API, ignore the #fragment of an address.
      const norm = (key) => { const u = new URL(typeof key === 'string' ? key : key.url); u.hash = ''; return u.href; };
      return {
        async match(key) { const r = m.get(norm(key)); return r ? r.clone() : undefined; },
        async put(key, res) { m.set(norm(key), res.clone()); },
        async delete(key) { return m.delete(norm(key)); },
      };
    },
    async delete(name) { return stores.delete(name); },
  };
}

async function makeFiles() {
  const contents = { 'config.json': '{"a":1}', 'tokenizer.json': 'tok', 'onnx/model_quantized.onnx': 'MODEL-BYTES-'.repeat(20), 'voices/af_heart.bin': 'voice' };
  const files = [];
  for (const [path, text] of Object.entries(contents)) {
    const bytes = enc(text);
    files.push({ path, bytes: bytes.length, sha256: await sha256Hex(bytes.buffer), data: bytes });
  }
  return files;
}

const realFetch = globalThis.fetch;
const realCaches = globalThis.caches;
let files, store, cacheStore, served;

beforeEach(async () => {
  files = await makeFiles();
  cacheStore = fakeCaches();
  globalThis.caches = cacheStore;
  store = createModelStore(files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })), { cacheName: 'test-voice' });
  served = new Map(files.map((f) => [fileUrl(f.path), f.data]));
  globalThis.fetch = vi.fn(async (url) => {
    const data = served.get(url);
    if (!data) return { ok: false, status: 404, url, body: null };
    let sent = false;
    return { ok: true, status: 200, url, body: new ReadableStream({ pull(c) { if (sent) return c.close(); sent = true; c.enqueue(data); } }) };
  });
  Object.defineProperty(globalThis, 'navigator', { value: { storage: { estimate: async () => ({ quota: 1e9, usage: 0 }), persist: vi.fn(async () => true) } }, configurable: true });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  globalThis.caches = realCaches;
});

const putRaw = async (path, bytes, headers = {}) => {
  const cache = await cacheStore.open('test-voice');
  await cache.put(fileUrl(path), new Response(bytes, { headers }));
};

describe('model store', () => {
  it('starts missing and becomes ready after a download, with progress to 1', async () => {
    expect((await store.status()).state).toBe('missing');
    const seen = [];
    await store.download({ onProgress: (f) => seen.push(f) });
    expect((await store.status()).state).toBe('ready');
    expect(seen.at(-1)).toBe(1);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });

  it('asks the browser to keep the files after a download', async () => {
    await store.download();
    expect(globalThis.navigator.storage.persist).toHaveBeenCalled();
  });

  it('returns exactly the stored bytes', async () => {
    await store.download();
    expect(new TextDecoder().decode(await store.readFile('config.json'))).toBe('{"a":1}');
  });

  it('keeps finished files and downloads only what is missing after an interruption', async () => {
    await store.download();
    const cache = await cacheStore.open('test-voice');
    await cache.delete(fileUrl('voices/af_heart.bin'));
    expect((await store.status()).state).toBe('partial');
    globalThis.fetch.mockClear();
    await store.download();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch.mock.calls[0][0]).toBe(fileUrl('voices/af_heart.bin'));
    expect((await store.status()).state).toBe('ready');
  });

  it('stores nothing from a download that fails verification', async () => {
    served.set(fileUrl('tokenizer.json'), enc('xyz')); // right length, wrong content
    await expect(store.download()).rejects.toMatchObject({ code: 'hash-mismatch' });
    const cache = await cacheStore.open('test-voice');
    expect(await cache.match(fileUrl('tokenizer.json'))).toBeUndefined();
  });

  it('re-hashes a stored file whose record is missing, and keeps it if it is genuine', async () => {
    const f = files[0];
    await putRaw(f.path, f.data); // no record headers
    const cache = await cacheStore.open('test-voice');
    expect((await store.status()).missing).not.toContain(f.path);
    expect((await cache.match(fileUrl(f.path))).headers.get('x-record-sha256')).toBe(f.sha256);
  });

  it('deletes a stored file whose bytes were altered, and never serves it', async () => {
    const f = files[0];
    await putRaw(f.path, enc('tampered'), { 'x-record-bytes': String(f.bytes), 'x-record-sha256': 'deadbeef' });
    expect((await store.status()).missing).toContain(f.path);
    await expect(store.readFile(f.path)).rejects.toThrow('voice-missing');
    const cache = await cacheStore.open('test-voice');
    expect(await cache.match(fileUrl(f.path))).toBeUndefined();
  });

  it('tells the person when there is not enough space, before downloading', async () => {
    globalThis.navigator.storage.estimate = async () => ({ quota: 100, usage: 90 });
    await expect(store.download()).rejects.toMatchObject({ code: 'storage-full' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('refuses to read a file it was not told about', async () => {
    await store.download();
    await expect(store.readFile('../secret')).rejects.toThrow('unknown-file');
  });

  it('removes everything', async () => {
    await store.download();
    await store.removeAll();
    expect((await store.status()).state).toBe('missing');
  });
});

describe('storing large files in parts', () => {
  let big;
  beforeEach(async () => {
    big = createModelStore(files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })), { cacheName: 'test-parts', partBytes: 64 });
  });

  it('splits a file bigger than a part, and reads it back byte for byte', async () => {
    await big.download();
    const cache = await cacheStore.open('test-parts');
    const model = files.find((f) => f.path.endsWith('.onnx'));
    const record = await cache.match(fileUrl(model.path));
    expect(Number(record.headers.get('x-parts'))).toBe(Math.ceil(model.bytes / 64));
    expect(await cache.match(fileUrl(model.path) + '?part=0')).toBeDefined();
    expect(new Uint8Array(await big.readFile(model.path))).toEqual(model.data);
    expect((await big.status()).state).toBe('ready');
  });

  it('counts an interrupted write as missing: parts without their record are not a file', async () => {
    const cache = await cacheStore.open('test-parts');
    const model = files.find((f) => f.path.endsWith('.onnx'));
    await cache.put(fileUrl(model.path) + '?part=0', new Response(model.data.slice(0, 64)));
    expect((await big.status()).missing).toContain(model.path);
  });

  it('notices a part that has gone missing and does not serve a partial file', async () => {
    await big.download();
    const cache = await cacheStore.open('test-parts');
    const model = files.find((f) => f.path.endsWith('.onnx'));
    await cache.delete(fileUrl(model.path) + '?part=1');
    expect((await big.status()).missing).toContain(model.path);
    await expect(big.readFile(model.path)).rejects.toThrow('voice-missing');
  });

  it('notices a part that was replaced by one of the wrong size, and does not serve it', async () => {
    await big.download();
    const cache = await cacheStore.open('test-parts');
    const model = files.find((f) => f.path.endsWith('.onnx'));
    await cache.put(fileUrl(model.path) + '?part=1', new Response(new Uint8Array(10).fill(7)));
    expect((await big.status()).missing).toContain(model.path);
    await expect(big.readFile(model.path)).rejects.toThrow('voice-missing');
  });

  it('reports a storage failure as a storage problem, not as being offline', async () => {
    const cache = await cacheStore.open('test-parts');
    const original = cache.put;
    const failing = { ...cache, put: async () => { throw Object.assign(new Error('full'), { name: 'QuotaExceededError', code: 22 }); }, match: cache.match, delete: cache.delete };
    globalThis.caches = { open: async () => failing, delete: async () => true };
    await expect(big.download()).rejects.toMatchObject({ code: 'storage-full' });
    void original;
  });
});
