// SPDX-License-Identifier: GPL-3.0-or-later
// The reading area: renders blocks, applies reading preferences, and moves the sentence band
// and word underline with the CSS Custom Highlight API (no DOM wrapping, so screen readers
// are undisturbed and long documents stay fast).
import { READER } from '../constants.js';
import { h } from '../shared/dom.js';

const SENTENCE_HL = 'reader-sentence';
const WORD_HL = 'reader-word';
const BATCH = 400;

/** Sets the reading custom properties on any element (the reader, the live preview, the welcome page). */
export function applyReadingStyle(el, prefs) {
  const r = READER;
  const bg = r.BACKGROUNDS[prefs.background] ?? r.BACKGROUNDS.paper;
  const letter = r.LETTER_SPACING_BASE * prefs.spacing;
  // Word spacing grows three times as fast as letter spacing.
  const word = Math.max(0, r.WORD_SPACING_BASE + r.WORD_SPACING_RATIO * (letter - r.LETTER_SPACING_BASE));
  const s = el.style;
  s.setProperty('--read-font', r.FONTS[prefs.font]?.family ?? r.FONTS.atkinson.family);
  s.setProperty('--read-size', `${prefs.size}px`);
  s.setProperty('--read-lh', String(prefs.lineHeight));
  s.setProperty('--read-ls', `${letter.toFixed(3)}em`);
  s.setProperty('--read-ws', `${word.toFixed(3)}em`);
  s.setProperty('--read-measure', `${prefs.lineLength}ch`);
  s.setProperty('--read-bg', bg.bg);
  s.setProperty('--read-ink', bg.ink);
  el.dataset.bg = prefs.background;
}

export class ReadingSurface {
  #root; // scroll container
  #content; // block holder
  #doc = null;
  #els = []; // block elements by block index
  #sentenceHL = null;
  #wordHL = null;
  #current = null; // current sentence
  #currentEl = null; // its block, marked .is-current (a bar beside the paragraph: the place is not shown by colour alone)
  #autoScroll = true;
  #awayPaused = false;
  #cover = 0;
  #programmaticUntil = 0;
  #onAway = () => {};
  #renderToken = 0;
  #reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');

