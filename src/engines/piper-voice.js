// SPDX-License-Identifier: GPL-3.0-or-later
// The Natural voice as the interface sees it: is the chosen voice downloaded, is it downloading,
// and the engine and audio player that speak with it. Each voice is a separate download, so the
// state is always about the voice currently chosen.
import { PIPER, piperSizeMb } from '../constants.js';
import { piperStoreFor } from './model-store.js';
import { PiperEngine } from './piper-engine.js';
import { PcmPlayer } from '../playback/pcm-player.js';

/** Deletes the store of the first Natural voice (329 MB) from earlier versions, if this computer still has it. Best effort. */
let legacyChecked = false;
async function forgetLegacyStores() {
  if (legacyChecked || typeof caches === 'undefined') return;
  legacyChecked = true;
  try {
    for (const name of await caches.keys()) if (name.startsWith(PIPER.LEGACY_CACHE_PREFIX)) await caches.delete(name);
  } catch { /* nothing to clean up, or not allowed: harmless */ }
}

export class PiperVoice {
  /** @type {'unknown'|'missing'|'downloading'|'ready'|'error'} */
  state = 'unknown';
  progress = 0;
  /** @type {string|null} */
  error = null;
  /** The voice this object is about. */
  voiceId = PIPER.DEFAULT_VOICE;

  #listeners = new Set();
  #abort = null;
  #engine = null;
  #player = null;

  on(fn) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  #set(patch) {
    Object.assign(this, patch);
    for (const fn of this.#listeners) fn(this);
  }

  get #store() {
    return piperStoreFor(this.voiceId);
  }

  get sizeMb() {
    return piperSizeMb(this.voiceId);
  }

  /** Chooses which voice this is about. A different voice is a different model: stop the old one and look at what is stored. */
  setVoice(voiceId) {
    const id = PIPER.VOICES.some((v) => v.id === voiceId) ? voiceId : PIPER.DEFAULT_VOICE;
    if (id === this.voiceId) return;
    this.cancel();
    this.unload();
    this.#set({ voiceId: id, state: 'unknown', progress: 0, error: null });
    this.refresh();
  }

  async refresh() {
    if (this.state === 'downloading') return;
    forgetLegacyStores();
    const id = this.voiceId;
    try {
      const st = await this.#store.status();
      if (id !== this.voiceId) return;
      this.#set({ state: st.state === 'ready' ? 'ready' : 'missing', progress: st.state === 'ready' ? 1 : st.haveBytes / st.totalBytes, error: null });
    } catch {
      if (id === this.voiceId) this.#set({ state: 'missing', progress: 0 });
    }
  }

  async download() {
    if (this.state === 'downloading') return;
    const id = this.voiceId;
    this.#abort = new AbortController();
    this.#set({ state: 'downloading', progress: 0, error: null });
    try {
      await this.#store.download({ signal: this.#abort.signal, onProgress: (fraction) => id === this.voiceId && this.#set({ progress: fraction }) });
      if (id === this.voiceId) this.#set({ state: 'ready', progress: 1 });
    } catch (e) {
      const code = typeof e?.code === 'string' ? e.code : e?.name === 'QuotaExceededError' ? 'storage-full' : 'store-failed';
      if (id === this.voiceId) this.#set(code === 'aborted' ? { state: 'missing', progress: 0, error: null } : { state: 'error', error: code });
    } finally {
      this.#abort = null;
    }
  }

  cancel() {
    this.#abort?.abort();
  }

  /** Deletes the downloaded voice that is chosen now. */
  async remove() {
    this.unload();
    await this.#store.removeAll();
    this.#set({ state: 'missing', progress: 0, error: null });
  }

  /** The speech engine for the chosen voice, started on first use and never on panel open (spec 2.2). */
  async getEngine(onProgress) {
    this.#engine ??= new PiperEngine(this.voiceId);
    await this.#engine.load(onProgress);
    return this.#engine;
  }
  get engineIfLoaded() {
    return this.#engine?.loaded ? this.#engine : null;
  }
  get player() {
    this.#player ??= new PcmPlayer();
    return this.#player;
  }

  /** Speaks a short sample (the "Play sample" button). Resolves when it ends. */
  async sample(text, { speed = 1 } = {}) {
    const engine = await this.getEngine();
    this.player.cancel();
    const clip = await engine.synthesize(text, { voice: this.voiceId, speed });
    await this.player.play(clip.pcm, clip.sampleRate);
  }

  stopSample() {
    this.#player?.cancel();
    this.#engine?.cancelAll();
  }

  unload() {
    this.#engine?.unload();
    this.#engine = null;
    this.#player?.close();
    this.#player = null;
  }
}
