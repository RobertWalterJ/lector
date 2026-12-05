// SPDX-License-Identifier: GPL-3.0-or-later
// The one interface all speech goes through (spec 2.3), so engines can be swapped without
// touching the reader.
//
// There are two kinds of engine:
//   'direct'  the browser plays the audio itself (system voices). The engine implements
//             speak / pause / resume / cancel and reports progress through boundary callbacks.
//   'pcm'     the engine returns samples (Natural voice, Phase 2). It implements
//             load / unload / synthesize and the playback controller plays the audio.
// The playback controller hides this difference from the reader.

/**
 * @typedef {Object} SpeechEngine
 * @property {string} id
 * @property {string} label
 * @property {'direct' | 'pcm'} kind
 * @property {number} maxInputUnits            limit per chunk, in the engine's units
 * @property {(text: string) => number} countUnits
 * @property {() => Promise<{uri: string, name: string, lang: string}[]>} voices
 *
 * Direct engines:
 * @property {(text: string, opts: SpeakOptions) => Promise<void>} [speak]   resolves at the end, rejects with Error('canceled') if cancelled
 * @property {() => void} [pause]
 * @property {() => void} [resume]
 * @property {() => void} [cancel]
 *
 * PCM engines (Phase 2):
 * @property {(onProgress: (fraction: number) => void) => Promise<void>} [load]
 * @property {() => void} [unload]
 * @property {(text: string, opts: {voice: string, speed: number}) => Promise<{pcm: Float32Array, sampleRate: number, wordTimings?: {wordIndex: number, startSec: number, endSec: number}[]}>} [synthesize]
 *
 * @typedef {Object} SpeakOptions
 * @property {string} voiceURI
 * @property {number} rate
 * @property {() => void} [onStart]
 * @property {(e: {charIndex: number, charLength: number}) => void} [onBoundary]
 */

export const CANCELED = 'canceled';
