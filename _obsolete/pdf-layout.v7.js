// SPDX-License-Identifier: GPL-3.0-or-later
// Ported from an earlier PDF reading app by the same author (parse/layout.js).

// Tier 1 layout: turn raw PDF text items into an ordered list of blocks.
//
// Tuned against a set of real papers, staff reports and magazine PDFs in an early spike.
// The one lesson that shaped this file: find column gutters from the
// individual text items FIRST, then build lines that never cross a gutter.
// Building lines first merged the two columns of the Stark paper into
// sentences that ran straight across the page.
//
// Input: pages from extract.js. Output: { blocks, sections, stats }.
// Pure functions, no DOM, no PDF.js: runs in the worker and in Node tests.

import { countBad, stripBad, despace, isSpacedRun } from './pdf-text.js';

export const LAYOUT_VERSION = 7;

const HEAD_BAND = 0.09;          // top and bottom 9% of a page: where running headers live
const REFS_RE = /^(\d+\.?\s*)?(references|bibliography|works cited|literature cited|sources|endnotes|notes|reference list)\s*:?$/i;
const ABSTRACT_RE = /^(abstract|summary|executive summary)\s*:?$/i;
const CAPTION_RE = /^(figure|fig\.|table|map|chart|exhibit|photo|image|plate|diagram|graph)\s*[\dIVX]+[a-z]?\b/i;

// ---------- per page: gutter, lines ----------

// Join items that touch on the same baseline. A ligature ("ff", "Th") breaks
// a line into pieces with no gap between them; a real column gutter is at
// least half a character wide.
function runs(items) {
  const sorted = items.slice().sort((a, b) => b.y - a.y || a.x - b.x);
  const out = [];
  for (const i of sorted) {
    const r = out[out.length - 1];
    if (r && Math.abs(r.y - i.y) < Math.max(1.5, i.size * 0.3) && i.x >= r.x + r.w - 1 && i.x - (r.x + r.w) < i.size * 0.5) {
      r.w = i.x + i.w - r.x; r.s += i.s;
    } else out.push({ ...i });
  }
  return out;
}

// Footnote and citation markers that PDF.js returns as separate small items raised above the
// baseline of the word before them: "growth.12 The" must read "growth. The". Author-year
// citations "(Smith, 2019)" are ordinary text and stay.
const MARKER_RE = /^[\[(]?\d{1,3}(\s*[,\u2013-]\s*\d{1,3})*[\])]?$/;
function stripMarkers(items) {
  const marks = items.filter((i) => i.s.trim().length <= 9 && MARKER_RE.test(i.s.trim()));
  if (!marks.length) return items;
  const drop = new Set();
  for (const m of marks) {
    const lift = (p) => m.y - p.y;
    const before = items.find((p) => p !== m && m.size <= p.size * 0.75 && p.x + p.w <= m.x + 2 && m.x - (p.x + p.w) < p.size * 0.6 &&
      lift(p) > p.size * 0.15 && lift(p) < p.size * 0.9 && /\S/.test(p.s));
    if (before) drop.add(m);
  }
  return drop.size ? items.filter((i) => !drop.has(i)) : items;
}

function findGutter(page) {
  const { W, H } = page;
  const body = runs(page.items.filter((i) => i.y > H * HEAD_BAND && i.y < H * (1 - HEAD_BAND)));
  if (body.length < 30) return null;
  return scanGutter(body, body.length, W * 0.3, W * 0.7, W, 0);
}

// The best clear vertical line between xMin and xMax, or null. `corridor` is 0 for the first
// gutter (the original rule, tuned in Phase 1) and half a corridor width for a second one.
function scanGutter(body, n, xMin, xMax, W, corridor) {
  // A full-width abstract or title above the columns crosses the gutter, so
  // only crossings INSIDE the vertical band the columns occupy count against
  // it (Phase 1: page 1 of the Stark paper).
  let best = null;
  for (let x = xMin; x <= xMax; x += W / 300) {
    const crossing = [];
    let L = 0, R = 0, loL = Infinity, hiL = -Infinity, loR = Infinity, hiR = -Infinity;
    for (const i of body) {
      const across = corridor ? i.x < x + corridor && i.x + i.w > x - corridor : i.x < x - 1 && i.x + i.w > x + 1;
      if (across) crossing.push(i);
      // Ligature fragments ("ff", "Th") split full-width lines into tiny
      // items; they must not stretch a column's extent (Stark, page 1).
      else if (i.s.trim().length < 4) continue;
      else if (i.x + i.w <= x) { L++; loL = Math.min(loL, i.y); hiL = Math.max(hiL, i.y); }
      else { R++; loR = Math.min(loR, i.y); hiR = Math.max(hiR, i.y); }
    }
    if (L < n * 0.15 || R < n * 0.15) continue;
    // A crossing only counts when both columns carry on above AND below it.
    const top = Math.min(hiL, hiR), bottom = Math.max(loL, loR);
    const inside = crossing.filter((i) => i.y < top && i.y > bottom).length;
    const score = inside / n;
    if (score < 0.04 && (!best || score < best.score)) best = { x, score };
  }
  return best ? best.x : null;
}

