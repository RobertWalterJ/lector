// SPDX-License-Identifier: GPL-3.0-or-later
// The Aa sheet in the reader: speed, text size and page colour, applied live.
import { h } from '../../../src/shared/dom.js';
import { READER, SPEED } from '../../../src/constants.js';
import { detent, segmented } from './controls.js';
import { openSheet } from './sheet.js';

export const PAGE_SWATCH = { white: '#FFFFFF', paper: '#FBF8F1', mist: '#EAF1F8', night: '#14171C' };
export const PAGE_OPTIONS = ['white', 'paper', 'mist', 'night'].map((id) => ({ value: id, label: id[0].toUpperCase() + id.slice(1), swatch: PAGE_SWATCH[id] }));

export function section(label, ...children) {
  const id = `lbl-${label.toLowerCase().replace(/\W+/g, '-')}`;
  return h('section', { class: 'vsection', attrs: { 'aria-labelledby': id } }, h('h3', { class: 'label', attrs: { id }, text: label }), ...children);
}

/** @param {{prefs: object, speed: number, onSpeed: (v: number) => void, onPrefs: (patch: object) => object, onMore: () => void}} o */
export function openQuickSheet(o) {
  return openSheet({
    title: 'Reading look',
    small: true,
    build(body, api) {
      let prefs = { ...o.prefs };
      const speed = segmented({ label: 'Speed', options: SPEED.PRESETS.map((v) => ({ value: v, label: `${v.toFixed(1)}×`, aria: `${v.toFixed(1)} times` })), value: o.speed, onChange: (v) => o.onSpeed(v) });
      const page = segmented({ label: 'Page colour', options: PAGE_OPTIONS, value: prefs.background, onChange: (v) => { prefs = { ...prefs, ...o.onPrefs({ background: v }) }; } });
      const r = READER.RANGES.size;
      const val = h('span', { class: 'scale-value', text: `${prefs.size} px` });
      const size = detent({ label: 'Text size', min: r.min, max: r.max, step: 2, value: prefs.size, format: (v) => `${v} px`, onChange: (v) => { val.textContent = `${v} px`; o.onPrefs({ size: v }); } });
      body.append(
        section('Speed', speed),
        section('Text size', h('div', { class: 'scale-row' }, size, val)),
        section('Page', page),
        h('div', { class: 'center', attrs: { style: 'margin-top:24px' } }, h('button', { class: 'btn-text', attrs: { type: 'button' }, text: 'More in Settings', on: { click: () => { api.close(); o.onMore(); } } })),
      );
    },
  });
}
