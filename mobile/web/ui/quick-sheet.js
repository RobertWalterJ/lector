// SPDX-License-Identifier: GPL-3.0-or-later
// The Aa sheet in the reader: speed, text size and page colour, applied live.
import { h } from '../../../src/shared/dom.js';
import { READER, SPEED } from '../../../src/constants.js';
import { detent, segmented } from './controls.js';
import { openSheet } from './sheet.js';
import { speedLabel } from '../lib/now-playing.js';

export const PAGE_SWATCH = { white: '#FFFFFF', paper: '#FBF8F1', mist: '#EAF1F8', night: '#14171C' };
export const PAGE_OPTIONS = ['white', 'paper', 'mist', 'night'].map((id) => ({ value: id, label: id[0].toUpperCase() + id.slice(1), swatch: PAGE_SWATCH[id], sample: { bg: PAGE_SWATCH[id], ink: id === 'night' ? '#E8E6E1' : '#1D2433' } }));

export function section(label, ...children) {
  const id = `lbl-${label.toLowerCase().replace(/\W+/g, '-')}`;
  return h('section', { class: 'vsection', attrs: { 'aria-labelledby': id } }, h('h3', { class: 'label', attrs: { id }, text: label }), ...children);
}

/**
 * @param {{prefs: object, speed: number, onSpeed: (v: number) => void, onPrefs: (patch: object) => object, onMore: () => void,
 *          view?: 'text' | 'pages' | null, onView?: (v: 'text' | 'pages') => Promise<boolean>}} o
 *   `view` is null for anything that is not a PDF; onView resolves false when the pages can't be shown.
 */
export function openQuickSheet(o) {
  return openSheet({
    title: 'Reading look',
    small: true,
    build(body, api) {
      let prefs = { ...o.prefs };
      // The chips are the quick choices; a speed set finely in Now playing (1.1×) shows in the heading.
      const speedValue = h('span', { class: 'label-value', text: speedLabel(o.speed) });
      const speed = segmented({ label: 'Speed', options: SPEED.PRESETS.map((v) => ({ value: v, label: `${v.toFixed(1)}×`, aria: `${v.toFixed(1)} times` })), value: o.speed, onChange: (v) => { speedValue.textContent = speedLabel(v); o.onSpeed(v); } });
      const page = segmented({ label: 'Page colour', options: PAGE_OPTIONS, value: prefs.background, onChange: (v) => { prefs = { ...prefs, ...o.onPrefs({ background: v }) }; } });
      const r = READER.RANGES.size;
      const val = h('span', { class: 'scale-value', text: `${prefs.size} px` });
      const size = detent({ label: 'Text size', min: r.min, max: r.max, step: 2, value: prefs.size, format: (v) => `${v} px`, onChange: (v) => { val.textContent = `${v} px`; o.onPrefs({ size: v }); } });
      let viewSection = null;
      if (o.view) {
        const note = h('p', { class: 'view-note', attrs: { role: 'status', 'aria-live': 'polite' } });
        const paintNote = (v, msg = '') => {
          note.textContent = msg || (v === 'pages' && prefs.background === 'night' ? 'In Night, the pages are shown dark, like the rest of the screen.' : v === 'pages' ? 'The real pages, with the sentence lit up.' : 'Just the words, set the way you like.');
        };
        let now = o.view;
        const seg = segmented({ label: 'View', options: [{ value: 'text', label: 'Text' }, { value: 'pages', label: 'Pages' }], value: now, onChange: async (v) => {
          const ok = await o.onView(v);
          if (!ok) {
            seg.set(now);
            paintNote(now, 'Open the file again to see its pages.');
            return;
          }
          now = v;
          paintNote(v);
        } });
        paintNote(now);
        viewSection = section('View', seg, note);
        page.addEventListener('click', () => setTimeout(() => paintNote(now), 0));
      }
      const speedSection = section('Speed', speed);
      speedSection.querySelector('.label').append(' ', speedValue);
      body.append(
        ...(viewSection ? [viewSection] : []),
        speedSection,
        section('Text size', h('div', { class: 'scale-row' }, size, val)),
        section('Page', page),
        h('div', { class: 'center', attrs: { style: 'margin-top:24px' } }, h('button', { class: 'btn-text', attrs: { type: 'button' }, text: 'More in Settings', on: { click: () => { api.close(); o.onMore(); } } })),
      );
    },
  });
}
