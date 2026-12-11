// SPDX-License-Identifier: GPL-3.0-or-later
// Pages view: the PDF's own pages, drawn by PDF.js and fitted to the width of the screen, in one
// vertical scroll. Only pages near the screen are drawn; the rest are empty frames of the right
// shape, so a 300-page book costs about as much memory as a few. The sentence being read is a
// translucent yellow lamp laid over the lines it covers. This module owns the DOM; main.js owns
// the reading position and tells it where the lamp goes.
import { h } from '../../../src/shared/dom.js';
import { buildPageMap, hitLine, indexRects, lampSegments } from '../lib/page-map.js';
import { withTimeout } from '../lib/timeout.js';

const PAD = 12; // px around and between pages
const DEFAULT_SIZE = { w: 612, h: 792 };
const RENDER_AHEAD = '150% 0px'; // draw pages within 1.5 screens above and below
const MAX_DPR = 3;
const DOUBLE_TAP_MS = 260;
const OPEN_LIMIT_MS = 30_000; // loading the file into the page renderer
const RENDER_LIMIT_MS = 25_000; // one page: a page that has not drawn by now means the renderer is stuck
const FAILS_TO_RESTART = 3; // pages in a row that would not draw (not cancelled) mean the renderer died

/**
 * @param {{onTap: (blockIndex: number, offset: number) => void, onBlank: () => void, onAway: (away: boolean) => void,
 *          onPage?: (page: number, total: number) => void, loadRenderer?: () => Promise<{loadPdf: Function}>}} cb
 */