// Up to two gutters (three-column newsletters and magazine pages): the best one first, then the
// same item-based search on each side of it. Returns an ascending list, or null for one column.
function findGutters(page) {
  const first = findGutter(page);
  if (first == null) return null;
  const { W, H } = page;
  const body = runs(page.items.filter((i) => i.y > H * HEAD_BAND && i.y < H * (1 - HEAD_BAND)));
  const found = [first];
  const regions = [[0, first], [first, W]];
  let best = null;
  for (const [lo, hi] of regions) {
    const inside = body.filter((i) => i.x >= lo - 1 && i.x + i.w <= hi + 1);
    if (inside.length < 30 || hi - lo < W * 0.4) continue;
    const g = scanGutter(inside, inside.length, lo + (hi - lo) * 0.25, hi - (hi - lo) * 0.25, W, W * 0.012);
    if (g != null && (!best || inside.length > best.n)) best = { g, n: inside.length };
  }
  if (best) found.push(best.g);
  return found.sort((x, y) => x - y);
}

function buildLines(page, gutters) {
  // 0 = crosses a gutter; otherwise the column number, 1 from the left.
  const side = (i) => {
    if (!gutters) return 0;
    for (let k = 0; k < gutters.length; k++) {
      if (i.x + i.w <= gutters[k] + 1) return k + 1;
      if (i.x < gutters[k] - 1) return 0;
    }
    return gutters.length + 1;
  };
  const items = page.items.slice().sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const it of items) {
    const sd = side(it);
    let ln = null;
    for (let k = lines.length - 1; k >= 0 && k >= lines.length - 12; k--) {
      const l = lines[k];
      if ((sd === 0 || l.side === sd || l.side === 0) && Math.abs(l.y - it.y) < Math.max(2, it.size * 0.4) &&
          (it.x >= l.x1 - 2 ? it.x - l.x1 < it.size * 3 : true)) { ln = l; break; }
    }
    if (!ln) { ln = { side: sd, y: it.y, x0: it.x, x1: it.x + it.w, parts: [], size: it.size, page: page.n }; lines.push(ln); }
    ln.parts.push(it);
    ln.x0 = Math.min(ln.x0, it.x); ln.x1 = Math.max(ln.x1, it.x + it.w);
    ln.size = Math.max(ln.size, it.size);
  }
  for (const l of lines) {
    l.parts.sort((a, b) => a.x - b.x);
    // Letter-spaced running heads ("I M F G", "P a p e r s", "o n"): a short run of single letters
    // beside letter-spaced text is part of it, so "o n" becomes "on".
    for (let again = true; again;) {
      again = false;
      l.parts.forEach((p, k) => {
        if (!p.ls && isSpacedRun(p.s) && (l.parts[k - 1]?.ls || l.parts[k + 1]?.ls)) { p.s = p.s.replace(/ /g, ''); p.ls = true; again = true; }
      });
    }
    let t = '', prevEnd = null, prevPart = null;
    l.segments = 1;
    for (const p of l.parts) {
      const gap = prevEnd == null ? 0 : p.x - prevEnd;
      if (prevEnd != null && gap > p.size * 1.5) l.segments++;
      // Separate letter-spaced items are separate words, whatever the gap.
      if (prevEnd != null && (gap > p.size * 0.15 || p.ls || prevPart?.ls) && !t.endsWith(' ') && !p.s.startsWith(' ') && p.s) t += ' ';
      t += p.s; prevEnd = p.x + p.w; prevPart = p;
    }
    // Glyphs with no Unicode mapping were stripped from the items. A line that lost a quarter or
    // more of its characters is unreliable; it is dropped later and counted.
    l.bad = l.parts.reduce((n, p) => n + (p.bad || 0), 0);
    const rawLen = l.parts.reduce((n, p) => n + (p.raw ?? p.s.length), 0);
    l.unreadable = l.bad > 0 && l.bad / Math.max(1, rawLen) > 0.25;
    const shown = l.parts.reduce((n, p) => n + p.s.length, 0);
    l.bold = shown > 0 && l.parts.reduce((n, p) => n + (p.bold ? p.s.length : 0), 0) / shown >= 0.8;
    l.text = t.replace(/\s+/g, ' ').trim();
    // Size of the dominant text on the line, not the biggest glyph (a drop cap
    // or a superscript should not turn a body line into a heading).
    const bySize = new Map();
    for (const p of l.parts) bySize.set(Math.round(p.size * 2) / 2, (bySize.get(Math.round(p.size * 2) / 2) || 0) + p.s.length);
    l.size = [...bySize].sort((a, b) => b[1] - a[1])[0][0];
    const byFont = new Map();
    for (const p of l.parts) byFont.set(p.font, (byFont.get(p.font) || 0) + p.s.length);
    l.font = [...byFont].sort((a, b) => b[1] - a[1])[0][0];
    // One font all the way along (bar a stray character or two): an italic case name inside a
    // sentence makes a line of body text, not a heading.
    l.pure = l.parts.filter((p) => p.font !== l.font && p.s.trim().length > 2).length === 0;
    l.h = l.size;
  }
  return lines.filter((l) => l.text || l.unreadable);
}

