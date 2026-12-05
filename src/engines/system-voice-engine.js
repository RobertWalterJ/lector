// SPDX-License-Identifier: GPL-3.0-or-later
// System voices through the Web Speech API. Only voices with localService = true are used,
// because some Chrome voices send text to Google's servers (spec 2.8).
import { CHUNK, ENGINES } from '../constants.js';
import { CANCELED } from './speech-engine.js';

export class SystemVoiceEngine {
  id = ENGINES.SYSTEM;
  label = 'Basic voice';
  kind = 'direct';
  maxInputUnits = CHUNK.SYSTEM_MAX_CHARS;
  countUnits = (s) => s.length;

  #synth;
  #current = null;
  #voices = null;

  constructor(synth = globalThis.speechSynthesis) {
    this.#synth = synth;
  }

  get available() {
    return Boolean(this.#synth);
  }

  /** Local voices only. Waits briefly for Chrome to populate the list. */
  async voices() {
    if (!this.#synth) return [];
    if (this.#voices?.length) return this.#voices;
    let list = this.#synth.getVoices();
    if (!list.length) {
      await new Promise((resolve) => {
        const done = () => {
          this.#synth.removeEventListener?.('voiceschanged', done);
          resolve();
        };
        this.#synth.addEventListener?.('voiceschanged', done);
        setTimeout(done, 1500);
      });
      list = this.#synth.getVoices();
    }
    this.#voices = list
      .filter((v) => v.localService)
      .map((v) => ({ uri: v.voiceURI, name: v.name, lang: v.lang, isDefault: v.default }));
    return this.#voices;
  }

  /** Picks a stored voice if still present, else the best local voice for the browser language. */
  async pickVoice(preferredURI) {
    const all = await this.voices();
    if (!all.length) return null;
    const exact = all.find((v) => v.uri === preferredURI);
    if (exact) return exact;
    const lang = (globalThis.navigator?.language ?? 'en').toLowerCase();
    const base = lang.split('-')[0];
    return (
      all.find((v) => v.lang.toLowerCase() === lang && v.isDefault) ??
      all.find((v) => v.lang.toLowerCase() === lang) ??
      all.find((v) => v.lang.toLowerCase().startsWith(base) && v.isDefault) ??
      all.find((v) => v.lang.toLowerCase().startsWith(base)) ??
      all.find((v) => v.isDefault) ??
      all[0]
    );
  }

  speak(text, { voiceURI, rate, onStart, onBoundary }) {
    return new Promise((resolve, reject) => {
      const u = new SpeechSynthesisUtterance(text);
      const voice = this.#synth.getVoices().find((v) => v.voiceURI === voiceURI && v.localService);
      if (voice) {
        u.voice = voice;
        u.lang = voice.lang;
      }
      u.rate = rate;
      u.onstart = () => onStart?.();
      u.onboundary = (e) => {
        if (e.name === 'word' || e.name === undefined) onBoundary?.({ charIndex: e.charIndex, charLength: e.charLength ?? 0 });
      };
      u.onend = () => {
        if (this.#current === u) this.#current = null;
        resolve();
      };
      u.onerror = (e) => {
        if (this.#current === u) this.#current = null;
        const err = new Error(e.error === 'canceled' || e.error === 'interrupted' ? CANCELED : e.error || 'speech-error');
        reject(err);
      };
      this.#current = u;
      this.#synth.speak(u);
    });
  }

  pause() {
    this.#synth?.pause();
  }
  resume() {
    this.#synth?.resume();
  }
  cancel() {
    this.#current = null;
    this.#synth?.cancel();
  }
}
