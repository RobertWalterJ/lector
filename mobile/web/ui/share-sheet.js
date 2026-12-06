// SPDX-License-Identifier: GPL-3.0-or-later
// Share a passage: pick the sentences, a look (lamp, ink, night, paper) and a size (square, story, wide),
// watch a live preview, then make a Card (picture), an Audio clip, a Video, or send the Text with its
// source. The pictures, sound and video are made on the phone by the Exporter plugin; main.js runs them.
import { h } from '../../../src/shared/dom.js';
import { MAX_CLIP_MS, MAX_QUOTE_WORDS, aspectLabel, aspectSize, ASPECTS, TEMPLATES, estimateSpeechMs, limitQuote, sentencesWithinLimit } from '../lib/exporter.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { segmented } from './controls.js';
import { PAGE_SWATCH } from './quick-sheet.js';
import { TEMPLATE_LABELS, TEMPLATE_LOOKS, creditLine, drawQuotePreview } from './quote-preview.js';

const LOOK_KEY = 'lector-share-look';

export function loadLook(storage = globalThis.localStorage) {
  try {
    const v = JSON.parse(storage.getItem(LOOK_KEY) ?? 'null');
    return { template: TEMPLATES.includes(v?.template) ? v.template : 'lamp', aspect: ASPECTS.includes(v?.aspect) ? v.aspect : 'square' };
  } catch {
    return { template: 'lamp', aspect: 'square' };
  }
}
function saveLook(look, storage = globalThis.localStorage) {
  try { storage.setItem(LOOK_KEY, JSON.stringify(look)); } catch { /* the look just is not remembered */ }
}

/** "About 14 seconds", "About 2 minutes". */
export function durationLabel(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 90) return `about ${s} ${s === 1 ? 'second' : 'seconds'}`;
  const m = Math.round(s / 60);
  return `about ${m} ${m === 1 ? 'minute' : 'minutes'}`;
}

/** The plain-text share: the quote, then where it comes from. */
export function textWithSource(text, { title = '', author = '', page = '' } = {}) {
  const from = [title, author].filter(Boolean).join(', ');
  const where = [from, page ? `p. ${page}` : ''].filter(Boolean).join(', ');
  return where ? `“${text}”\n\n${where}\nRead with Lector` : `“${text}”\nRead with Lector`;
}

/**
 * @param {{sentences: {text: string}[], start: number, end?: number, title: string, author?: string, source?: string,
 *   pageOf?: (i: number) => string, exportsOn: boolean, rate: number,
 *   onMake: (kind: 'card'|'audio'|'video'|'text', o: {start: number, end: number, template: string, aspect: string}) => void}} o
 */