// Reading order: full-width lines split the page into bands; within a band,
// the left column is read before the right.
function order(lines, gutters) {
  const sorted = lines.slice().sort((a, b) => b.y - a.y || a.x0 - b.x0);
  if (!gutters) return sorted;
  const col = (l) => gutters.filter((g) => l.x0 >= g - 1).length;
  const out = []; let band = [];
  const flush = () => {
    for (let c = 0; c <= gutters.length; c++) out.push(...band.filter((l) => col(l) === c));
    band = [];
  };
  for (const l of sorted) {
    if (gutters.some((g) => l.x0 < g - 1 && l.x1 > g + 1)) { flush(); out.push(l); } else band.push(l);
  }
  flush();
  return out;
}

// Three narrow prose columns put three short cells on every row, which is what a table looks
// like. A page with two clear gutters and body lines that run to a few words each is columns.
function looksLikeColumns(page) {
  const gutters = findGutters(page);
  if (!gutters || gutters.length < 2) return false;
  const { H } = page;
  const lens = runs(page.items.filter((i) => i.y > H * HEAD_BAND && i.y < H * (1 - HEAD_BAND))).map((r) => r.s.trim().length).sort((a, b) => a - b);
  return lens.length >= 60 && lens[Math.floor(lens.length / 2)] >= 22;
}

// ---------- tables ----------

// A row is "tabular" when it breaks into three or more cells with wide gaps
// and the cells are short. Two-column prose gives two long segments per row,
// so it never qualifies. Tables are shown as cards, never read as prose: the
// Toronto inclusionary zoning scan read as word salad in Phase 0.
function tableRegions(page) {
  const rows = [];
  const items = page.items.slice().sort((a, b) => b.y - a.y || a.x - b.x);
  for (const it of items) {
    let r = rows.find((q) => Math.abs(q.y - it.y) < Math.max(2, it.size * 0.4));
    if (!r) { r = { y: it.y, parts: [] }; rows.push(r); }
    r.parts.push(it);
  }
  for (const r of rows) {
    r.parts.sort((a, b) => a.x - b.x);
    const cells = []; let cur = null;
    for (const p of r.parts) {
      if (cur && p.x - cur.x1 <= p.size * 1.5) { cur.t += ' ' + p.s; cur.x1 = p.x + p.w; }
      else { cur = { t: p.s, x0: p.x, x1: p.x + p.w }; cells.push(cur); }
    }
    const lens = cells.map((c) => c.t.trim().length).sort((a, b) => a - b);
    r.cells = cells;
    r.tab = cells.length >= 3 && lens[Math.floor(lens.length / 2)] < 28;
  }
  rows.sort((a, b) => b.y - a.y);
  // Runs of tabular rows, allowing two plain rows inside (wrapped cells).
  const regions = [];
  let start = -1, lastTab = -1;
  for (let k = 0; k <= rows.length; k++) {
    const r = rows[k];
    if (r && r.tab) { if (start < 0) start = k; lastTab = k; continue; }
    if (start >= 0 && (!r || k - lastTab > 2)) {
      const run = rows.slice(start, lastTab + 1);
      if (run.filter((q) => q.tab).length >= 4) {
        // Wrapped cells leave short two-cell rows under the grid; they belong
        // to it. Two-column prose also gives two cells, but long ones.
        let end = lastTab;
        const shortCells = (q) => q.cells.length >= 2 && q.cells.every((c) => c.t.trim().length < 40);
        while (rows[end + 1] && shortCells(rows[end + 1])) end++;
        const all = rows.slice(start, end + 1);
        regions.push({ top: all[0].y + 12, bottom: all[all.length - 1].y - 4, rows: all });
        k = end;
      }
      start = -1;
    }
  }
  return regions;
}

// ---------- item cleaning, geometry ----------

// Strip unmapped glyphs, join letter-spaced items, remember how much was lost.
function prepPage(pg) {
  const items = pg.items.map((i) => {
    const bad = countBad(i.s);
    let s = bad ? stripBad(i.s) : i.s;
    const d = despace(s);
    return { ...i, s: d ?? s, ls: d != null, bad, raw: i.s.replace(/\s/g, '').length };
  });
  return { ...pg, items };
}

