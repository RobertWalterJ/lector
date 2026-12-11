// SPDX-License-Identifier: GPL-3.0-or-later
// Pages view for books (EPUB, MOBI/AZW3, FB2, CBZ): the book's own layout, turned a page at a time,
// drawn by foliate-js (MIT, vendored). The sentence being read is a translucent lamp band over its
// words. Foliate shows one section at a time, so each sentence is found in the section's real text
// (spaces ignored) and the band is drawn on that range. This module owns the DOM and the matching;
// main.js owns the reading position and tells it where the band goes.
import { h } from '../../../src/shared/dom.js';
import { openExternal } from '../lib/links.js';

const STRIP = /[\s­​-‍﻿]+/g;
const strip = (s) => String(s ?? '').replace(STRIP, '');
const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'HEAD', 'TITLE']);
const PRESS_MS = 520;
const EDGE = 0.16; // a tap in the outer 16% of the screen turns the page

/**
 * The text of a section with spaces taken out, and where every kept character lives: for the i-th kept
 * character, its text node and offset (`node`, `off`), plus the reverse lookup (`reverse`). Pure DOM, no foliate.
 * @param {Document} doc
 */
export function indexSection(doc) {
  const text = [];
  const node = [];
  const off = [];
  const reverse = new Map();
  const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, 4, {
    acceptNode: (n) => (n.parentElement && SKIP.has(n.parentElement.tagName.toUpperCase()) ? 2 : 1),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n.nodeValue ?? '';
    const map = new Int32Array(t.length + 1);
    for (let i = 0; i < t.length; i++) {
      map[i] = text.length;
      if (/[\s­​-‍﻿]/.test(t[i])) continue;
      text.push(t[i]);
      node.push(n);
      off.push(i);
    }
    map[t.length] = text.length;
    reverse.set(n, map);
  }
  return { stripped: text.join(''), node, off, reverse };
}

/**
 * Where each of a section's sentences sits in the section's text: [{s, e}] (kept-character indexes) or null
 * for a sentence that could not be found. Sentences are found in order, so a repeated line matches its own turn.
 * @param {string} stripped  the section text with spaces removed
 * @param {string[]} sentences  the sentences of this section, in order
 */
export function matchSentences(stripped, sentences) {
  const out = [];
  let cursor = 0;
  for (const raw of sentences) {
    const needle = strip(raw);
    if (!needle) { out.push(null); continue; }
    let at = stripped.indexOf(needle, cursor);
    let len = needle.length;
    if (at < 0 && needle.length > 24) {
      at = stripped.indexOf(needle.slice(0, 24), cursor);
      len = at < 0 ? 0 : Math.min(needle.length, stripped.length - at);
    }
    if (at < 0) { out.push(null); continue; }
    out.push({ s: at, e: at + len });
    cursor = at + len;
  }
  return out;
}

/** Index of the first matched sentence that ends after kept-character `pos`, or -1. `entries` come from matchSentences. */
export function sentenceAtPos(entries, pos) {
  let lo = 0;
  let hi = entries.length - 1;
  let best = -1;
  // entries can hold nulls, so walk forward in steps: a binary search over the non-null ones
  const idx = entries.map((e, i) => (e ? i : -1)).filter((i) => i >= 0);
  hi = idx.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (entries[idx[mid]].e > pos) { best = idx[mid]; hi = mid - 1; } else lo = mid + 1;
  }
  return best;
}

/** Draws the band the way foliate draws a highlight: one translucent rectangle for each line of the range. */
function drawBand(rects, { color }) {
  const NS = 'http://www.w3.org/2000/svg';
  const g = document.createElementNS(NS, 'g');
  g.setAttribute('fill', color);
  g.style.opacity = 'var(--overlayer-highlight-opacity, .6)';
  for (const { left, top, height, width } of rects) {
    const r = document.createElementNS(NS, 'rect');
    r.setAttribute('x', left);
    r.setAttribute('y', top);
    r.setAttribute('height', height);
    r.setAttribute('width', width);
    r.setAttribute('rx', '3');
    g.append(r);
  }
  return g;
}

