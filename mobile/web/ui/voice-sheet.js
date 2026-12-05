// SPDX-License-Identifier: GPL-3.0-or-later
// The "Voice and look" sheet. Every change applies live and is saved by the caller.
import { h } from '../../../src/shared/dom.js';
import { READER, SPEED } from '../../../src/constants.js';
import { applyReadingStyle } from '../../../src/reader/reading-surface.js';
import { detent, segmented, switchControl } from './controls.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';

const PAGE_SWATCH = { white: '#FFFFFF', paper: '#FBF8F1', mist: '#EAF1F8', night: '#14171C' };

let names = null;
function languageName(lang) {
  const code = String(lang || '').replace('_', '-');
  if (!code) return 'Unknown language';
  try {
    names ??= new Intl.DisplayNames(['en-CA'], { type: 'language', languageDisplay: 'standard' });
    return names.of(code) || code;
  } catch {
    return code;
  }
}

// Android names such as "en-us-x-tpf-local" are codes, not names. Say the language instead.
const looksLikeCode = (name) => /^[a-z]{2,3}([-_][A-Za-z0-9]+)+$/.test(String(name ?? '').trim());

/** Rows to show: {uri, label, detail}. Exported for tests and screenshots. */
export function describeVoices(voices) {
  const counts = new Map();
  return voices.map((v) => {
    const lang = languageName(v.lang);
    if (looksLikeCode(v.name)) {
      const n = (counts.get(v.lang) ?? 0) + 1;
      counts.set(v.lang, n);
      return { uri: v.uri, lang: v.lang, label: lang, detail: `Voice ${n}` };
    }
    return { uri: v.uri, lang: v.lang, label: v.name, detail: lang };
  });
}

/**
 * @param {{prefs: object, speed: number, engine: {voices: () => Promise<object[]>}, voiceURI: () => string,
 *          onVoice: (uri: string) => void, onSpeed: (v: number) => void, onPrefs: (patch: object) => object,
 *          onLicences: () => void}} o
 */