const r2 = (n) => Math.round(n * 100) / 100;
// A line's box in PDF user-space units, origin top-left (PDF.js gives baselines from the bottom).
function box(H, x0, x1, baseline, size) {
  return { x: r2(x0), y: r2(H - (baseline + size * 0.85)), w: r2(x1 - x0), h: r2(size * 1.05) };
}
const lineRect = (l, H, text) => ({ page: l.page, ...box(H, l.x0, l.x1, l.y, l.size), start: 0, end: text.length });

// "harm-" + "less" joins; "Weston-" + "Mount" keeps its hyphen. Returns the joined text and where
// the second part starts, so character offsets stay exact.
function joinAt(a, b) {
  let head = a, sep = ' ';
  if (/[A-Za-z]-$/.test(a) && /^[a-z]/.test(b)) { head = a.slice(0, -1); sep = ''; }
  else if (/[A-Z]{2}-$/.test(a) && /^[A-Z]{2}/.test(b)) { head = a.slice(0, -1); sep = ''; }
  else if (/[A-Za-z]-$/.test(a)) sep = '';
  return { text: head + sep + b, headLen: head.length, bStart: head.length + sep.length };
}

// Appends block b's text and rects to block a (a.text, a.rects).
function appendText(a, b) {
  const j = joinAt(a.text, b.text);
  const last = a.rects?.[a.rects.length - 1];
  if (last && last.end > j.headLen) last.end = j.headLen;
  a.text = j.text;
  if (a.rects || b.rects) a.rects = [...(a.rects || []), ...(b.rects || []).map((r) => ({ ...r, start: r.start + j.bStart, end: r.end + j.bStart }))];
}

// ---------- document level ----------

const norm = (s) => s.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().toLowerCase();
const isPageNumber = (t) => /^((page|p\.)\s*)?[\divxlc]{1,5}(\s*(of|\/)\s*\d+)?$/i.test(t) || /^[-\u2013|•]\s*\d{1,4}\s*[-\u2013|•]$/.test(t);