export function openShareSheet(o) {
  const last = o.sentences.length - 1;
  let start = Math.max(0, Math.min(last, o.start));
  let end = Math.max(start, Math.min(last, o.end ?? o.start));
  const look = loadLook();
  const MAX_SENTENCES = 40;

  return openSheet({
    title: 'Share a passage',
    build(body, api) {
      const holder = h('div', { class: 'qp-holder' });
      const stage = h('div', { class: 'qp-stage' }, holder);
      const info = h('p', { class: 'view-note qp-info', attrs: { role: 'status', 'aria-live': 'polite' } });
      const textOf = () => o.sentences.slice(start, end + 1).map((s) => s.text).join(' ');
      const spec = () => ({ ...look, quote: textOf(), title: o.title, author: o.author ?? '', source: o.source ?? '', page: o.pageOf?.(start) ?? '' });

      function fitWidth() {
        const { width, height } = aspectSize(look.aspect);
        const room = Math.max(160, body.clientWidth || 320);
        const maxH = Math.max(180, Math.round(globalThis.innerHeight * 0.34));
        return Math.max(120, Math.min(room, Math.round(maxH * (width / height))));
      }
      function paint() {
        const q = textOf();
        const words = limitQuote(q);
        const clipN = sentencesWithinLimit(o.sentences.slice(start, end + 1), { rate: o.rate });
        const total = end - start + 1;
        const ms = estimateSpeechMs(q, o.rate);
        const parts = [`${total} ${total === 1 ? 'sentence' : 'sentences'}, ${durationLabel(ms)} to read.`];
        if (words.truncated) parts.push(`Cards show the first ${MAX_QUOTE_WORDS} words.`);
        if (clipN < total) parts.push(`Videos are limited to ${Math.round(MAX_CLIP_MS / 1000)} seconds, so a video would use the first ${clipN}.`);
        info.textContent = parts.join(' ');
        const w = fitWidth();
        stage.style.height = `${Math.round(w * (aspectSize(look.aspect).height / aspectSize(look.aspect).width))}px`;
        drawQuotePreview(holder, spec(), w);
        before.disabled = start <= 0 || total >= MAX_SENTENCES;
        dropFirst.disabled = total <= 1;
        dropLast.disabled = total <= 1;
        after.disabled = end >= last || total >= MAX_SENTENCES;
        count.textContent = `${total} ${total === 1 ? 'sentence' : 'sentences'}`;
      }

      const step = (label, text, ic, fn) => h('button', { class: 'btn btn-secondary step-btn', attrs: { type: 'button', 'aria-label': label }, on: { click: () => { fn(); paint(); } } }, icon(ic, 18), h('span', { text }));
      const before = step('Add the sentence before', 'One before', 'plus', () => { start = Math.max(0, start - 1); });
      const dropFirst = step('Drop the first sentence', 'Drop first', 'x', () => { start = Math.min(end, start + 1); });
      const dropLast = step('Drop the last sentence', 'Drop last', 'x', () => { end = Math.max(start, end - 1); });
      const after = step('Add the sentence after', 'One after', 'plus', () => { end = Math.min(last, end + 1); });
      const count = h('span', { class: 'step-count' });

      const tpl = segmented({
        label: 'Look',
        options: TEMPLATES.map((t) => ({ value: t, label: TEMPLATE_LABELS[t], swatch: TEMPLATE_LOOKS[t].bg || PAGE_SWATCH.white })),
        value: look.template,
        onChange: (v) => { look.template = v; saveLook(look); paint(); },
      });
      const size = segmented({
        label: 'Size',
        options: ASPECTS.map((a) => ({ value: a, label: aspectLabel(a), aria: `${aspectLabel(a)}, ${aspectSize(a).width} by ${aspectSize(a).height}` })),
        value: look.aspect,
        onChange: (v) => { look.aspect = v; saveLook(look); paint(); },
      });

      const go = (kind) => () => o.onMake(kind, { start, end, template: look.template, aspect: look.aspect });
      const make = (ic, label, detail, kind, needsPhone) => h('li', {}, h('button', {
        class: 'action-row', attrs: { type: 'button', disabled: needsPhone && !o.exportsOn, 'data-make': kind }, on: { click: go(kind) } },
      h('span', { class: 'action-icon' }, icon(ic, 22)),
      h('span', { class: 'action-text' }, h('span', { class: 'action-label', text: label }), h('span', { class: 'action-detail', text: needsPhone && !o.exportsOn ? 'Made on the phone, so it works in the Android app.' : detail })),
      h('span', { class: 'action-chev' }, icon('chevron', 20))));

      body.append(
        stage,
        info,
        h('div', { class: 'step-grid', attrs: { role: 'group', 'aria-label': 'Choose the passage' } }, before, after, dropFirst, dropLast),
        h('p', { class: 'set-sub' }, 'Passage: ', count),
        h('p', { class: 'set-sub', text: 'Look' }), tpl,
        h('p', { class: 'set-sub', text: 'Size' }), size,
        h('h3', { class: 'label sheet-label', text: 'Share it as' }),
        h('ul', { class: 'action-list' },
          make('file', 'Card', 'A picture of the quote, ready to post.', 'card', true),
          make('speaker', 'Audio clip', 'The passage read aloud, as a sound file.', 'audio', true),
          make('play', 'Video', 'The words light up as they are read.', 'video', true),
          make('text', 'Text with source', 'The quote with its title, and a mention of Lector.', 'text', false)),
      );
      requestAnimationFrame(paint);
      paint();
      void api;
    },
  });
}

export { creditLine };