export function openVoiceAndLook(o) {
  return openSheet({
    title: 'Voice and look',
    build(body) {
      let prefs = { ...o.prefs };
      const preview = h('div', { class: 'preview', attrs: { 'aria-label': 'Preview of the reading style' } },
        h('p', { class: 'preview-text' },
          h('span', { class: 'lamp' }, 'A calm voice reads one ', h('span', { class: 'preview-word', text: 'sentence' }), ' at a time,'),
          ' and the band follows along.',
        ),
      );
      const paintPreview = () => {
        applyReadingStyle(preview, prefs);
        preview.classList.toggle('no-word', !prefs.wordHighlight);
      };
      paintPreview();
      const apply = (patch) => {
        prefs = { ...prefs, ...o.onPrefs(patch) };
        paintPreview();
      };

      // Voice
      const voiceBox = h('div', { class: 'voice-list', attrs: { role: 'radiogroup', 'aria-label': 'Voice' } }, h('p', { class: 'muted pad', text: 'Looking for voices…' }));
      const voiceSection = section('Voice', voiceBox);
      let all = [];
      let showAll = false;
      let selected = o.voiceURI();
      const phoneBase = String(navigator.language || 'en').toLowerCase().split('-')[0];
      const paintVoices = () => {
        voiceBox.replaceChildren();
        if (!all.length) {
          voiceBox.removeAttribute('role');
          voiceBox.append(h('p', { class: 'muted pad', text: 'No offline voices found. Install one in Android Settings, then come back.' }));
          return;
        }
        voiceBox.setAttribute('role', 'radiogroup');
        const rows = describeVoices(all);
        const local = rows.filter((r) => r.lang.toLowerCase().replace('_', '-').startsWith(phoneBase) || r.uri === selected);
        const shown = showAll || !local.length ? rows : local;
        for (const r of shown) {
          const on = r.uri === selected;
          voiceBox.append(h('button', {
            class: 'voice-row',
            attrs: { type: 'button', role: 'radio', 'aria-checked': String(on) },
            on: { click: () => { selected = r.uri; o.onVoice(r.uri); paintVoices(); } },
          },
          h('span', { class: 'voice-name' }, h('span', { class: 'voice-label', text: r.label }), h('span', { class: 'voice-detail', text: r.detail })),
          on ? h('span', { class: 'voice-check' }, icon('check', 22)) : null));
        }
        if (!showAll && rows.length > shown.length) {
          voiceBox.append(h('button', { class: 'btn-text voice-more', attrs: { type: 'button' }, text: 'Show voices in other languages', on: { click: () => { showAll = true; paintVoices(); } } }));
        }
      };
      Promise.resolve(o.engine.voices()).then((v) => { all = v; selected = o.voiceURI(); paintVoices(); }).catch(() => { all = []; paintVoices(); });

      // Speed
      const speed = segmented({
        label: 'Speed',
        options: SPEED.PRESETS.map((v) => ({ value: v, label: `${v.toFixed(1)}×`, aria: `${v.toFixed(1)} times` })),
        value: o.speed,
        onChange: (v) => o.onSpeed(v),
      });

      // Page colour
      const page = segmented({
        label: 'Page colour',
        options: ['white', 'paper', 'mist', 'night'].map((id) => ({ value: id, label: id[0].toUpperCase() + id.slice(1), swatch: PAGE_SWATCH[id] })),
        value: prefs.background,
        onChange: (v) => apply({ background: v }),
      });

      // Size and spacing
      const sizeR = READER.RANGES.size;
      const sizeVal = h('span', { class: 'scale-value', text: `${prefs.size} px` });
      const size = detent({ label: 'Text size', min: sizeR.min, max: sizeR.max, step: 2, value: prefs.size, format: (v) => `${v} px`, onChange: (v) => { sizeVal.textContent = `${v} px`; apply({ size: v }); } });
      const lhVal = h('span', { class: 'scale-value', text: prefs.lineHeight.toFixed(1) });
      const lh = detent({ label: 'Line spacing', min: 1.3, max: 2.0, step: 0.1, value: prefs.lineHeight, format: (v) => v.toFixed(1), onChange: (v) => { lhVal.textContent = v.toFixed(1); apply({ lineHeight: v }); } });

      const wordSwitch = switchControl({ label: 'Underline each word', value: prefs.wordHighlight, onChange: (v) => apply({ wordHighlight: v }) });

      const version = typeof __LECTOR_VERSION__ === 'string' ? __LECTOR_VERSION__ : 'dev';

      body.append(
        h('div', { class: 'preview-wrap' }, preview),
        voiceSection,
        section('Speed', speed),
        section('Page', page),
        section('Text size', h('div', { class: 'scale-row' }, size, sizeVal)),
        section('Line spacing', h('div', { class: 'scale-row' }, lh, lhVal)),
        h('div', { class: 'switch-row' }, h('span', { class: 'switch-label', text: 'Underline each word' }), wordSwitch),
        section('About',
          h('p', { class: 'about-text', text: 'Everything stays on this phone. No accounts, no tracking.' }),
          h('p', { class: 'about-meta' }, h('span', { text: `Lector ${version}` }), ' ', h('button', { class: 'btn-text', attrs: { type: 'button' }, text: 'Licences', on: { click: () => o.onLicences() } })),
        ),
      );
    },
  });
}

function section(label, ...children) {
  const id = `lbl-${label.toLowerCase().replace(/\W+/g, '-')}`;
  return h('section', { class: 'vsection', attrs: { 'aria-labelledby': id } }, h('h3', { class: 'label', attrs: { id }, text: label }), ...children);
}

/** A plain text view, used for the licences. */
export function openTextView(title, loader) {
  openSheet({
    title,
    build(body) {
      const pre = h('pre', { class: 'textview', text: 'Loading…' });
      body.append(pre);
      Promise.resolve(loader()).then((t) => { pre.textContent = t; }).catch(() => { pre.textContent = 'Could not load this text.'; });
    },
  });
}
