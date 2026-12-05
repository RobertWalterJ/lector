// SPDX-License-Identifier: GPL-3.0-or-later
// The Natural voice on the panel side (spec 2.3, "pcm" kind). It owns the speech worker, sends
// text, and receives audio. It never lets text be dropped: a piece the voice refuses as too long is
// split and spoken in parts, and the parts are joined back into one clip. One engine speaks with
// one voice, chosen when it starts, because each voice is a separate download.
import { PIPER } from '../constants.js';
import { splitToLimit } from '../playback/chunker.js';
import { CANCELED } from './speech-engine.js';

const GAP_SECONDS = 0.12; // between the parts of a split piece

export class PiperEngine {
  id = PIPER.ENGINE_ID;
  label = 'Natural voice';
  kind = 'pcm';
  maxInputUnits = PIPER.MAX_CHARS_HINT;
  countUnits = (s) => s.length;

  /** Set once the worker has loaded the voice: {threads, loadMs}. */
  info = null;
  /** Synthesis time divided by audio length for the latest piece. Above 1 means it cannot keep up. */
  lastRtf = null;

  #voice;
  #makeWorker;
  #worker = null;
  #loading = null;
  #pending = new Map();
  #next = 1;
  #onProgress = null;
  #rtf = [];
  #warmedUp = false;

  /** @param {string} voice  the voice id to load */
  constructor(voice = PIPER.DEFAULT_VOICE, makeWorker = () => new Worker(chrome.runtime.getURL('piper-worker.js'))) {
    this.#voice = voice;
    this.#makeWorker = makeWorker;
  }

  get voice() {
    return this.#voice;
  }

  get loaded() {
    return this.info !== null;
  }

  /**
   * Typical speed of the last few pieces: the median, so one odd reading does not mislead. The first
   * piece after loading is left out (it can include one-off setup), and three readings are needed
   * before it is worth acting on.
   */
  get averageRtf() {
    if (this.#rtf.length < 3) return null;
    const sorted = [...this.#rtf].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  /** @param {(fraction: number) => void} [onProgress] */
  load(onProgress) {
    this.#onProgress = onProgress ?? null;
    if (this.#loading) return this.#loading;
    this.#loading = new Promise((resolve, reject) => {
      const worker = this.#makeWorker();
      this.#worker = worker;
      worker.onmessage = ({ data }) => this.#handle(data, resolve, reject);
      worker.onerror = () => reject(new Error('load-failed'));
      worker.postMessage({ type: 'init', voice: this.#voice });
    }).catch((e) => {
      this.unload();
      throw e;
    });
    return this.#loading;
  }

  #handle(data, resolveLoad, rejectLoad) {
    switch (data.type) {
      case 'progress':
        this.#onProgress?.(data.fraction);
        break;
      case 'ready':
        this.info = { threads: data.threads, loadMs: data.loadMs };
        resolveLoad(this.info);
        break;
      case 'init-error':
        rejectLoad(new Error(data.code));
        break;
      case 'audio': {
        const job = this.#pending.get(data.id);
        this.#pending.delete(data.id);
        const seconds = data.pcm.length / data.sampleRate;
        if (seconds > 0.5) {
          this.lastRtf = data.ms / 1000 / seconds;
          if (this.#warmedUp) this.#rtf = [...this.#rtf.slice(-4), this.lastRtf];
          this.#warmedUp = true; // the first reading after loading is setup, not speed
        }
        job?.resolve({ pcm: data.pcm, sampleRate: data.sampleRate });
        break;
      }
      case 'error': {
        const job = this.#pending.get(data.id);
        this.#pending.delete(data.id);
        job?.reject(new Error(data.code));
        break;
      }
    }
  }

  #send(text, voice, speed) {
    return new Promise((resolve, reject) => {
      const id = this.#next++;
      this.#pending.set(id, { resolve, reject });
      this.#worker.postMessage({ type: 'synth', id, text, voice, speed });
    });
  }

  /**
   * @param {string} text
   * @param {{voice?: string, speed?: number}} [opts]
   * @returns {Promise<{pcm: Float32Array, sampleRate: number}>}
   */
  async synthesize(text, { voice = this.#voice, speed = 1 } = {}) {
    if (!this.loaded) await this.load();
    return this.#piece(text, voice, speed, 0);
  }

  async #piece(text, voice, speed, depth) {
    try {
      return await this.#send(text, voice, speed);
    } catch (e) {
      if (e.message !== 'too-long' || depth >= 6) throw e;
      // Too many sounds for the voice in one go: speak it in parts, never cut it short.
      const parts = splitToLimit(text, Math.max(20, Math.floor(text.length / 2)));
      if (parts.length < 2) throw e;
      const clips = [];
      for (const part of parts) clips.push(await this.#piece(part, voice, speed, depth + 1));
      return joinClips(clips);
    }
  }

  /** Drops anything waiting or running; pending requests reject as cancelled. */
  cancelAll() {
    const ids = [...this.#pending.keys()];
    if (ids.length) this.#worker?.postMessage({ type: 'cancel', ids });
    for (const [, job] of this.#pending) job.reject(new Error(CANCELED));
    this.#pending.clear();
  }

  unload() {
    this.cancelAll();
    this.#worker?.terminate();
    this.#worker = null;
    this.#loading = null;
    this.info = null;
    this.#warmedUp = false;
    this.#rtf = [];
  }

  async voices() {
    return PIPER.VOICES.map((v) => ({ uri: v.id, name: v.name, lang: 'en-GB', gender: v.gender }));
  }
}

function joinClips(clips) {
  const rate = clips[0].sampleRate;
  const gap = Math.round(rate * GAP_SECONDS);
  const total = clips.reduce((n, c) => n + c.pcm.length, 0) + gap * (clips.length - 1);
  const pcm = new Float32Array(total);
  let at = 0;
  clips.forEach((c, i) => {
    pcm.set(c.pcm, at);
    at += c.pcm.length + (i < clips.length - 1 ? gap : 0);
  });
  return { pcm, sampleRate: rate };
}