export function layout(rawPages) {
  const pages = rawPages.map(prepPage);
  const stats = { pages: pages.length, textPages: 0, scanPages: [], ocrPages: [], twoColumnPages: 0, runningDropped: 0, pageNumbersDropped: 0, tables: 0, footnotes: 0, tagged: false, unreadable: 0 };
  const per = pages.map((pg) => {
    const scan = pg.items.length < 5;
    if (scan) { stats.scanPages.push(pg.n); return { pg, scan, lines: [], tables: [], figures: [] }; }
    stats.textPages++;
    if (pg.items.some((i) => i.font === 'ocr')) stats.ocrPages.push(pg.n);
    const tables = looksLikeColumns(pg) ? [] : tableRegions(pg);
    // Take table rows out before looking for a gutter: a grid of cells can
    // look like two columns.
    const inTable = (i) => tables.some((t) => i.y <= t.top && i.y >= t.bottom);
    // Figures: images on the page, unless it is a scan read by OCR (the whole
    // page is one image then). Text lying on an image (map labels, chart
    // text) belongs to the figure, not the prose.
    const ocrPage = pg.items.some((i) => i.font === 'ocr');
    const figures = ocrPage ? [] : (pg.images || []).filter((f) => f.w * f.h < pg.W * pg.H * 0.85).map((f) => ({ ...f, labels: [] }));
    const onFigure = (i) => figures.find((f) => i.x >= f.x - 2 && i.x + i.w <= f.x + f.w + 2 && i.y >= f.y - 2 && i.y <= f.y + f.h + 2);
    for (const i of pg.items) { const f = onFigure(i); if (f) f.labels.push(i.s); }
    const prose = { ...pg, items: stripMarkers(pg.items.filter((i) => !inTable(i) && !onFigure(i))) };
    const gutters = findGutters(prose);
    if (gutters) { stats.twoColumnPages++; if (gutters.length > 1) stats.threeColumnPages = (stats.threeColumnPages || 0) + 1; }
    const lines = order(buildLines(prose, gutters), gutters);
    return { pg, scan, lines, tables, figures, gutters };
  });

  // Body text size: the size carrying the most characters.
  const hist = new Map();
  for (const p of per) for (const l of p.lines) { if (l.unreadable) continue; const k = l.size; hist.set(k, (hist.get(k) || 0) + l.text.length); }
  const body = [...hist].sort((a, b) => b[1] - a[1])[0]?.[0] || 10;
  const fonts = new Map();
  for (const p of per) for (const l of p.lines) if (!l.unreadable) fonts.set(l.font, (fonts.get(l.font) || 0) + l.text.length);
  const bodyFont = [...fonts].sort((a, b) => b[1] - a[1])[0]?.[0] || '';

  // Running headers and footers: same text (numbers ignored) in the top or
  // bottom band on at least 40% of pages.
  const n = per.filter((p) => !p.scan).length;
  const seen = new Map();
  for (const p of per) {
    const mine = new Set();
    for (const l of p.lines) if (edge(l, p.pg)) { const k = norm(l.text); if (k && !mine.has(k)) { mine.add(k); seen.set(k, (seen.get(k) || 0) + 1); } }
  }
  const running = new Set([...seen].filter(([, c]) => n >= 2 && c >= Math.max(2, Math.ceil(n * 0.4))).map(([k]) => k));
  // An appendix or chapter can carry its own running header for a stretch of
  // pages: too few to reach 40% of a long report (CPPS: "2.0 Engagement
  // Overview" on 11 of 126 pages). The same text at the same height, near the
  // top or bottom of three or more pages, is a running header too.
  const place = (l, pg) => norm(l.text) + '@' + Math.round(l.y / 4);
  const nearEdge = (l, pg) => l.y > pg.H * 0.8 || l.y < pg.H * 0.12;
  const placed = new Map();
  for (const p of per) {
    const mine = new Set();
    for (const l of p.lines) if (nearEdge(l, p.pg) && l.text.length > 2) { const k = place(l, p.pg); if (!mine.has(k)) { mine.add(k); placed.set(k, (placed.get(k) || 0) + 1); } }
  }
  const runningAt = new Set([...placed].filter(([, c]) => c >= 3).map(([k]) => k));

  // Heading sizes: distinct sizes clearly above body, ranked.
  const headSizes = [...hist.keys()].filter((s) => s >= body * 1.12).sort((a, b) => b - a);
  // Bold or numbered headings at body size rank below every larger size.
  const boldLevel = Math.min(4, Math.min(3, headSizes.length) + 1);
  const levelOf = (size) => Math.min(3, Math.max(1, headSizes.findIndex((s) => Math.abs(s - size) < 0.6) + 1 || 3));

  const blocks = [];
  const push = (b) => { b.seq = blocks.length; blocks.push(b); return b; };

  for (const p of per) {
    const { pg } = p;
    if (p.scan) { push({ kind: 'scan', page: pg.n, text: '', tried: !!pg.ocrTried, bbox: { page: pg.n, x: 0, y: 0, w: pg.W, h: pg.H } }); continue; }

    // Tables and figures become one card each, placed in reading order by
    // their top edge.
    const tableBlocks = p.tables.map((t) => ({
      kind: 'table', page: pg.n, y: t.top,
      text: t.rows.map((r) => r.cells.map((c) => c.t.trim()).join(' | ')).join('\n'),
      bbox: { page: pg.n, x: 0, y: t.bottom, w: pg.W, h: t.top - t.bottom },
      rowRects: t.rows.map((r) => {
        const x0 = Math.min(...r.cells.map((c) => c.x0)), x1 = Math.max(...r.cells.map((c) => c.x1));
        return { page: pg.n, ...box(pg.H, x0, x1, r.y, Math.max(...r.parts.map((q) => q.size))) };
      }),
    }));
    stats.tables += tableBlocks.length;
    for (const f of p.figures) {
      tableBlocks.push({ kind: 'figure', page: pg.n, y: f.y + f.h, text: f.labels.join(' ').replace(/\s+/g, ' ').trim(), bbox: { page: pg.n, x: f.x, y: f.y, w: f.w, h: f.h } });
    }
    stats.figures = (stats.figures || 0) + p.figures.length;
    tableBlocks.sort((a, b) => b.y - a.y);

    // Drop running heads and page numbers; mark footnotes.
    const kept = [];
    let lowestBody = Infinity;
    for (const l of p.lines) if (!l.unreadable && l.size >= body * 0.9) lowestBody = Math.min(lowestBody, l.y);
    for (const l of p.lines) {
      if ((edge(l, pg) && running.has(norm(l.text))) || (nearEdge(l, pg) && runningAt.has(place(l, pg)))) { stats.runningDropped++; continue; }
      if (edge(l, pg) && isPageNumber(l.text)) { stats.pageNumbersDropped++; continue; }
      if (l.unreadable) { stats.unreadable++; continue; }
      l.foot = l.y < pg.H * 0.3 && l.y < lowestBody && l.size <= body * 0.88;
      kept.push(l);
    }

    // Where each column's text normally ends, to spot short lines.
    const right = {};
    for (const sd of [0, 1, 2, 3]) {
      const xs = kept.filter((l) => l.side === sd).map((l) => l.x1).sort((a, b) => a - b);
      right[sd] = xs.length ? xs[Math.floor(xs.length * 0.9)] : pg.W;
    }
    right.left = {};
    for (const sd of [0, 1, 2, 3]) {
      const xs = kept.filter((l) => l.side === sd).map((l) => l.x0).sort((a, b) => a - b);
      right.left[sd] = xs.length ? xs[Math.floor(xs.length * 0.1)] : 0;
    }
    // Lines into paragraphs.
    let para = null;
    const flush = () => { if (para) { push(finish(para, body, levelOf, bodyFont, boldLevel, pg.H)); para = null; } };
    let ti = 0;
    for (const l of kept) {
      while (ti < tableBlocks.length && tableBlocks[ti].y > l.y) { flush(); push(tableBlocks[ti++]); }
      if (para && continues(para, l, body, right)) { add(para, l); continue; }
      flush();
      para = { lines: [l], page: pg.n, x0: l.x0, x1: l.x1, top: l.y, bottom: l.y, size: l.size, foot: l.foot, side: l.side, font: l.font, bold: l.bold };
    }
    flush();
    while (ti < tableBlocks.length) push(tableBlocks[ti++]);
  }

  // Paragraphs that continue across a page or column break: the first block
  // of the new column starts lower-case and the last one did not end a sentence.
  const merged = [];
  for (const b of blocks) {
    const prev = merged[merged.length - 1];
    if (prev && prev.kind === 'para' && b.kind === 'para' && !/[.!?:;"”’)]$/.test(prev.text) && /^[a-z(]/.test(b.text)) {
      appendText(prev, b);
      prev.pages = [...new Set([...(prev.pages || [prev.page]), b.page])];
      continue;
    }
    merged.push(b);
  }

  mergeHeadings(merged);
  levelBodyHeadings(merged, boldLevel);

  // Section structure, abstract, references, captions.
  let inRefs = false, refLevel = 9, afterAbstract = false;
  const sections = [];
  for (const b of merged) {
    if (b.kind === 'heading') {
      if (REFS_RE.test(b.text)) { inRefs = true; refLevel = b.level; b.refsHeading = true; }
      else if (inRefs && b.level <= refLevel) inRefs = false;
      afterAbstract = ABSTRACT_RE.test(b.text);
      sections.push({ title: b.text, level: b.level, block: b });
      continue;
    }
    if (b.kind === 'para') {
      if (inRefs) b.kind = 'reference';
      // Contents pages: dotted leaders running to a page number.
      else if (/(\.\s?){5,}\s*[\divx]+\s*$/i.test(b.text) || /(\.\s?){5,}\s*[\divx]+\s/i.test(b.text)) b.kind = 'contents';
      // Text that is mostly outside the Latin alphabet in an English document:
      // either another language or a font with no text mapping (the Chinese
      // abstract in the Post-studentification paper came out as noise).
      else if (nonLatin(b.text) > 0.5) b.kind = nonLatin(b.text.normalize('NFKC')) > 0.5 ? 'other' : 'formula';
      else if (b.foot) { b.kind = 'footnote'; stats.footnotes++; }
      else if (CAPTION_RE.test(b.text)) b.kind = 'caption';
      // Charts drawn as vector graphics leave their data labels behind as
      // runs of bare numbers ("12.0% 22.0% 24.8% 34.2%", CPPS page 27).
      else if (mostlyNumbers(b.text)) b.kind = 'numbers';
      // The abstract is the first substantial paragraph after its heading;
      // journal sidebars ("Urban Studies", a DOI line) can sit in between.
      else if (afterAbstract && b.text.length > 200) { b.kind = 'abstract'; afterAbstract = false; }
      else if (/^abstract[:.\s]/i.test(b.text) && b.text.length > 200) b.kind = 'abstract';
    }
  }
  // Reference entries use hanging indents: an indented block continues the
  // entry above it.
  for (let k = merged.length - 1; k > 0; k--) {
    const b = merged[k], prev = merged[k - 1];
    if (b.kind === 'reference' && prev.kind === 'reference' && b.page === prev.page && b.side === prev.side &&
        b.bbox.x > prev.bbox.x + 4) {
      appendText(prev, b);
      merged.splice(k, 1);
    }
  }
  // A references section with no heading of its own (Phase 0: the Keil chapter)
  // is left alone rather than guessed at.

  merged.forEach((b, i) => { b.seq = i; delete b.foot; delete b.y; delete b.side; delete b.size; delete b.bodyHead; });
  // Point each section at its own heading block (titles can repeat).
  for (const s of sections) { s.seq = s.block.seq; delete s.block; }
  stats.references = merged.some((b) => b.refsHeading);
  stats.body = body;
  stats.running = [...running];
  const pageSizes = pages.map((p) => ({ w: p.W, h: p.H }));
  return { blocks: merged, sections: sections.filter((s) => s.seq >= 0), stats, pageSizes };
}

function mostlyNumbers(t) {
  const words = t.split(/\s+/).filter(Boolean);
  if (words.length < 4) return false;
  const num = words.filter((w) => /^[-+(]?[$]?\d[\d,.]*%?[)]?$/.test(w)).length;
  return num / words.length >= 0.7;
}

function nonLatin(t) {
  const letters = t.replace(/[\s\d\p{P}\p{S}]/gu, '');
  if (!letters.length) return 0;
  return letters.replace(/[\p{Script=Latin}]/gu, '').length / letters.length;
}

function edge(l, pg) { return l.y > pg.H * (1 - HEAD_BAND) || l.y < pg.H * HEAD_BAND; }

function continues(para, l, body, right) {
  const last = para.lines[para.lines.length - 1];
  // A paragraph's first line runs the full column width. A short first line
  // with no closing punctuation is a subheading, whatever its font
  // ("Revitalization or Gentrification?" in the Stark paper shares a font id
  // with the paragraph under it).
  // Two guards learned in Phase 1: a next line starting lower-case continues a
  // sentence (Globe: "...as “landed" / "aristocrats"), and the break only
  // counts if the next line's first word would have fitted on this one.
  if (para.lines.length === 1 && Math.abs(last.size - body) < 0.9 && !/^[a-z]/.test(l.text) &&
      !/[.,;:]$/.test(last.text) && /^[A-Z0-9"“‘']/.test(last.text) && last.text.split(' ').length <= 14 &&
      last.x0 < (right.left[last.side] ?? last.x0) + last.size * 1.5) {
    const perChar = (l.x1 - l.x0) / Math.max(1, l.text.length);
    const nextWord = (l.text.split(' ')[0].length + 1) * perChar;
    if ((right[last.side] ?? last.x1) - last.x1 > nextWord + last.size * 1.5) { para.lead = true; return false; }
  }
  if (l.foot !== para.foot) return false;
  // A short bold line on its own is a heading: it neither continues the text above nor takes the
  // text below ("Keywords:" bold inside a line of body text never gets here, the line is mixed).
  if (l.bold !== last.bold && (l.bold ? l.text.length < 100 && !/[.,;]$/.test(l.text) : last.text.length < 100 && !/[.,;]$/.test(last.text))) return false;
  // A numbered section label ("2.1 Methods", "Part II") is a line of its own.
  if (isSectionLabel(l.text) || (para.lines.length === 1 && isSectionLabel(last.text))) return false;
  if (l.side !== last.side && last.side !== 0 && l.side !== 0) return false;
  const gap = last.y - l.y;                      // baseline to baseline
  const lead = Math.max(last.size, l.size);
  if (gap <= 0 || gap > lead * 1.75) return false;
  if (Math.abs(l.size - para.size) > 0.9) return false;
  // A heading-sized line that closes a sentence ends the heading.
  if (para.size >= body * 1.12 && /[.!?]["\u201d\u2019)]?$/.test(last.text)) return false;
  // A short first line in another font, with no closing punctuation, is a
  // bold subheading at body size ("Revitalization or Gentrification?").
  if (para.lines.length === 1 && last.font !== l.font && last.text.length < 100 && !/[.,;:]$/.test(last.text)) return false;
  // A heading-sized line stands alone.
  if (para.size >= body * 1.12 && para.lines.length >= 3) return false;
  // First-line indent starts a new paragraph.
  if (l.x0 - para.x0 > lead * 0.9 && /[.!?:"”]$/.test(last.text)) return false;
  // A short line ending a sentence closes the paragraph.
  if (last.x1 < para.x1 - lead * 4 && /[.!?:"”]$/.test(last.text)) return false;
  // Bullets start new items.
  if (/^([•●▪◦‣\-\u2013]|\(?[a-z0-9]{1,3}[.)])\s/i.test(l.text) && !/^\d+\.\d/.test(l.text)) return false;
  return true;
}

const foot = (para) => !!para.foot;

function add(para, l) {
  para.lines.push(l);
  para.x0 = Math.min(para.x0, l.x0); para.x1 = Math.max(para.x1, l.x1); para.bottom = l.y;
}

const joinText = (a, b) => joinAt(a, b).text;

// "2.1 Methods", "3. Results", "Part II", "Appendix A": short, no closing punctuation.
const LABEL_RE = /^((\d+(\.\d+)+\.?|\d+\.|[IVX]+\.|[A-Z]\.)\s+[A-Z\u201c"]|(part|section|chapter|appendix)\s+([IVXLC]+|\d+|[A-Z])\b(?![a-z]))/;
const isSectionLabel = (t) => t.length < 120 && !/[.,;:]$/.test(t) && LABEL_RE.test(t) && !/^\d+\.\s+[A-Z][a-z]+\s+[a-z]+\s+[a-z]+\s+[a-z]+\s+[a-z]/.test(t);
const labelDepth = (t) => (/^\d+(\.\d+)+/.exec(t)?.[0].split('.').length ?? 1);

function finish(para, body, levelOf, bodyFont, boldLevel, H) {
  // Line texts are already single-spaced and trimmed, so offsets into the joined text are exact.
  const first = para.lines[0];
  const acc = { text: first.text, rects: [lineRect(first, H, first.text)] };
  for (let k = 1; k < para.lines.length; k++) {
    const l = para.lines[k];
    appendText(acc, { text: l.text, rects: [lineRect(l, H, l.text)] });
  }
  const text = acc.text;
  const b = {
    kind: 'para', page: para.page, text, rects: acc.rects, size: para.size, y: para.top, foot: para.foot, side: para.side,
    bbox: { page: para.page, x: para.x0, y: para.bottom, w: para.x1 - para.x0, h: para.top - para.bottom + para.size },
  };
  const short = text.length < 140 && para.lines.length <= 3 && !/[.,;]$/.test(text);
  const atBody = Math.abs(para.size - body) < 0.9;
  if (short && para.size >= body * 1.12) { b.kind = 'heading'; b.level = levelOf(para.size); }
  else if (para.bold && para.lines.every((l) => l.bold) && para.lines.length <= 2 && text.length < 110 && !/[.,;]$/.test(text) &&
           /^[A-Z0-9"\u201c\u2018']/.test(text) && para.size >= body * 0.9 && !foot(para)) { b.kind = 'heading'; b.level = boldLevel; b.bodyHead = true; }
  else if (para.lines.length === 1 && atBody && isSectionLabel(text)) { b.kind = 'heading'; b.level = boldLevel; b.bodyHead = true; }
  else if (para.lead && para.lines.length === 1) { b.kind = 'heading'; b.level = boldLevel; b.bodyHead = true; }
  else if (para.lines.length <= 2 && text.length < 110 && !/[.,;:]$/.test(text) && /^[A-Z"“‘']/.test(text) &&
           para.font !== bodyFont && Math.abs(para.size - body) < 0.9 && para.lines.every((l) => l.font === para.font && l.pure)) { b.kind = 'heading'; b.level = boldLevel; b.bodyHead = true; }
  else if (para.lines.length === 1 && text.length < 80 && !/[.,;:]$/.test(text) &&
           (/^(\d+(\.\d+)*\.?|[IVX]+\.|[A-Z]\.)\s+[A-Z]/.test(text) || REFS_RE.test(text) || ABSTRACT_RE.test(text) ||
            (/^[A-Z][A-Z0-9 ,&'’\-\u2013:]{3,}$/.test(text) && /[A-Z]{3}/.test(text)))) { b.kind = 'heading'; b.level = boldLevel; b.bodyHead = true; }
  if (b.kind === 'heading' && /^(ISBN|ISSN)\b/i.test(text)) { b.kind = 'para'; delete b.level; delete b.bodyHead; }
  return b;
}

// What gets read aloud by default. The reader's skip switches can widen this.
export const READ_BY_DEFAULT = new Set(['heading', 'para', 'abstract']);

// A title set over several lines comes out as one block per line; join the ones that belong
// together. A "By" byline is a paragraph, not a heading, and takes the author line under it.
function mergeHeadings(blocks) {
  const gapOf = (a, b) => a.bbox.y - b.y; // last baseline of a to first baseline of b
  for (let k = 0; k < blocks.length; k++) {
    const b = blocks[k];
    if (b.kind !== 'heading' || !/^by(\s|$)/i.test(b.text) || b.text.length > 80) continue;
    b.kind = 'para'; delete b.level;
    const nx = blocks[k + 1];
    // A lone "By" takes the author line under it.
    if (/^by$/i.test(b.text) && nx && nx.kind === 'heading' && nx.page === b.page && gapOf(b, nx) > 0 && gapOf(b, nx) < b.size * 2.5 && nx.text.length < 80 && !/[.!?]$/.test(nx.text)) {
      appendText(b, nx); b.bbox = { ...b.bbox, y: nx.bbox.y };
      blocks.splice(k + 1, 1);
    }
  }
  for (let k = blocks.length - 1; k > 0; k--) {
    const a = blocks[k - 1], b = blocks[k];
    if (a.kind !== 'heading' || b.kind !== 'heading' || a.page !== b.page || a.level !== b.level) continue;
    if (Math.abs(a.size - b.size) > 0.6 || a.side !== b.side) continue;
    const gap = gapOf(a, b);
    if (gap <= 0 || gap > Math.max(a.size, b.size) * 1.7) continue;
    if (/[.!?]["\u201d\u2019)]?$/.test(a.text) || isSectionLabel(b.text) || a.text.length > 200) continue;
    appendText(a, b);
    a.bbox = { ...a.bbox, y: b.bbox.y, h: a.bbox.h + (a.bbox.y - b.bbox.y) };
    blocks.splice(k, 1);
  }
}

// Headings at body size carry no size to rank them by. Numbering gives the depth ("2.1" is under
// "2"); an unnumbered one right after a numbered section is a sub-heading of it. Abstract,
// references and the front matter stay at the top of the body-size ranks.
function levelBodyHeadings(blocks, boldLevel) {
  let under = 0; // level of the last numbered heading, 0 when none is open
  for (const b of blocks) {
    if (b.kind !== 'heading' || !b.bodyHead) continue;
    if (REFS_RE.test(b.text) || ABSTRACT_RE.test(b.text)) { under = 0; b.level = boldLevel; continue; }
    if (isSectionLabel(b.text)) {
      b.level = Math.min(6, boldLevel + labelDepth(b.text) - 1);
      under = b.level;
    } else if (under) b.level = Math.min(6, under + 1);
    else b.level = boldLevel;
  }
}
