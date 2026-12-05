// SPDX-License-Identifier: GPL-3.0-or-later
// Storage for the Natural voice files (spec 2.7). Every file is verified before it is stored; a
// verification record (size and SHA-256) is kept with each file and checked on every load, and
// the file is re-hashed if the record is missing or inconsistent. Nothing unverified is ever
// handed to the voice engine.
//
// Large files are stored in parts: the browser's Cache API refuses a single 325 MB entry
// ("Unexpected internal error", measured in a real browser) though it accepts 92 MB. The record
// entry is written last, so a download that is interrupted part-way counts as missing.
import { PIPER, piperFiles } from '../constants.js';
import { downloadVerified, sha256Hex, NetworkError } from '../shared/network.js';

/** The address a file is downloaded from, and also its key in the store. */
export const fileUrl = (path) => `${PIPER.BASE_URL}/${PIPER.MODEL_ID}/resolve/${PIPER.COMMIT}/${path}`;
export const piperFileUrl = fileUrl;

const PART_BYTES = 32 * 1024 * 1024;

/**
 * @param {readonly {path: string, bytes: number, sha256: string}[]} files
 * @param {{cacheName?: string, partBytes?: number, fileUrl?: (path: string) => string}} [opts]
 */
export function createModelStore(files, { cacheName = PIPER.CACHE_NAME, partBytes = PART_BYTES, fileUrl: urlOf = fileUrl } = {}) {
  // A query string, not a #fragment: the Cache API drops fragments from its keys.
  const partUrl = (path, i) => `${urlOf(path)}?part=${i}`;
  const totalBytes = files.reduce((n, f) => n + f.bytes, 0);
  const fileByPath = new Map(files.map((f) => [f.path, f]));
  const open = () => caches.open(cacheName);

  const recordHeaders = (file, parts) => ({
    'content-type': 'application/octet-stream',
    'x-record-bytes': String(file.bytes),
    'x-record-sha256': file.sha256,
    'x-parts': String(parts),
  });

  async function remove(cache, file) {
    const hit = await cache.match(urlOf(file.path));
    const parts = Number(hit?.headers.get('x-parts') ?? 0);
    for (let i = 0; i < parts; i++) await cache.delete(partUrl(file.path, i));
    await cache.delete(urlOf(file.path));
  }

  async function put(cache, file, buffer) {
    await remove(cache, file);
    if (buffer.byteLength <= partBytes) {
      await cache.put(urlOf(file.path), new Response(buffer, { headers: recordHeaders(file, 0) }));
      return;
    }
    const parts = Math.ceil(buffer.byteLength / partBytes);
    for (let i = 0; i < parts; i++) {
      await cache.put(partUrl(file.path, i), new Response(new Uint8Array(buffer, i * partBytes, Math.min(partBytes, buffer.byteLength - i * partBytes))));
    }
    // The record goes in last: until it exists, the file counts as missing.
    await cache.put(urlOf(file.path), new Response(new Uint8Array(0), { headers: recordHeaders(file, parts) }));
  }

  /** Stored bytes of a file as a Blob (parts joined), or null. */
  async function stored(cache, file) {
    const hit = await cache.match(urlOf(file.path));
    if (!hit) return null;
    const parts = Number(hit.headers.get('x-parts') ?? 0);
    if (parts === 0) return hit.blob();
    const blobs = [];
    for (let i = 0; i < parts; i++) {
      const p = await cache.match(partUrl(file.path, i));
      if (!p) return null;
      blobs.push(await p.blob());
    }
    return new Blob(blobs);
  }

  async function verifiedStatus(cache, file) {
    const hit = await cache.match(urlOf(file.path));
    if (!hit) return 'missing';
    const parts = Number(hit.headers.get('x-parts') ?? 0);
    const recordOk = Number(hit.headers.get('x-record-bytes')) === file.bytes && hit.headers.get('x-record-sha256') === file.sha256;
    if (recordOk) {
      // The record says it is good; make sure every part it names is still there and the right
      // size. (A same-size change to a stored part is storage corruption, outside what a record can
      // detect; the library's own load would reject a damaged model.)
      let complete = true;
      for (let i = 0; i < parts && complete; i++) {
        const p = await cache.match(partUrl(file.path, i));
        complete = Boolean(p) && (await p.blob()).size === Math.min(partBytes, file.bytes - i * partBytes);
      }
      if (complete) return 'ok';
    }
    // Record missing, inconsistent or parts gone: re-hash what is stored rather than trust it.
    const blob = await stored(cache, file);
    if (blob && blob.size === file.bytes) {
      const buf = await blob.arrayBuffer();
      if ((await sha256Hex(buf)) === file.sha256) {
        await put(cache, file, buf);
        return 'ok';
      }
    }
    await remove(cache, file);
    return 'missing';
  }

  /** @returns {Promise<{state: 'missing'|'partial'|'ready', haveBytes: number, totalBytes: number, missing: string[]}>} */
  async function status() {
    if (typeof caches === 'undefined') return { state: 'missing', haveBytes: 0, totalBytes, missing: files.map((f) => f.path) };
    const cache = await open();
    let have = 0;
    const missing = [];
    for (const f of files) {
      if ((await verifiedStatus(cache, f)) === 'ok') have += f.bytes;
      else missing.push(f.path);
    }
    return { state: missing.length === 0 ? 'ready' : have === 0 ? 'missing' : 'partial', haveBytes: have, totalBytes, missing };
  }

  /** Is there room? Checked before downloading so the person is told plainly (spec 2.7). */
  async function hasRoom(neededBytes) {
    try {
      const { quota, usage } = await navigator.storage.estimate();
      if (quota === undefined || usage === undefined) return true; // cannot tell; let the write decide
      return quota - usage > neededBytes * 1.5;
    } catch {
      return true;
    }
  }

  /**
   * Downloads whatever is missing. Resumable at file granularity: a completed file is kept, an
   * interrupted one starts again. Progress is overall, 0 to 1.
   * @param {{onProgress?: (fraction: number) => void, signal?: AbortSignal}} [o]
   */
  async function download({ onProgress, signal } = {}) {
    const cache = await open();
    const st = await status();
    const todo = files.filter((f) => st.missing.includes(f.path));
    const needed = todo.reduce((n, f) => n + f.bytes, 0);
    if (!(await hasRoom(needed))) throw new NetworkError('storage-full');
    let done = st.haveBytes;
    onProgress?.(done / totalBytes);
    for (const f of todo) {
      const buf = await downloadVerified({
        url: urlOf(f.path), bytes: f.bytes, sha256: f.sha256, signal,
        onProgress: (received) => onProgress?.((done + received) / totalBytes),
      });
      try {
        await put(cache, f, buf);
      } catch (e) {
        // A write that fails is a storage problem, never "offline".
        await remove(cache, f).catch(() => {});
        throw new NetworkError(e?.name === 'QuotaExceededError' ? 'storage-full' : 'store-failed', e?.message);
      }
      done += f.bytes;
      onProgress?.(done / totalBytes);
    }
    // Ask the browser not to evict the voice under storage pressure. A refusal is fine.
    try { await navigator.storage.persist?.(); } catch { /* optional */ }
  }

  async function readFile(path) {
    const f = fileByPath.get(path);
    if (!f) throw new Error('unknown-file');
    const cache = await open();
    if ((await verifiedStatus(cache, f)) !== 'ok') throw new Error('voice-missing');
    return (await stored(cache, f)).arrayBuffer();
  }

  async function removeAll() {
    if (typeof caches === 'undefined') return;
    await caches.delete(cacheName);
  }

  return { status, hasRoom, download, readFile, removeAll };
}

// One store per voice, all in one cache, so each voice is downloaded, verified and removed on its own.
const stores = {};
export const piperStoreFor = (voiceId) => (stores[voiceId] ??= createModelStore(piperFiles(voiceId), { cacheName: PIPER.CACHE_NAME, fileUrl }));
