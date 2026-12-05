// SPDX-License-Identifier: GPL-3.0-or-later
// The Basic voice on Android: the phone's own text-to-speech (Google Speech Services or Samsung),
// reached through @capacitor-community/text-to-speech, behind the shared SpeechEngine interface
// ('direct' kind, see src/engines/speech-engine.js). The Android WebView has no speechSynthesis.
//
// Word boundaries come from Android's onRangeStart (API 26+), so the word cursor works.
// Android has no pause: pause stops the voice and remembers the last word reached, and resume
// speaks again from that word. The promise returned by speak() stays pending across a pause.
// Only voices that work offline are offered (localService), as in the extension (spec 2.8).
import { CANCELED } from '../../../src/engines/speech-engine.js';

const RETRY_MS = 600; // the native engine takes a moment to start the first time

export class NativeTtsEngine {
  id = 'system';
  label = 'Basic voice';
  kind = 'direct';
  maxInputUnits = 3000; // Android's limit is 4000 characters per utterance
  countUnits = (s) => s.length;

  #tts;
  #all = null; // every voice, in the plugin's order (speak() takes an index into it)
  #job = null; // { text, offset, lastWord, voiceURI, rate, resolve, reject, token, paused, onBoundary }
  #token = 0;

  /** @param {object} tts  the TextToSpeech plugin (injected so tests can fake it) */
  constructor(tts) {
    this.#tts = tts;
    tts.addListener?.('onRangeStart', (e) => this.#onRange(e));
  }

  get available() {
    return Boolean(this.#tts);
  }

  async #allVoices() {
    if (this.#all) return this.#all;
    let list = [];
    for (let attempt = 0; attempt < 3 && !list.length; attempt++) {
      try {
        list = (await this.#tts.getSupportedVoices())?.voices ?? [];
      } catch {
        list = [];
      }
      if (!list.length) await new Promise((r) => setTimeout(r, RETRY_MS));
    }
    if (list.length) this.#all = list;
    return list;
  }

  /** Offline voices only, as {uri, name, lang, isDefault}. */
  async voices() {
    const all = await this.#allVoices();
    return all.filter((v) => v.localService).map((v) => ({ uri: v.voiceURI, name: v.name, lang: v.lang, isDefault: Boolean(v.default) }));
  }

  /** A stored voice if it is still there, else the best offline voice for the phone's language. */
  async pickVoice(preferredURI) {
    const list = await this.voices();
    if (!list.length) return null;
    const exact = list.find((v) => v.uri === preferredURI);
    if (exact) return exact;
    const lang = (globalThis.navigator?.language ?? 'en-CA').toLowerCase();
    const base = lang.split('-')[0];
    const norm = (l) => l.toLowerCase().replace('_', '-');
    return (
      list.find((v) => norm(v.lang) === lang && v.isDefault) ??
      list.find((v) => norm(v.lang) === lang) ??
      list.find((v) => norm(v.lang).startsWith(base) && v.isDefault) ??
      list.find((v) => norm(v.lang).startsWith(base)) ??
      list[0]
    );
  }

  speak(text, { voiceURI, rate, onStart, onBoundary }) {
    this.#abandon();
    return new Promise((resolve, reject) => {
      this.#job = { text, offset: 0, lastWord: 0, voiceURI, rate, resolve, reject, paused: false, onBoundary, token: 0 };
      onStart?.(); // the native voice needs no tap to start, so there is nothing to wait for
      this.#run();
    });
  }

  pause() {
    const job = this.#job;
    if (!job || job.paused) return;
    job.paused = true;
    job.token = ++this.#token; // whatever the current utterance reports from now on is ignored
    this.#tts.stop().catch(() => {});
  }

  resume() {
    const job = this.#job;
    if (!job || !job.paused) return;
    job.paused = false;
    job.offset = job.lastWord; // start again from the word that was being said
    this.#run();
  }

  cancel() {
    this.#abandon();
    this.#tts?.stop().catch(() => {});
  }

  #abandon() {
    const job = this.#job;
    this.#job = null;
    this.#token++;
    if (job) job.reject(new Error(CANCELED));
  }

  async #run() {
    const job = this.#job;
    if (!job) return;
    const token = ++this.#token;
    job.token = token;
    const all = await this.#allVoices();
    if (this.#job !== job || job.token !== token) return;
    const index = all.findIndex((v) => v.voiceURI === job.voiceURI);
    const voice = all[index];
    const options = {
      text: job.text.slice(job.offset),
      lang: voice?.lang?.replace('_', '-') || globalThis.navigator?.language || 'en-CA',
      rate: job.rate,
      pitch: 1,
      volume: 1,
      voice: index,
      queueStrategy: 0,
    };
    try {
      await this.#speakOnce(options);
      if (this.#job !== job || job.token !== token) return; // paused, cancelled or replaced
      this.#job = null;
      job.resolve();
    } catch (e) {
      if (this.#job !== job || job.token !== token) return;
      this.#job = null;
      job.reject(new Error(e?.message === 'Not yet initialized or not available on this device.' ? 'voice-unavailable' : 'speech-error'));
    }
  }

  async #speakOnce(options) {
    try {
      return await this.#tts.speak(options);
    } catch (e) {
      if (!/not yet initialized/i.test(e?.message ?? '')) throw e;
      await new Promise((r) => setTimeout(r, RETRY_MS));
      return this.#tts.speak(options);
    }
  }

  #onRange({ start }) {
    const job = this.#job;
    if (!job || job.paused || typeof start !== 'number') return;
    const charIndex = job.offset + start;
    job.lastWord = charIndex;
    job.onBoundary?.({ charIndex, charLength: 0 });
  }
}
