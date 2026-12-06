// SPDX-License-Identifier: GPL-3.0-or-later
// A live preview of a quote card, drawn with ordinary elements. It follows the same layout numbers as
// the native card (cardLayout and fitQuote in lib/exporter.js), so the text size, the line breaks and
// the cut-off land about where the finished picture will put them. The real picture is made on the phone.
import { h } from '../../../src/shared/dom.js';
import { ASPECTS, TEMPLATES, aspectSize, cardLayout, fitQuote } from '../lib/exporter.js';

/** Colours of the four templates, the same as the finished card. */
export const TEMPLATE_LOOKS = Object.freeze({
  lamp: { bg: '#FFFFFF', ink: '#1D2433', muted: '#4A5468', rule: '#2F4FA3', band: '#FFE2A1' },
  ink: { bg: '#1D2433', ink: '#FFFFFF', muted: '#B9C1D3', rule: '#8FA8F0', band: 'transparent' },
  night: { bg: '#14171C', ink: '#E6E8EC', muted: '#9AA3B2', rule: '#8FA8F0', band: 'transparent' },
  paper: { bg: '#FBF8F1', ink: '#2B2418', muted: '#6B604D', rule: '#8A6F3B', band: 'transparent' },
});

export const TEMPLATE_LABELS = Object.freeze({ lamp: 'Lamp', ink: 'Ink', night: 'Night', paper: 'Paper' });

/** What the preview will draw, without drawing it. Pure, so it is tested. */
export function previewModel({ quote = '', template = 'lamp', aspect = 'square', title = '', author = '', source = '', page = '' } = {}) {
  const t = TEMPLATES.includes(template) ? template : 'lamp';
  const a = ASPECTS.includes(aspect) ? aspect : 'square';
  const footer = { title, author, source, page };
  const layout = cardLayout(a, footer);
  const fit = fitQuote(quote, a, footer);
  const text = fit.words.join(' ');
  return { template: t, aspect: a, layout, size: aspectSize(a), fontPx: fit.fontPx, lines: fit.lines, truncated: fit.truncated, text: text ? `“${text}${fit.truncated ? '…' : ''}”` : '', look: TEMPLATE_LOOKS[t] };
}

/** The line under the title: author, source and page, whichever are known. */
export function creditLine({ author = '', source = '', page = '' } = {}) {
  return [author, source, page ? `p. ${page}` : ''].filter(Boolean).join(' · ');
}

/**
 * Draws (or redraws) the preview into `host`, `widthPx` wide. The height follows the aspect.
 * @param {HTMLElement} host
 */
export function drawQuotePreview(host, spec, widthPx) {
  const m = previewModel(spec);
  const k = widthPx / m.size.width;
  const px = (n) => `${(n * k).toFixed(2)}px`;
  const { layout, look } = m;
  const credit = creditLine(spec);
  const title = String(spec.title ?? '').trim();
  const top = layout.ruleY - 78 - layout.textHeight;
  host.className = `qp qp-${m.template} qp-${m.aspect}`;
  host.style.cssText = `width:${px(m.size.width)};height:${px(m.size.height)};background:${look.bg};color:${look.ink}`;
  host.setAttribute('role', 'img');
  host.setAttribute('aria-label', `Preview of the ${TEMPLATE_LABELS[m.template]} card, ${m.aspect}. ${m.text}`);
  const quote = h('div', { class: 'qp-quote', attrs: { style: `left:${px(layout.left)};top:${px(top)};width:${px(layout.textWidth)};height:${px(layout.textHeight)};font-size:${px(m.fontPx)}` } },
    h('span', { class: 'qp-words', attrs: { style: look.band === 'transparent' ? '' : `background:${look.band}` }, text: m.text || 'Pick a passage to see it here.' }));
  const rule = h('div', { class: 'qp-rule', attrs: { style: `left:${px(layout.left)};top:${px(layout.ruleY)};width:${px(layout.textWidth)};height:${px(3)};background:${look.rule}` } });
  const foot = h('div', { class: 'qp-foot', attrs: { style: `left:${px(layout.left)};top:${px(layout.ruleY + 28)};width:${px(layout.textWidth)};font-size:${px(34)};color:${look.ink}` } },
    title ? h('div', { class: 'qp-title', text: title }) : null,
    credit ? h('div', { class: 'qp-credit', attrs: { style: `color:${look.muted};font-size:${px(30)}` }, text: credit }) : null);
  const mark = h('div', { class: 'qp-mark', attrs: { style: `left:${px(layout.left)};width:${px(layout.textWidth)};bottom:${px(40)};font-size:${px(26)};color:${look.muted}` }, text: 'Read with Lector' });
  host.replaceChildren(quote, rule, foot, mark);
  return m;
}