  constructor(root) {
    this.#root = root;
    this.#content = h('div', { class: 'reading-content' });
    root.append(this.#content);
    if (globalThis.CSS?.highlights && globalThis.Highlight) {
      this.#sentenceHL = new Highlight();
      this.#wordHL = new Highlight();
      CSS.highlights.set(SENTENCE_HL, this.#sentenceHL);
      CSS.highlights.set(WORD_HL, this.#wordHL);
    }
    root.addEventListener('scroll', () => this.#onScroll(), { passive: true });
  }

  /** Called with true when the current sentence has scrolled out of view, false when back. */
  onAwayChange(fn) { this.#onAway = fn; }
  get element() { return this.#root; }

  clear() {
    this.#renderToken++;
    this.#content.replaceChildren();
    this.#els = [];
    this.#doc = null;
    this.#current = null;
    this.#markBlock(null);
    this.#sentenceHL?.clear();
    this.#wordHL?.clear();
    this.#setAway(false);
  }

  /** Renders in slices so the first screen appears at once, even for a huge document. */
  async render(doc) {
    this.clear();
    this.#doc = doc;
    const token = this.#renderToken;
    const total = doc.blocks.length;
    for (let from = 0; from < total; from += BATCH) {
      if (token !== this.#renderToken) return;
      const frag = document.createDocumentFragment();
      for (let i = from; i < Math.min(total, from + BATCH); i++) {
        const el = this.#blockElement(doc.blocks[i], i);
        this.#els[i] = el;
        frag.append(el);
      }
      this.#content.append(frag);
      if (this.#current && !this.#currentEl) this.#markBlock(this.#els[this.#current.blockIndex] ?? null);
      if (from + BATCH < total) await new Promise((r) => setTimeout(r, 0));
    }
  }

  #blockElement(block, index) {
    const common = { class: `block block-${block.type}`, data: { i: index }, text: block.text };
    switch (block.type) {
      case 'heading':
        return h(`h${Math.min(6, Math.max(2, block.level + 1))}`, common);
      case 'quote':
        return h('blockquote', common);
      case 'tableRow':
        return h('div', { ...common, attrs: { role: 'row' } });
      case 'listItem':
        return h('p', common);
      default:
        return h('p', common);
    }
  }

  applyPrefs(prefs) {
    applyReadingStyle(this.#root, prefs);
    this.#root.classList.toggle('line-focus', prefs.lineFocus);
    this.#autoScroll = prefs.autoScroll;
  }

  // ---- highlighting ------------------------------------------------------------------------
  setSentence(sentence) {
    this.#current = sentence;
    this.#wordHL?.clear();
    this.#sentenceHL?.clear();
    this.#markBlock(sentence ? this.#els[sentence.blockIndex] ?? null : null);
    if (!sentence) return;
    const range = this.#rangeFor(sentence.blockIndex, sentence.start, sentence.end);
    if (range) this.#sentenceHL?.add(range);
    if (this.#autoScroll && !this.#awayPaused) this.#scrollToCurrent();
  }

  #markBlock(el) {
    if (this.#currentEl === el) return;
    this.#currentEl?.classList.remove('is-current');
    this.#currentEl = el;
    el?.classList.add('is-current');
  }

  setWord(w, enabled = true) {
    this.#wordHL?.clear();
    if (!w || !enabled || !this.#doc) return;
    const bi = this.#doc.blocks.findIndex((b) => b.id === w.blockId);
    const range = bi >= 0 ? this.#rangeFor(bi, w.start, w.end) : null;
    if (range) this.#wordHL?.add(range);
  }

  #rangeFor(blockIndex, start, end) {
    const node = this.#els[blockIndex]?.firstChild;
    if (!node) return null;
    const range = new Range();
    range.setStart(node, Math.min(start, node.length));
    range.setEnd(node, Math.min(end, node.length));
    return range;
  }

  // ---- scrolling ---------------------------------------------------------------------------
  #currentRect() {
    if (!this.#current) return null;
    const range = this.#rangeFor(this.#current.blockIndex, this.#current.start, this.#current.end);
    return range?.getBoundingClientRect() ?? null;
  }

  /**
   * Pixels along the bottom that something (the expanded player panel) covers. The current sentence is
   * kept in the part that is still showing, and scrolled there when the cover grows.
   */
  setCover(px) {
    const next = Math.max(0, Math.round(px) || 0);
    const grew = next > this.#cover;
    this.#cover = next;
    if (grew && next > 0 && this.#current) this.#scrollToCurrent(false);
  }

  #scrollToCurrent(force = false) {
    const rect = this.#currentRect();
    if (!rect) return;
    const full = this.#root.getBoundingClientRect();
    const showing = Math.max(80, full.height - this.#cover);
    const box = { top: full.top, height: showing };
    const upperThird = box.top + box.height / 3;
    // Leave a sentence alone while it sits in the upper half, so the page does not twitch.
    const inComfortZone = rect.top >= box.top + 8 && rect.bottom <= box.top + box.height * (this.#cover ? 0.9 : 0.55);
    if (inComfortZone && !force) return;
    const delta = rect.top - upperThird;
    this.#programmaticUntil = performance.now() + 700;
    this.#root.scrollTo({ top: this.#root.scrollTop + delta, behavior: this.#reducedMotion?.matches ? 'auto' : 'smooth' });
  }

  #onScroll() {
    if (performance.now() < this.#programmaticUntil) return;
    const rect = this.#currentRect();
    if (!rect) return;
    const box = this.#root.getBoundingClientRect();
    const visible = rect.bottom > box.top && rect.top < box.bottom;
    this.#setAway(!visible);
  }

  #setAway(away) {
    if (this.#awayPaused === away) return;
    this.#awayPaused = away;
    this.#onAway(away);
  }

  /** The "Back to reading" pill: scroll back and resume auto-scroll. */
  returnToCurrent() {
    this.#setAway(false);
    this.#scrollToCurrent(true);
  }

  scrollToTop() { this.#root.scrollTo({ top: 0 }); }

  // ---- hit testing -------------------------------------------------------------------------
  /** Block index and character offset under a point, for click-to-jump. */
  hitTest(x, y) {
    const pos = document.caretPositionFromPoint?.(x, y);
    let node = pos?.offsetNode;
    let offset = pos?.offset ?? 0;
    if (!pos && document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(x, y);
      node = r?.startContainer;
      offset = r?.startOffset ?? 0;
    }
    const el = (node?.nodeType === 3 ? node.parentElement : node)?.closest?.('.block');
    if (!el || !this.#content.contains(el)) return null;
    return { blockIndex: Number(el.dataset.i), offset };
  }

  /** Selected text and its block, if the selection sits inside the reading area. */
  selectionInfo() {
    const sel = globalThis.getSelection?.();
    if (!sel || sel.isCollapsed || !sel.anchorNode) return null;
    const el = (sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentElement : sel.anchorNode)?.closest?.('.block');
    if (!el || !this.#content.contains(el)) return null;
    const text = sel.toString().replace(/\s+/g, ' ').trim();
    return text && text.length <= 200 ? { text } : null;
  }
}