/**
 * @param {{loadBook: () => Promise<{createBookView: () => Promise<HTMLElement>, overlayer?: any}>,
 *   onTap: (sentence: number) => void, onPress: (sentence: number) => void, onBlank: () => void,
 *   onAway: (away: boolean) => void, onWhere?: (w: {fraction: number, label: string, current: number, total: number}) => void}} cb
 */
export function createBookPane(cb) {
  const host = h('div', { class: 'book-host', attrs: { tabindex: '-1', role: 'document', 'aria-label': 'Book pages' } });
  const el = h('div', { class: 'book-pane', attrs: { hidden: true } }, host);

  let view = null;
  let opened = null;
  let doc = null; // the Lector document (sentences)
  let sectionOf = [];
  const secRange = new Map(); // section -> [firstSentence, lastSentence]
  const indexes = new WeakMap(); // section Document -> {stripped, node, off, reverse, matches}
  let sentenceNo = -1;
  let away = false;
  let token = 0;
  let night = false;
  let where = { fraction: 0, label: '', current: 0, total: 0 };
  let band = null; // {key, overlay} the lamp currently drawn
  let lampColor = '#FFE2A1';

  const secOfSentence = (i) => {
    const s = doc?.sentences[i];
    return s ? sectionOf[s.blockIndex] : undefined;
  };

  function buildRanges() {
    secRange.clear();
    doc.sentences.forEach((s, i) => {
      const sec = sectionOf[s.blockIndex];
      if (sec === undefined) return;
      const r = secRange.get(sec);
      if (r) r[1] = i;
      else secRange.set(sec, [i, i]);
    });
  }

  function indexFor(secDoc, sec) {
    let ix = indexes.get(secDoc);
    if (ix) return ix;
    ix = indexSection(secDoc);
    const [a, b] = secRange.get(sec) ?? [0, -1];
    ix.first = a;
    ix.matches = matchSentences(ix.stripped, doc.sentences.slice(a, b + 1).map((s) => s.text));
    indexes.set(secDoc, ix);
    return ix;
  }

  const contentsFor = (sec) => view?.renderer?.getContents?.().find((c) => c.index === sec) ?? null;

  function rangeFor(secDoc, sec, i) {
    const ix = indexFor(secDoc, sec);
    const m = ix.matches[i - ix.first];
    if (!m) return null;
    const r = secDoc.createRange();
    try {
      r.setStart(ix.node[m.s], ix.off[m.s]);
      r.setEnd(ix.node[m.e - 1], ix.off[m.e - 1] + 1);
    } catch {
      return null;
    }
    return r;
  }

  /** The sentence at a point in a section document, or -1 when the point is not on words. */
  function sentenceAtPoint(secDoc, sec, x, y) {
    let node = null;
    let offset = 0;
    const pos = secDoc.caretPositionFromPoint?.(x, y);
    if (pos) { node = pos.offsetNode; offset = pos.offset; } else {
      const r = secDoc.caretRangeFromPoint?.(x, y);
      if (r) { node = r.startContainer; offset = r.startOffset; }
    }
    if (!node || node.nodeType !== 3) return -1;
    const ix = indexFor(secDoc, sec);
    const map = ix.reverse.get(node);
    if (!map) return -1;
    const at = Math.min(offset, node.nodeValue.length - 1);
    const rr = secDoc.createRange();
    rr.setStart(node, Math.max(0, at));
    rr.setEnd(node, Math.min(node.nodeValue.length, Math.max(0, at) + 1));
    const near = [...rr.getClientRects()].some((q) => x >= q.left - 24 && x <= q.right + 24 && y >= q.top - 12 && y <= q.bottom + 12);
    if (!near) return -1;
    const k = sentenceAtPos(ix.matches, map[Math.max(0, at)]);
    return k < 0 ? -1 : ix.first + k;
  }

  function wireDoc(secDoc, sec) {
    let timer = 0;
    let from = null;
    let pressed = false;
    secDoc.addEventListener('pointerdown', (e) => {
      pressed = false;
      from = { x: e.clientX, y: e.clientY };
      clearTimeout(timer);
      timer = setTimeout(() => {
        const i = sentenceAtPoint(secDoc, sec, from.x, from.y);
        if (i < 0) return;
        pressed = true;
        cb.onPress(i);
      }, PRESS_MS);
    });
    secDoc.addEventListener('pointermove', (e) => { if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 10) clearTimeout(timer); });
    for (const t of ['pointerup', 'pointercancel']) secDoc.addEventListener(t, () => clearTimeout(timer));
    secDoc.addEventListener('contextmenu', (e) => e.preventDefault());
    secDoc.addEventListener('click', (e) => {
      if (pressed) { pressed = false; return; }
      if (e.target?.closest?.('a[href]')) return; // links are not followed, but they are not a tap on text either
      const frame = secDoc.defaultView?.frameElement;
      const fr = frame?.getBoundingClientRect?.();
      const hr = host.getBoundingClientRect();
      const screenX = (fr ? fr.left : 0) + e.clientX;
      const ratio = hr.width ? (screenX - hr.left) / hr.width : 0.5;
      if (ratio < EDGE) { view?.prev(); return; }
      if (ratio > 1 - EDGE) { view?.next(); return; }
      const i = sentenceAtPoint(secDoc, sec, e.clientX, e.clientY);
      if (i >= 0) cb.onTap(i);
      else cb.onBlank();
    });
  }

  function paintBand() {
    if (!view || sentenceNo < 0) return;
    const sec = secOfSentence(sentenceNo);
    const c = contentsFor(sec);
    if (!c?.overlayer || !c.doc) return;
    const range = rangeFor(c.doc, sec, sentenceNo);
    try { band?.overlay?.remove(band.key); } catch { /* the section changed */ }
    band = null;
    if (!range) return;
    c.overlayer.add('lamp', range, drawBand, { color: lampColor });
    band = { key: 'lamp', overlay: c.overlayer };
  }

  const programmatic = new Set(['navigation', 'anchor', 'selection']);
  /** The view's own relocate event: where the reader is (it does not say why the page moved). */
  function onRelocate(d) {
    const loc = d.location ?? {};
    where = { fraction: d.fraction ?? 0, label: d.tocItem?.label ?? '', current: (loc.current ?? 0) + 1, total: loc.total ?? 0 };
    cb.onWhere?.(where);
  }
  /** The renderer's relocate event carries the reason. A turn the reader made (swipe, tap, scroll) means "away from the band". */
  function onMoved(d) {
    if (programmatic.has(d?.reason) || away || !d?.reason) return;
    away = true;
    cb.onAway(true);
  }

  async function follow(i, { goto = true } = {}) {
    const t = ++token;
    const sec = secOfSentence(i);
    if (sec === undefined || !view) return;
    let c = contentsFor(sec);
    if (!c) {
      if (!goto) return;
      await view.renderer.goTo({ index: sec });
      if (t !== token) return;
      c = contentsFor(sec);
      if (!c) return;
    }
    const range = rangeFor(c.doc, sec, i);
    paintBand();
    if (goto && range) {
      await view.renderer.goTo({ index: sec, anchor: range });
    }
  }

  return {
    el,
    get isOpen() { return Boolean(view); },
    get away() { return away; },
    get where() { return where; },
    get toc() { return opened?.toc ?? []; },

    /**
     * @param {{opened: object, doc: object, sectionOf: number[], prefs: object, night: boolean, lamp?: string}} o
     *   opened: what lib/book.js openBook() returned. doc: the Lector document the reader works on.
     */
    async open(o) {
      this.close();
      const lib = await cb.loadBook();
      doc = o.doc;
      sectionOf = o.sectionOf ?? [];
      opened = o.opened;
      night = Boolean(o.night);
      lampColor = o.lamp || lampColor;
      buildRanges();
      view = await lib.createBookView();
      host.append(view);
      view.addEventListener('relocate', (e) => onRelocate(e.detail));
      view.addEventListener('create-overlay', () => paintBand());
      // A tap on a link that leaves the book: never followed by the page itself. http and https only, through
      // the system browser (lib/links.js). Anything else (javascript:, file:, intent:, tel:) does nothing.
      view.addEventListener('external-link', (e) => {
        e.preventDefault();
        void openExternal(e.detail?.href_);
      });
      await view.open(opened.book);
      view.renderer.addEventListener('relocate', (e) => onMoved(e.detail));
      view.renderer.setAttribute?.('flow', 'paginated');
      view.renderer.setAttribute?.('animated', '');
      view.renderer.setAttribute?.('gap', '6%');
      view.renderer.setAttribute?.('margin', '28px');
      view.renderer.setAttribute?.('max-inline-size', '680px');
      view.renderer.style?.setProperty('--overlayer-highlight-opacity', night ? '0.38' : '0.7');
      view.renderer.addEventListener('load', (e) => {
        const { doc: secDoc, index } = e.detail;
        wireDoc(secDoc, index);
      });
      this.applyPrefs(o.prefs, night);
    },

    /** Reading look from the phone's prefs: size, line spacing and colours (the page colour decides the ink). */
    applyPrefs(prefs, isNight, colours = {}) {
      night = Boolean(isNight);
      const ink = colours.ink ?? (night ? '#E6E8EC' : '#1D2433');
      const bg = colours.bg ?? (night ? '#14171C' : '#FFFFFF');
      const size = Number(prefs?.size) || 20;
      const lh = Number(prefs?.lineHeight) || 1.6;
      const important = night ? ' !important' : '';
      const css = `
        html { color: ${ink}; background: ${bg}; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
        body { font-size: ${size}px; line-height: ${lh}; color: ${ink}; }
        p, li, blockquote, dd, dt { line-height: ${lh}; }
        ${night ? `body *:not(img):not(svg) { color: ${ink}${important}; background-color: transparent${important}; }` : ''}
        a { color: inherit; }
        img, svg, video { max-width: 100%; height: auto; }
      `;
      try { view?.renderer?.setStyles?.(css); } catch { /* the next section loads with it */ }
      view?.renderer?.style?.setProperty('--overlayer-highlight-opacity', night ? '0.38' : '0.7');
    },
    setLamp(color) { lampColor = color || lampColor; paintBand(); },

    /** Moves the band to a sentence and, unless the reader turned pages away, turns to it. */
    setSentence(sentence, index, { autoscroll = true } = {}) {
      void sentence;
      sentenceNo = index;
      if (!view) return;
      follow(index, { goto: autoscroll && !away });
    },
    /** Back to the page being read. */
    async returnToCurrent() {
      away = false;
      cb.onAway(false);
      if (sentenceNo >= 0) await follow(sentenceNo, { goto: true });
    },
    resetAway() { away = false; },

    next() { return view?.next(); },
    prev() { return view?.prev(); },
    /** A contents entry (its href); resolves with the sentence at the top of the page it lands on, or -1. */
    async goToHref(href) {
      if (!view) return -1;
      await view.goTo(href);
      return this.visibleSentence();
    },
    /** 0..1 through the book. */
    async goToFraction(f) {
      if (!view) return -1;
      await view.goToFraction(Math.max(0, Math.min(1, f)));
      return this.visibleSentence();
    },
    /** The first sentence on the page now showing, or -1. */
    visibleSentence() {
      const loc = view?.lastLocation;
      const range = loc?.range;
      const sec = view?.renderer ? contentsIndex() : undefined;
      if (!range || sec === undefined) return -1;
      const c = contentsFor(sec);
      if (!c?.doc) return -1;
      const ix = indexFor(c.doc, sec);
      let node = range.startContainer;
      let offset = range.startOffset;
      if (node.nodeType !== 3) {
        const w = c.doc.createTreeWalker(node, 4);
        const first = node.childNodes[offset] ?? null;
        let t = null;
        if (first) { w.currentNode = first; t = first.nodeType === 3 ? first : w.nextNode(); } else t = w.nextNode();
        if (!t) return -1;
        node = t;
        offset = 0;
      }
      const map = ix.reverse.get(node);
      if (!map) return -1;
      const k = sentenceAtPos(ix.matches, map[Math.min(offset, map.length - 1)]);
      return k < 0 ? -1 : ix.first + k;
    },

    close() {
      token++;
      try { view?.close?.(); } catch { /* already closed */ }
      view?.remove();
      view = null;
      opened = null;
      doc = null;
      band = null;
      sentenceNo = -1;
      away = false;
      host.replaceChildren();
    },
  };

  function contentsIndex() {
    return view?.renderer?.getContents?.()[0]?.index;
  }
}
