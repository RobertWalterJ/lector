// SPDX-License-Identifier: GPL-3.0-or-later
// Export and sharing: audio files, quote cards and quote videos, made on the phone by the native
// `Exporter` plugin (mobile/android/.../ExporterPlugin.java). This file is the web side: pure helpers
// (validation, word timings, text fitting, limits, plain-words errors) plus a thin wrapper around the
// plugin. Nothing here touches the network, and the plugin keeps every file in the app's cache.

export const TEMPLATES = Object.freeze(['lamp', 'ink', 'night', 'paper']);
export const ASPECTS = Object.freeze(['square', 'story', 'wide']);
export const ASPECT_SIZES = Object.freeze({
  square: Object.freeze({ width: 1080, height: 1080 }),
  story: Object.freeze({ width: 1080, height: 1920 }),
  wide: Object.freeze({ width: 1920, height: 1080 }),
});
/** Cards and videos carry up to about 90 seconds of audio. Audio files have no limit. */
export const MAX_CLIP_MS = 90_000;
export const MAX_QUOTE_WORDS = 60;
/** About how fast the system voice speaks at rate 1, in characters per second (spaces included). */
const CHARS_PER_SECOND = 15;

/** Width and height in pixels for an aspect name; unknown names fall back to square. */
export function aspectSize(aspect) {
  return ASPECT_SIZES[aspect] ?? ASPECT_SIZES.square;
}

/** Button label for an aspect. */
export function aspectLabel(aspect) {
  return { square: 'Square', story: 'Story', wide: 'Wide' }[aspect] ?? 'Square';
}

// ---------------------------------------------------------------------------------------------
// Words, timings and limits