export function createPageView(cb) {
  const column = h('div', { class: 'pages-col' });
  const scroller = h('div', { class: 'pages-scroll', attrs: { tabindex: '-1', role: 'document', 'aria-label': 'PDF pages' } }, column);
  const indicator = h('div', { class: 'page-indicator', attrs: { 'aria-hidden': 'true' } });
  const el = h('div', { class: 'pages-view', attrs: { hidden: true } }, scroller, indicator);

  let doc = null;
  let map = null;
  let rectIndex = null;
  let pdf = null;
  let sizes = []; // page sizes in PDF units, index page-1
  let frames = []; // {n, el, canvas, lamp, job, drawnAt}
  let io = null;
  let wanted = new Set();
  let queue = [];
  let busy = 0;
  let zoom = 1;
  let pageW = 0;
  let sentence = null;
  let sentenceIndex = -1;
  let lampEls = [];
  let away = false;
  let programmaticUntil = 0;
  let fade = 0;
  let token = 0;
  let source = null; // the bytes the renderer was opened with, kept so a dead renderer can be started again
  let fails = 0;
  let recovering = false;
  const reduce = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const loadRenderer = cb.loadRenderer ?? (() => { const url = './pdf-pages.js'; return import(/* @vite-ignore */ url); });

  const sizeOf = (n) => sizes[n - 1] ?? sizes.find(Boolean) ?? DEFAULT_SIZE;
  const dpr = () => Math.min(MAX_DPR, globalThis.devicePixelRatio || 1);

  // ---- layout -------------------------------------------------------------------------------
  function layout() {
    const avail = scroller.clientWidth;
    if (!avail || !frames.length) return;
    const next = Math.max(120, Math.round((avail - PAD * 2) * zoom));
    const changed = next !== pageW;
    pageW = next;
    column.style.width = `${pageW}px`;
    for (const f of frames) {
      const s = sizeOf(f.n);
      f.el.style.width = `${pageW}px`;
      f.el.style.height = `${Math.round((pageW * s.h) / s.w)}px`;
    }
    if (changed) for (const f of frames) if (f.drawnAt && f.drawnAt !== pageW) draw(f.n, true);
  }

  // ---- drawing ------------------------------------------------------------------------------
  function pump() {
    while (busy < 2 && queue.length && !recovering) {
      const n = queue.shift();
      const f = frames[n - 1];
      if (!f || !wanted.has(n) || (f.drawnAt === pageW && !f.job)) continue;
      busy++;
      const t = token;
      let over = false;
      let job;
      try {
        job = pdf.render(n, f.canvas, pageW, dpr());
      } catch {
        busy--;
        noteFail(t);
        continue;
      }
      f.job = job;
      f.pending = pageW;
      // One page that never answers must not hold a slot for ever: after RENDER_LIMIT_MS it is given up, and
      // the renderer is started again.
      const guard = setTimeout(() => {
        if (over) return;
        over = true;
        try { job.cancel(); } catch { /* stuck already */ }
        busy--;
        if (f.job === job) f.job = null;
        if (t === token) { fails = FAILS_TO_RESTART; noteFail(t, true); }
      }, RENDER_LIMIT_MS);
      job.promise
        .then(() => {
          if (over || t !== token || f.job !== job) return;
          fails = 0;
          f.drawnAt = f.pending;
          f.el.classList.add('is-drawn');
        })
        .catch((e) => { if (!over && !cancelled(e)) noteFail(t); /* cancelled, or this page would not draw: it stays an empty frame */ })
        .finally(() => {
          clearTimeout(guard);
          if (over) return;
          over = true;
          busy--;
          if (f.job === job) f.job = null;
          if (t === token) pump();
        });
    }
  }
  const cancelled = (e) => /cancel/i.test(`${e?.name ?? ''} ${e?.message ?? ''}`);
  function noteFail(t, force = false) {
    if (t !== token) return;
    if (!force) fails++;
    if (fails >= FAILS_TO_RESTART) recover();
  }
  /** The renderer stopped answering (its worker died or hung): open the same file again and redraw the pages in view. */
  async function recover() {
    if (recovering || !source || !pdf) return;
    recovering = true;
    fails = 0;
    const t = token;
    try {
      const mod = await loadRenderer();
      const fresh = await withTimeout(mod.loadPdf(source), OPEN_LIMIT_MS, 'The page renderer', (late) => late.destroy().catch(() => {}));
      if (t !== token) { fresh.destroy().catch(() => {}); return; }
      const old = pdf;
      pdf = fresh;
      old?.destroy().catch(() => {});
      queue = [];
      busy = 0;
      for (const f of frames) {
        try { f.job?.cancel(); } catch { /* gone */ }
        f.job = null;
        if (f.drawnAt) { f.canvas.width = 0; f.canvas.height = 0; f.drawnAt = 0; f.el.classList.remove('is-drawn'); }
      }
      recovering = false;
      for (const n of [...wanted]) draw(n, true);
    } catch {
      /* the pages stay as empty frames; scrolling again tries once more */
    } finally {
      recovering = false;
    }
  }
  function draw(n, force = false) {
    const f = frames[n - 1];
    if (!f || !pdf) return;
    if (f.job) {
      if (!force && f.pending === pageW) return;
      f.job.cancel();
      f.job = null;
    }
    if (f.drawnAt === pageW && !force) return;
    wanted.add(n);
    if (!queue.includes(n)) queue.push(n);
    pump();
  }
  function release(n) {
    const f = frames[n - 1];
    wanted.delete(n);
    if (!f) return;
    f.job?.cancel();
    f.job = null;
    if (f.drawnAt) {
      // A zero-sized canvas gives its pixels back to the phone at once.
      f.canvas.width = 0;
      f.canvas.height = 0;
      f.drawnAt = 0;
      f.el.classList.remove('is-drawn');
    }
  }
  function watch() {
    io?.disconnect();
    io = new IntersectionObserver((entries) => {
      const seen = entries.filter((e) => e.isIntersecting).map((e) => Number(e.target.dataset.n)).sort((a, b) => a - b);
      for (const e of entries) {
        const n = Number(e.target.dataset.n);
        if (!e.isIntersecting) release(n);
      }
      // Nearest the middle of the screen first.
      const mid = scroller.getBoundingClientRect().top + scroller.clientHeight / 2;
      seen.sort((a, b) => Math.abs(frames[a - 1].el.getBoundingClientRect().top - mid) - Math.abs(frames[b - 1].el.getBoundingClientRect().top - mid));
      seen.forEach((n) => draw(n));
    }, { root: scroller, rootMargin: RENDER_AHEAD });
    for (const f of frames) io.observe(f.el);
  }

  // ---- the lamp -----------------------------------------------------------------------------
  function paintLamp() {
    for (const e of lampEls) e.remove();
    lampEls = [];
    if (!sentence || !doc) return null;
    const segs = lampSegments(doc.blocks[sentence.blockIndex], sentence.start, sentence.end);
    for (const s of segs) {
      const f = frames[s.page - 1];
      if (!f) continue;
      const size = sizeOf(s.page);
      const padY = Math.max(1, s.h * 0.12);
      const bar = h('span', { class: 'lamp-bar' });
      bar.style.cssText = `left:${((s.x - 1) / size.w) * 100}%;top:${((s.y - padY) / size.h) * 100}%;width:${((s.w + 2) / size.w) * 100}%;height:${((s.h + padY * 2) / size.h) * 100}%`;
      f.lamp.append(bar);
      lampEls.push(bar);
    }
    return segs[0] ?? null;
  }
  /** Where the first line of the lamp is, relative to the top of the scroller's content, or null. */
  function lampTarget(first) {
    if (first) {
      const f = frames[first.page - 1];
      const size = sizeOf(first.page);
      const k = pageW / size.w;
      return { top: f.el.offsetTop + first.y * k, bottom: f.el.offsetTop + (first.y + first.h) * k, left: f.el.offsetLeft + first.x * k, right: f.el.offsetLeft + (first.x + first.w) * k };
    }
    const page = map?.pageOfSentence[sentenceIndex];
    const f = page && frames[page - 1];
    return f ? { top: f.el.offsetTop, bottom: f.el.offsetTop + 24, left: f.el.offsetLeft, right: f.el.offsetLeft + pageW } : null;
  }
  function scrollToLamp(force) {
    const first = paintLampSegs;
    const t = lampTarget(first);
    if (!t) return;
    const H = scroller.clientHeight;
    const rel = t.top - scroller.scrollTop;
    const inComfort = rel >= 8 && t.bottom - scroller.scrollTop <= H * 0.55;
    let top = scroller.scrollTop;
    let left = scroller.scrollLeft;
    if (force || !inComfort) top = Math.max(0, t.top - H / 3);
    if (zoom > 1 && (t.left < scroller.scrollLeft || t.right > scroller.scrollLeft + scroller.clientWidth)) left = Math.max(0, t.left - 24);
    if (top === scroller.scrollTop && left === scroller.scrollLeft) return;
    programmaticUntil = performance.now() + 700;
    scroller.scrollTo({ top, left, behavior: reduce?.matches ? 'auto' : 'smooth' });
  }
  let paintLampSegs = null;

  function lampVisible() {
    const t = lampTarget(paintLampSegs);
    if (!t) return true;
    return t.bottom > scroller.scrollTop && t.top < scroller.scrollTop + scroller.clientHeight;
  }
  function setAway(next) {
    if (away === next) return;
    away = next;
    cb.onAway(next);
  }

  // ---- page indicator -----------------------------------------------------------------------
  function currentPage() {
    const y = scroller.scrollTop + scroller.clientHeight / 3;
    let at = 1;
    for (const f of frames) {
      if (f.el.offsetTop <= y) at = f.n;
      else break;
    }
    return at;
  }
  function showIndicator() {
    if (!frames.length) return;
    const n = currentPage();
    indicator.textContent = `Page ${n} of ${frames.length}`;
    indicator.classList.add('is-on');
    clearTimeout(fade);
    fade = setTimeout(() => indicator.classList.remove('is-on'), 1300);
    cb.onPage?.(n, frames.length);
  }
  scroller.addEventListener('scroll', () => {
    showIndicator();
    if (performance.now() < programmaticUntil || !sentence) return;
    setAway(!lampVisible());
  }, { passive: true });

  // ---- taps and double taps -------------------------------------------------------------------
  let lastTap = { t: 0, x: 0, y: 0 };
  let tapTimer = 0;
  function tapAt(x, y) {
    const frame = document.elementsFromPoint?.(x, y).find((n) => n.classList?.contains('pg'));
    if (frame) {
      const r = frame.getBoundingClientRect();
      const n = Number(frame.dataset.n);
      const s = sizeOf(n);
      const hit = hitLine(rectIndex, n, ((x - r.left) / r.width) * s.w, ((y - r.top) / r.height) * s.h, (14 / r.width) * s.w);
      if (hit) return cb.onTap(hit.blockIndex, hit.offset);
    }
    cb.onBlank();
  }
  scroller.addEventListener('click', (e) => {
    const now = performance.now();
    const near = Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40;
    if (now - lastTap.t < DOUBLE_TAP_MS && near) {
      clearTimeout(tapTimer);
      lastTap = { t: 0, x: 0, y: 0 };
      toggleZoom(e.clientX, e.clientY);
      return;
    }
    lastTap = { t: now, x: e.clientX, y: e.clientY };
    const { clientX, clientY } = e;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => tapAt(clientX, clientY), DOUBLE_TAP_MS);
  });
  function toggleZoom(cx, cy) {
    const box = scroller.getBoundingClientRect();
    const fx = (scroller.scrollLeft + cx - box.left) / scroller.scrollWidth;
    const fy = (scroller.scrollTop + cy - box.top) / scroller.scrollHeight;
    zoom = zoom > 1 ? 1 : 2;
    column.classList.toggle('is-zoomed', zoom > 1);
    layout();
    scroller.scrollLeft = fx * scroller.scrollWidth - (cx - box.left);
    scroller.scrollTop = fy * scroller.scrollHeight - (cy - box.top);
    showIndicator();
  }

  new ResizeObserver(() => layout()).observe(scroller);

  // ---- public ---------------------------------------------------------------------------------
  function teardown() {
    token++;
    clearTimeout(tapTimer);
    io?.disconnect();
    io = null;
    for (const f of frames) f.job?.cancel();
    frames = [];
    wanted = new Set();
    queue = [];
    busy = 0;
    column.replaceChildren();
    lampEls = [];
    const old = pdf;
    pdf = null;
    source = null;
    recovering = false;
    old?.destroy().catch(() => {});
  }

  return {
    el,
    get isOpen() { return Boolean(pdf); },
    get zoomed() { return zoom > 1; },
    /** Loads the PDF and builds the page frames. Rejects when the file can't be drawn. */
    async open({ bytes, doc: d, pageSizes }) {
      teardown();
      const t = token;
      doc = d;
      map = buildPageMap(d);
      rectIndex = indexRects(d.blocks);
      sizes = Array.isArray(pageSizes) ? pageSizes.map((s) => (s?.w > 0 && s?.h > 0 ? s : null)) : [];
      zoom = 1;
      column.classList.remove('is-zoomed');
      source = bytes;
      fails = 0;
      recovering = false;
      // The renderer loads in its own worker. A file it cannot start on ends here, so the reader shows the text instead.
      const mod = await withTimeout(loadRenderer(), OPEN_LIMIT_MS, 'The page renderer');
      const loaded = await withTimeout(mod.loadPdf(bytes), OPEN_LIMIT_MS, 'The page renderer', (late) => late.destroy().catch(() => {}));
      if (t !== token) { loaded.destroy().catch(() => {}); return; }
      pdf = loaded;
      // Page shapes the parser did not give: the first page stands in for the rest until each is drawn.
      if (!sizes.some(Boolean)) sizes = [await withTimeout(loaded.size(1), OPEN_LIMIT_MS, 'The first page')];
      frames = Array.from({ length: loaded.numPages }, (_, i) => {
        const n = i + 1;
        const canvas = h('canvas', { class: 'pg-canvas', attrs: { 'aria-hidden': 'true' } });
        const lamp = h('div', { class: 'pg-lamp', attrs: { 'aria-hidden': 'true' } });
        const frame = h('div', { class: 'pg', data: { n }, attrs: { role: 'img', 'aria-label': `Page ${n} of ${loaded.numPages}` } }, canvas, lamp);
        return { n, el: frame, canvas, lamp, job: null, drawnAt: 0, pending: 0 };
      });
      column.append(...frames.map((f) => f.el));
      layout();
      watch();
      paintLampSegs = paintLamp();
    },
    setNight(on) {
      el.classList.toggle('is-night', on);
    },
    /** The lamp follows the sentence being read; the view scrolls to keep it in sight unless the reader has wandered off. */
    setSentence(s, index, { autoscroll = true } = {}) {
      sentence = s;
      sentenceIndex = index;
      if (!pdf) return;
      paintLampSegs = paintLamp();
      if (autoscroll && !away && !el.hidden) scrollToLamp(false);
    },
    returnToCurrent() {
      setAway(false);
      if (pdf) scrollToLamp(true);
    },
    resetAway() {
      away = false;
    },
    scrollToPage(n, smooth = false) {
      const f = frames[Math.min(frames.length, Math.max(1, n)) - 1];
      if (!f) return;
      programmaticUntil = performance.now() + 700;
      scroller.scrollTo({ top: Math.max(0, f.el.offsetTop - PAD), behavior: smooth && !reduce?.matches ? 'smooth' : 'auto' });
      showIndicator();
    },
    /** Called when the view is shown, so layout and lamp are right even if the window changed while hidden. */
    show() {
      layout();
      if (pdf) {
        paintLampSegs = paintLamp();
        scrollToLamp(true);
      }
    },
    get pageCount() { return frames.length; },
    currentPage,
    close: teardown,
  };
}
