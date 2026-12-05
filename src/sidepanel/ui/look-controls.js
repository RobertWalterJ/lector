// SPDX-License-Identifier: GPL-3.0-or-later
// The "Look" controls, in the order a person decides: pick a look (one tap), nudge the text
// size, and only then, if wanted, fine-tune. Used by the reader's options sheet, Settings and
// the Welcome path (UX/UI spec 3.4, reorganised for progressive disclosure).
import { PRESETS, READER } from '../../constants.js';
import { h, icon } from '../../shared/dom.js';
import { t } from '../../shared/i18n.js';
import { slider, toggle } from './components.js';
import { applyReadingStyle } from '../../reader/reading-surface.js';

let uid = 0;

function lookPreview(id, prefs) {
  const look = PRESETS[id];
  const [before, mid, after] = t('lookSample').split('|');
  const box = h('div', { class: `look-preview reading-sample${look.lineFocus ? ' line-focus' : ''}`, attrs: { 'aria-hidden': 'true' } },
    h('span', { class: 'look-line', text: before }),
    h('span', { class: 'look-line look-mid', text: mid }),
    h('span', { class: 'look-line', text: after }));
  applyReadingStyle(box, { ...prefs, ...look });
  return box;
}

/**
 * @param {{getPrefs: () => object, setPrefs: (patch: object) => void, fineTuneOpen?: boolean}} o
 * @returns {{element: HTMLElement, sync: (prefs: object) => void}}
 */
export function buildLookControls({ getPrefs, setPrefs, fineTuneOpen = false }) {
  const n = ++uid;
  const prefs = getPrefs();
  const R = READER.RANGES;

  // 1. Looks gallery
  const cards = Object.keys(PRESETS).map((id) => {
    const check = h('span', { class: 'look-check' }, icon('check', 14));
    const btn = h('button', { class: 'look-card', data: { look: id }, attrs: { type: 'button', role: 'radio' }, on: { click: () => setPrefs({ ...PRESETS[id], preset: id }) } },
      lookPreview(id, prefs), h('span', { class: 'look-name', text: t(`preset_${id}`) }), check);
    return btn;
  });
  const custom = h('span', { class: 'badge', text: t('preset_custom'), attrs: { hidden: true } });
  const gallery = h('div', { class: 'looks', attrs: { role: 'radiogroup', 'aria-label': t('looksTitle') } }, cards);

  // 2. Text size: the one control almost everyone touches
  const sizeOut = h('output', { class: 'size-value', attrs: { for: `l${n}-smaller l${n}-larger` } });
  const step = (dir) => setPrefs({ size: Math.min(R.size.max, Math.max(R.size.min, getPrefs().size + dir * 2)), preset: 'custom' });
  const sizeRow = h('div', { class: 'size-row' },
    h('span', { class: 'field-label', text: t('displayTextSize') }),
    h('div', { class: 'size-stepper' },
      h('button', { class: 'btn btn-round', attrs: { id: `l${n}-smaller`, type: 'button', 'aria-label': t('textSmaller') }, on: { click: () => step(-1) } }, h('span', { class: 'a-small', text: 'A' })),
      sizeOut,
      h('button', { class: 'btn btn-round', attrs: { id: `l${n}-larger`, type: 'button', 'aria-label': t('textLarger') }, on: { click: () => step(1) } }, h('span', { class: 'a-large', text: 'A' }))));

  // 3. Fine-tune, collapsed by default
  const ctl = {
    spacing: slider({ id: `l${n}-spacing`, label: t('displaySpacing'), ...R.spacing, value: prefs.spacing, valueText: (v) => `${Math.round(v * 100)}%`, minusLabel: t('ariaDecrease', t('displaySpacing')), plusLabel: t('ariaIncrease', t('displaySpacing')), onInput: (v) => setPrefs({ spacing: v, preset: 'custom' }) }),
    lineHeight: slider({ id: `l${n}-lh`, label: t('displayLineHeight'), ...R.lineHeight, value: prefs.lineHeight, valueText: (v) => v.toFixed(2), minusLabel: t('ariaDecrease', t('displayLineHeight')), plusLabel: t('ariaIncrease', t('displayLineHeight')), onInput: (v) => setPrefs({ lineHeight: v, preset: 'custom' }) }),
    lineLength: slider({ id: `l${n}-ll`, label: t('displayLineLength'), ...R.lineLength, value: prefs.lineLength, valueText: (v) => t('displayCharacters', v), minusLabel: t('ariaDecrease', t('displayLineLength')), plusLabel: t('ariaIncrease', t('displayLineLength')), onInput: (v) => setPrefs({ lineLength: v, preset: 'custom' }) }),
  };
  const fontSelect = h('select', { class: 'select', attrs: { id: `l${n}-font` }, on: { change: (e) => setPrefs({ font: e.target.value }) } },
    Object.keys(READER.FONTS).map((id) => h('option', { text: t(`font_${id}`), attrs: { value: id } })));
  const bgRadios = Object.entries(READER.BACKGROUNDS).map(([id, bg]) => {
    const input = h('input', { attrs: { type: 'radio', name: `l${n}-bg`, value: id }, on: { change: () => setPrefs({ background: id, preset: 'custom' }) } });
    return h('label', { class: 'bg-choice' }, input, h('span', { class: 'swatch', attrs: { style: `background:${bg.bg}` } }), h('span', { text: t(`bg_${id}`) }));
  });
  const lineFocus = toggle({ id: `l${n}-focus`, label: t('displayLineFocus'), description: t('displayLineFocusDesc'), checked: prefs.lineFocus, onChange: (v) => setPrefs({ lineFocus: v, preset: 'custom' }) });
  const wordHl = toggle({ id: `l${n}-word`, label: t('displayWordHighlight'), description: t('displayWordHighlightDesc'), checked: prefs.wordHighlight, onChange: (v) => setPrefs({ wordHighlight: v }) });

  const fine = h('details', { class: 'disclosure', attrs: { open: fineTuneOpen } },
    h('summary', { text: t('fineTune') }),
    h('div', { class: 'disclosure-body' },
      ctl.spacing, ctl.lineHeight, ctl.lineLength,
      h('div', { class: 'field' }, h('label', { class: 'field-label', text: t('displayFont'), attrs: { for: `l${n}-font` } }), fontSelect),
      h('fieldset', { class: 'field' }, h('legend', { class: 'field-label', text: t('displayBackground') }), h('div', { class: 'bg-grid' }, bgRadios)),
      lineFocus, wordHl));

  const element = h('div', { class: 'look-controls' },
    h('div', { class: 'section-head' }, h('h3', { class: 'section-title', text: t('looksTitle') }), custom),
    gallery, sizeRow, fine);

  const sync = (p) => {
    for (const c of cards) c.setAttribute('aria-checked', String(p.preset === c.dataset.look));
    custom.hidden = p.preset !== 'custom';
    sizeOut.textContent = `${p.size} px`;
    ctl.spacing.sync(p.spacing);
    ctl.lineHeight.sync(p.lineHeight);
    ctl.lineLength.sync(p.lineLength);
    fontSelect.value = p.font;
    for (const r of element.querySelectorAll(`input[name="l${n}-bg"]`)) r.checked = r.value === p.background;
    element.querySelector(`#l${n}-focus`).checked = p.lineFocus;
    element.querySelector(`#l${n}-word`).checked = p.wordHighlight;
  };
  sync(prefs);
  return { element, sync };
}