const QUOTE_ONLY = /^["“”‘’'«»]+$/;

/** Whitespace-separated words, dropping tokens that are only quotation marks (the card draws its own). */
export function splitWords(text) {
  return String(text ?? '').split(/\s+/).filter((w) => w && !QUOTE_ONLY.test(w));
}

/** Rough speaking time in ms for some text at a given rate; for deciding what fits before anything is spoken. */
export function estimateSpeechMs(text, rate = 1) {
  const r = Number.isFinite(rate) && rate > 0 ? rate : 1;
  return Math.round((String(text ?? '').trim().length / CHARS_PER_SECOND / r) * 1000);
}

/**
 * How many of the leading sentences fit in limitMs. `sentences` are strings or {text}. Uses real timings
 * ([{startMs, endMs}], as returned by audio()) when given, otherwise the speaking-time estimate.
 * Always keeps at least one sentence.
 */
export function sentencesWithinLimit(sentences, { timings, rate = 1, limitMs = MAX_CLIP_MS } = {}) {
  const n = sentences.length;
  if (n === 0) return 0;
  if (timings?.length) {
    const t0 = timings[0].startMs ?? 0;
    let k = 0;
    while (k < Math.min(n, timings.length) && (timings[k].endMs ?? 0) - t0 <= limitMs) k++;
    return Math.max(1, k);
  }
  let total = 0;
  let k = 0;
  for (; k < n; k++) {
    const text = typeof sentences[k] === 'string' ? sentences[k] : sentences[k]?.text;
    total += estimateSpeechMs(text, rate) + 220;
    if (total > limitMs) break;
  }
  return Math.max(1, k);
}

/**
 * Per-word timings from per-sentence timings. Each sentence's time is shared between its words by length
 * (plus one for the gap), the same rule the native reader uses. Times are relative to the start of the
 * first sentence given, which is where the clip's audio starts. `sentences` are strings or {text};
 * `timings` are [{startMs, endMs}] in the same order. Returns [{text, startMs, endMs}].
 */
export function estimateWordTimings(sentences, timings) {
  const out = [];
  const t0 = timings?.[0]?.startMs ?? 0;
  const n = Math.min(sentences.length, timings?.length ?? 0);
  for (let i = 0; i < n; i++) {
    const text = typeof sentences[i] === 'string' ? sentences[i] : (sentences[i]?.text ?? '');
    const words = splitWords(text);
    if (!words.length) continue;
    const start = (timings[i].startMs ?? 0) - t0;
    const end = Math.max(start, (timings[i].endMs ?? 0) - t0);
    const weight = words.reduce((a, w) => a + w.length + 1, 0);
    let acc = 0;
    for (const w of words) {
      const s = start + Math.round(((end - start) * acc) / weight);
      acc += w.length + 1;
      const e = start + Math.round(((end - start) * acc) / weight);
      out.push({ text: w, startMs: s, endMs: e });
    }
  }
  return out;
}

/**
 * Keeps whole words only: at most maxWords, with `truncated` set when words were dropped. The card
 * itself adds the ellipsis and fits what is left to the page, so this is the cap, not the final text.
 */
export function limitQuote(text, maxWords = MAX_QUOTE_WORDS) {
  const words = splitWords(text);
  const truncated = words.length > maxWords;
  const kept = truncated ? words.slice(0, maxWords) : words;
  return { text: kept.join(' '), words: kept, truncated };
}

// ---------------------------------------------------------------------------------------------
// Card layout numbers. These mirror CardRenderer.geometry() and fit() on the Android side (all sizes in
// pixels of the finished image) so a live preview can pick about the same text size without drawing.

const MARGINS = {
  square: { mx: 120, mt: 120, mb: 100, max: 76 },
  story: { mx: 110, mt: 280, mb: 300, max: 80 },
  wide: { mx: 250, mt: 100, mb: 100, max: 68 },
};
const MIN_FONT = 30;
const LINE_HEIGHT = 1.3;
const AVG_CHAR_EM = 0.52; // Atkinson Hyperlegible Next, mixed prose

/** Where the quote may go: {textWidth, textHeight, maxFont, minFont, ruleY, left}. */
export function cardLayout(aspect, { title = '', author = '', source = '', page = '' } = {}) {
  const a = ASPECTS.includes(aspect) ? aspect : 'square';
  const { width, height } = ASPECT_SIZES[a];
  const m = MARGINS[a];
  const second = author || source || page;
  const hasFooter = Boolean(title || author || source || page);
  const footBase = height - m.mb;
  const ruleY = footBase - (hasFooter ? (title && second ? 118 : 78) : 70);
  return {
    left: m.mx,
    textWidth: width - 2 * m.mx,
    textHeight: ruleY - 78 - m.mt,
    maxFont: m.max,
    minFont: MIN_FONT,
    ruleY,
  };
}

/** How many lines a list of words takes at a font size, wrapping greedily on the average character width. */
function linesFor(words, fontPx, widthPx) {
  const cw = fontPx * AVG_CHAR_EM;
  let lines = 1;
  let used = 0;
  for (const w of words) {
    const need = w.length * cw;
    if (used === 0) used = need;
    else if (used + cw + need <= widthPx) used += cw + need;
    else { lines++; used = need; }
  }
  return lines;
}

/**
 * Guesses what the card will do with a quote: the largest font that fits (shrinking in steps of 2 px),
 * then, if even the smallest does not fit, whole words are dropped (85% at a time, never fewer than 6).
 * Returns {fontPx, lines, words, truncated}. The native side measures for real; this is for previews.
 */
export function fitQuote(text, aspect = 'square', footer = {}) {
  const layout = cardLayout(aspect, footer);
  let { words } = limitQuote(text);
  const total = splitWords(text).length;
  let n = words.length;
  for (;;) {
    const w = words.slice(0, n);
    for (let size = layout.maxFont; ; size -= 2) {
      const s = Math.max(size, layout.minFont);
      const lines = linesFor(w, s, layout.textWidth);
      if (lines * s * LINE_HEIGHT <= layout.textHeight || s <= layout.minFont) {
        if (lines * s * LINE_HEIGHT <= layout.textHeight || n <= 6) return { fontPx: s, lines, words: w, truncated: n < total };
        break;
      }
    }
    n = Math.max(6, Math.floor(n * 0.85));
  }
}

// ---------------------------------------------------------------------------------------------
// Specs

/**
 * Checks a card or video spec and returns a clean copy for the plugin: {ok, errors, spec}.
 * Unknown templates or aspects are errors; the quote is capped at 60 whole words; words are trimmed
 * to match, so the plugin's word count lines up with what is drawn.
 */
export function validateSpec(input, { forVideo = false } = {}) {
  const errors = [];
  const s = input ?? {};
  const template = s.template ?? 'lamp';
  const aspect = s.aspect ?? 'square';
  if (!TEMPLATES.includes(template)) errors.push(`Unknown template "${template}".`);
  if (!ASPECTS.includes(aspect)) errors.push(`Unknown size "${aspect}".`);
  const q = limitQuote(s.quote);
  if (!q.words.length) errors.push('There is no quote to draw.');
  const spec = { template, aspect, quote: q.text, title: str(s.title) };
  const author = str(s.author);
  const source = str(s.source);
  if (author) spec.author = author;
  if (source) spec.source = source;
  if (s.page !== undefined && s.page !== null && String(s.page).trim() !== '') spec.page = String(s.page).trim();
  if (Array.isArray(s.words) && s.words.length) {
    const words = s.words.slice(0, q.words.length).map((w) => ({
      text: String(w?.text ?? ''),
      startMs: Math.max(0, Math.round(Number(w?.startMs) || 0)),
      endMs: Math.max(0, Math.round(Number(w?.endMs) || 0)),
    }));
    for (let i = 1; i < words.length; i++) if (words[i].startMs < words[i - 1].startMs) errors.push('Word times must not go backwards.');
    for (const w of words) if (w.endMs < w.startMs) w.endMs = w.startMs;
    spec.words = words;
    const last = words[words.length - 1];
    if (forVideo && last && last.endMs > MAX_CLIP_MS + 5000) errors.push('That is longer than 90 seconds.');
  } else if (forVideo) {
    // Allowed: the plugin spreads the clip over the words by length.
  }
  return { ok: errors.length === 0, errors, spec, truncated: q.truncated };
}

function str(v) {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * Builds a ready spec from a selected passage: the quote text is the sentences joined, the words carry
 * estimated timings (when `timings` from audio() are given), and the quote is capped at 60 words.
 */
export function buildSpec({ sentences, timings, template = 'lamp', aspect = 'square', title = '', author = '', source = '', page } = {}) {
  const texts = (sentences ?? []).map((s) => (typeof s === 'string' ? s : (s?.text ?? '')));
  const quote = texts.join(' ');
  const words = timings?.length ? estimateWordTimings(texts, timings) : undefined;
  return validateSpec({ template, aspect, quote, title, author, source, page, words }, { forVideo: Boolean(words) });
}

/** Chapters for audio(): sorted by sentence, one per sentence, inside the range, with a plain default title. */
export function normalizeChapters(chapters, sentenceCount) {
  const seen = new Set();
  const out = [];
  for (const c of [...(chapters ?? [])].sort((a, b) => (a?.sentence ?? 0) - (b?.sentence ?? 0))) {
    const sentence = Math.floor(Number(c?.sentence));
    if (!Number.isFinite(sentence) || sentence < 0 || sentence >= sentenceCount || seen.has(sentence)) continue;
    seen.add(sentence);
    const title = String(c?.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    out.push({ sentence, title: title || `Chapter ${out.length + 1}` });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Plain words for errors, and the plugin wrapper

const COPY = {
  cancelled: 'Cancelled.',
  busy: 'Another export is still running. Wait for it to finish, or cancel it.',
  'too-long': 'Videos and cards are limited to about 90 seconds. Choose a shorter passage.',
  'not-installed': "That voice isn't downloaded yet. Download it in Voices, or choose another.",
  'no-voice': "The phone's voice engine didn't start. Check Text-to-speech in Android settings.",
  'tts-failed': 'The voice could not read that passage. Try another voice.',
  'tts-timeout': 'The voice took too long. Try again, or choose another voice.',
  'bad-spec': 'Something was missing from that export. Check the passage and try again.',
  'bad-audio': "That audio file couldn't be read.",
  'bad-path': "That file isn't one Lector made, so it wasn't shared.",
  failed: "The export didn't finish. Try again in a bit.",
};

/** Plain words for an error from the native exporter. */
export function exportErrorCopy(e) {
  const code = typeof e === 'string' ? e : (e?.code ?? '');
  return COPY[code] ?? COPY.failed;
}

/** 0 to 1 for a progress event {done, total}. */
export function progressFraction(p) {
  const total = Number(p?.total);
  if (!(total > 0)) return 0;
  return Math.max(0, Math.min(1, Number(p?.done) / total));
}

/**
 * Wraps the native plugin. `plugin` is registerPlugin('Exporter') (or a fake in tests). Each long call
 * takes an optional onProgress(fraction, event); only events for that operation are passed on.
 */
export function createExporter(plugin) {
  async function withProgress(op, fn, onProgress) {
    let handle = null;
    if (onProgress && plugin?.addListener) {
      handle = await plugin.addListener('progress', (p) => {
        if (p?.op === op) onProgress(progressFraction(p), p);
      });
    }
    try {
      return await fn();
    } finally {
      try { await handle?.remove?.(); } catch { /* the listener is already gone */ }
    }
  }

  const api = {
    get supported() { return Boolean(plugin); },

    /** sentences: [{text}] (spoken text); chapters: [{title, sentence}]. Resolves {path, durationMs, timings, chaptersWritten, chapterCount}. */
    async audio({ sentences, voiceId = '', rate = 1, lang = '', title = 'audio', chapters, onProgress } = {}) {
      const list = (sentences ?? []).map((s) => ({ text: typeof s === 'string' ? s : (s?.text ?? '') }));
      if (!list.some((s) => s.text.trim())) throw Object.assign(new Error(COPY['bad-spec']), { code: 'bad-spec' });
      const call = { sentences: list, voiceId, rate, lang, title };
      const ch = normalizeChapters(chapters, list.length);
      if (ch.length) call.chapters = ch;
      return withProgress('audio', () => plugin.audio(call), onProgress);
    },

    /** Resolves {path, width, height}. */
    async card(spec) {
      const v = validateSpec(spec);
      if (!v.ok) throw Object.assign(new Error(v.errors[0]), { code: 'bad-spec' });
      return plugin.card({ spec: v.spec });
    },

    /** Resolves {path, durationMs, width, height}. audioPath comes from audio(). */
    async video({ spec, audioPath, timings, onProgress } = {}) {
      const v = validateSpec(spec, { forVideo: true });
      if (!v.ok) throw Object.assign(new Error(v.errors[0]), { code: 'bad-spec' });
      if (!audioPath) throw Object.assign(new Error(COPY['bad-audio']), { code: 'bad-audio' });
      return withProgress('video', () => plugin.video({ spec: v.spec, audioPath, timings }), onProgress);
    },

    /** Opens the share sheet. paths are files made by this plugin; mime is optional (guessed from the files). */
    async share({ paths, mime, text, title } = {}) {
      const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
      if (!list.length && !text) throw Object.assign(new Error(COPY['bad-spec']), { code: 'bad-spec' });
      const call = { paths: list };
      if (mime) call.mime = mime;
      if (text) call.text = text;
      if (title) call.title = title;
      return plugin.share(call);
    },

    /**
     * Saves a small text file (the backup). Resolves {where: 'downloads'} once it is in the Downloads folder, or
     * {where: 'share'} when the share sheet was opened instead (older Android). Rejects if neither happened.
     */
    async saveFile({ name, text, mime = 'application/json' } = {}) {
      if (!name || !text) throw Object.assign(new Error(COPY['bad-spec']), { code: 'bad-spec' });
      const r = await plugin.saveFile({ name, text, mime });
      if (r?.saved) return { where: 'downloads', name: r.name ?? name };
      if (!r?.path) throw Object.assign(new Error(COPY.failed), { code: 'failed' });
      await plugin.share({ paths: [r.path], mime, title: 'Save your backup' });
      return { where: 'share', name };
    },

    /** Stops the export in progress (its promise rejects with code "cancelled"). */
    cancel: () => plugin.cancel(),

    /** Deletes finished exports from the app's cache. */
    clear: () => plugin.clear(),

    /**
     * A passage as a video in one call: reads the sentences aloud, then draws the clip. Trims to about
     * 90 seconds first. Resolves {videoPath, audioPath, durationMs, spec, sentencesUsed}.
     * onProgress(fraction, phase) with phase "audio" or "video"; audio counts for the first 40%.
     */
    async quoteVideo({ sentences, voiceId = '', rate = 1, lang = '', template, aspect, title, author, source, page, onProgress } = {}) {
      const keep = sentencesWithinLimit(sentences, { rate });
      const used = sentences.slice(0, keep);
      const a = await api.audio({ sentences: used, voiceId, rate, lang, title, onProgress: onProgress && ((f) => onProgress(f * 0.4, 'audio')) });
      if (a.durationMs > MAX_CLIP_MS + 5000) throw Object.assign(new Error(COPY['too-long']), { code: 'too-long' });
      const built = buildSpec({ sentences: used, timings: a.timings, template, aspect, title, author, source, page });
      if (!built.ok) throw Object.assign(new Error(built.errors[0]), { code: 'bad-spec' });
      const v = await api.video({ spec: built.spec, audioPath: a.path, timings: a.timings, onProgress: onProgress && ((f) => onProgress(0.4 + f * 0.6, 'video')) });
      return { videoPath: v.path, audioPath: a.path, durationMs: v.durationMs, spec: built.spec, sentencesUsed: keep };
    },
  };
  return api;
}
