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

import { countBad, stripBad, despace } from './pdf-text.js';
import { taggedSeq } from './pdf-tagged.js';
import { buildLines, extractToc, repairDropCaps, joinSplitLines, groupBlocks, readingOrder, bodySize, countColumns, looksLikeColumns } from './pdf-order.js';

import { LAYOUT_VERSION } from './layout-version.js';
export { LAYOUT_VERSION };

const HEAD_BAND = 0.09;          // top and bottom 9% of a page: where running headers live
const REFS_RE = /^(\d+\.?\s*)?(references|bibliography|works cited|literature cited|sources|endnotes|notes|reference list)\s*:?$/i;
const ABSTRACT_RE = /^(abstract|summary|executive summary)\s*:?$/i;
// A jump line at the foot of a column: "CONTINUED PAGE 7", "Continued on page 7".
const JUMP_RE = /^\(?(continued|cont\.?)\s+(on|from)?\s*(page|p\.)\s*\d+\)?\.?$/i;
const CAPTION_RE = /^(figure|fig\.|table|map|chart|exhibit|photo|image|plate|diagram|graph)\s*[\dIVX]+[a-z]?\b/i;

// ---------- per page: markers ----------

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

// ---------- tables ----------

// A row is "tabular" when it breaks into three or more cells with wide gaps
// and the cells are short. Two-column prose gives two long segments per row,
// so it never qualifies. Tables are shown as cards, never read as prose: the
// Toronto inclusionary zoning scan read as word salad.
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
    // Figures: images on the page, unless it is a scan read by OCR (the whole
    // page is one image then). Text lying on an image (map labels, chart
    // text) belongs to the figure, not the prose. An image that carries real sentences is a
    // backdrop, and its text stays prose.
    const ocrPage = pg.items.some((i) => i.font === 'ocr');
    const rawFigs = ocrPage ? [] : (pg.images || []).filter((f) => f.w * f.h < pg.W * pg.H * 0.85).map((f) => ({ ...f, labels: [] }));
    const centreIn = (f, i) => { const cx = i.x + i.w / 2, cy = i.y + i.size * 0.3; return cx >= f.x - 2 && cx <= f.x + f.w + 2 && cy >= f.y - 2 && cy <= f.y + f.h + 2; };
    const figures = rawFigs.filter((f) => pg.items.filter((i) => centreIn(f, i) && i.s.trim().length >= 30).length < 6);
    const onFigure = (i) => figures.find((f) => centreIn(f, i));
    for (const i of pg.items) { const f = onFigure(i); if (f) f.labels.push(i.s); }
    const loose = pg.items.filter((i) => !onFigure(i));
    // Narrow prose columns look like a table row by row: check for columns before looking for tables.
    const columns = looksLikeColumns(buildLines({ ...pg, items: loose }, figures), pg.H, HEAD_BAND);
    const tables = columns ? [] : tableRegions({ ...pg, items: loose });
    const inTable = (i) => tables.some((t) => i.y <= t.top && i.y >= t.bottom);
    const prose = { ...pg, items: stripMarkers(loose.filter((i) => !inTable(i))) };
    const tableNodes = tables.map((t) => ({ kind: 'table', table: t, t: t.top, b: t.bottom, x0: Math.min(...t.rows.map((r) => r.cells[0].x0)), x1: Math.max(...t.rows.map((r) => r.cells[r.cells.length - 1].x1)) }));
    const figNodes = figures.map((f) => ({ kind: 'figure', fig: f, t: f.y + f.h, b: f.y, x0: f.x, x1: f.x + f.w }));
    let seq = null;
    const tg = taggedSeq(pg, prose.items, figures, HEAD_BAND);
    let flat;
    if (tg) {
      // Tagged page: the author's order. Tables and figures slot in by their place on the page.
      stats.taggedPages = (stats.taggedPages || 0) + 1;
      stats.tagged = true;
      seq = tg.seq;
      let all = seq.flatMap((n) => n.lines);
      const toc = extractToc(all, pg.W, pg.H, HEAD_BAND);
      if (toc) {
        let at = -1;
        seq = seq.map((n, k) => { if (at < 0 && n.lines.some((l) => toc.lines.has(l))) at = k; n.lines = n.lines.filter((l) => !toc.lines.has(l)); return n; }).filter((n) => n.lines.length);
        seq.splice(Math.max(0, Math.min(at, seq.length)), 0, { kind: 'toc', toc, t: toc.t, b: toc.b, x0: toc.x0, x1: toc.x1 });
      }
      joinSplitLines(seq);
      for (const tn of tableNodes) {
        const k = seq.findIndex((n) => n.kind === 'text' && n.t < tn.t && Math.min(n.x1, tn.x1) - Math.max(n.x0, tn.x0) > 2);
        seq.splice(k < 0 ? seq.length : k, 0, tn);
      }
      seq.push(...figNodes);
      flat = seq.flatMap((n) => (n.kind === 'text' ? n.lines : []));
      const cols = countColumns(groupBlocks(flat, figures), flat);
      if (cols >= 2) { stats.twoColumnPages++; if (cols >= 3) stats.threeColumnPages = (stats.threeColumnPages || 0) + 1; }
    } else {
      const all = buildLines(prose, figures);
      const toc = extractToc(all, pg.W, pg.H, HEAD_BAND);
      flat = toc ? all.filter((l) => !toc.lines.has(l)) : all;
      const blocks = groupBlocks(flat, figures);
      const cols = countColumns(blocks, flat);
      if (cols >= 2) { stats.twoColumnPages++; if (cols >= 3) stats.threeColumnPages = (stats.threeColumnPages || 0) + 1; }
      const nodes = [...blocks, ...tableNodes, ...(toc ? [{ kind: 'toc', toc, t: toc.t, b: toc.b, x0: toc.x0, x1: toc.x1 }] : []), ...figNodes];
      seq = readingOrder(nodes, bodySize(flat));
    }
    repairDropCaps(seq, bodySize(flat));
    const lines = seq.flatMap((n) => (n.kind === 'text' ? n.lines : []));
    return { pg, scan, lines, tables, figures, seq };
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

    // Tables and figures become one card each, placed in the page's reading order.
    const cardOf = new Map();
    for (const t of p.tables) cardOf.set(t, {
      kind: 'table', page: pg.n, y: t.top,
      text: t.rows.map((r) => r.cells.map((c) => c.t.trim()).join(' | ')).join('\n'),
      bbox: { page: pg.n, x: 0, y: t.bottom, w: pg.W, h: t.top - t.bottom },
      rowRects: t.rows.map((r) => {
        const x0 = Math.min(...r.cells.map((c) => c.x0)), x1 = Math.max(...r.cells.map((c) => c.x1));
        return { page: pg.n, ...box(pg.H, x0, x1, r.y, Math.max(...r.parts.map((q) => q.size))) };
      }),
    });
    stats.tables += p.tables.length;
    for (const f of p.figures) cardOf.set(f, { kind: 'figure', page: pg.n, y: f.y + f.h, text: f.labels.join(' ').replace(/\s+/g, ' ').trim(), bbox: { page: pg.n, x: f.x, y: f.y, w: f.w, h: f.h } });
    stats.figures = (stats.figures || 0) + p.figures.length;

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
    const byCol = new Map();
    for (const l of kept) { if (!byCol.has(l.col)) byCol.set(l.col, []); byCol.get(l.col).push(l); }
    const right = { left: {} };
    for (const [c, ls] of byCol) {
      const x1 = ls.map((l) => l.x1).sort((a, b) => a - b), x0 = ls.map((l) => l.x0).sort((a, b) => a - b);
      right[c] = x1[Math.floor(x1.length * 0.9)];
      right.left[c] = x0[Math.floor(x0.length * 0.1)];
    }
    // Lines into paragraphs, in the page's reading order.
    const keep = new Set(kept);
    let para = null;
    const flush = () => { if (para) { push(finish(para, body, levelOf, bodyFont, boldLevel, pg.H)); para = null; } };
    for (const node of p.seq) {
      if (node.kind === 'toc') {
        // A boxed contents list is set aside: one 'contents' block per entry, with its page number.
        flush();
        for (const e of node.toc.entries) push({ kind: 'contents', page: pg.n, y: e.t, text: `${e.text}${e.page ? ` Page ${e.page}.` : ''}`, bbox: { page: pg.n, x: e.x0, y: e.b, w: e.x1 - e.x0, h: e.t - e.b } });
        continue;
      }
      if (node.kind !== 'text') { flush(); push(cardOf.get(node.table || node.fig)); continue; }
      for (const l of node.lines) {
        if (!keep.has(l)) continue;
        if (para && continues(para, l, body, right)) { add(para, l); continue; }
        flush();
        para = { lines: [l], page: pg.n, x0: l.x0, x1: l.x1, top: l.y, bottom: l.y, size: l.size, foot: l.foot, side: l.side, col: l.col, font: l.font, bold: l.bold, role: l.role };
      }
      flush();
    }
  }

  // Paragraphs that continue across a page or column break: the first block
  // of the new column starts lower-case and the last one did not end a sentence.
  const merged = [];
  for (const b of blocks) {
    const prev = merged[merged.length - 1];
    // (A short line of capitals, such as a date or a kicker, is not a paragraph that goes on.)
    const capsLine = prev && prev.text.length < 80 && prev.text.replace(/[^A-Za-z]/g, '').replace(/[^A-Z]/g, '').length >= prev.text.replace(/[^A-Za-z]/g, '').length * 0.7;
    if (prev && prev.kind === 'para' && b.kind === 'para' && !capsLine && Math.abs((prev.size ?? 0) - (b.size ?? 0)) < 0.9 && !/[.!?:;"”’)]$/.test(prev.text) && /^[a-z(]/.test(b.text)) {
      appendText(prev, b);
      prev.pages = [...new Set([...(prev.pages || [prev.page]), b.page])];
      continue;
    }
    merged.push(b);
  }

  for (const b of merged) if ((b.kind === 'heading' || b.kind === 'para') && b.text.length < 40 && JUMP_RE.test(b.text)) { b.kind = 'other'; delete b.level; delete b.bodyHead; }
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
      else if (/(\.\s?){5,40}\s*[\divx]+\s*$/i.test(b.text) || /(\.\s?){5,40}\s*[\divx]+\s/i.test(b.text)) b.kind = 'contents';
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
  // A references section with no heading of its own (seen in a real textbook chapter)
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
  // One tagged paragraph is one paragraph.
  if (l.tag != null && l.tag === last.tag && l.foot === para.foot) return true;
  // A paragraph's first line runs the full column width. A short first line
  // with no closing punctuation is a subheading, whatever its font
  // ("Revitalization or Gentrification?" in the Stark paper shares a font id
  // with the paragraph under it).
  // Two guards learned from real documents: a next line starting lower-case continues a
  // sentence (Globe: "...as “landed" / "aristocrats"), and the break only
  // counts if the next line's first word would have fitted on this one.
  if (para.lines.length === 1 && Math.abs(last.size - body) < 0.9 && !/^[a-z]/.test(l.text) &&
      !/[.,;:]$/.test(last.text) && /^[A-Z0-9"“‘']/.test(last.text) && last.text.split(' ').length <= 14 &&
      last.x0 < (right.left[last.col] ?? last.x0) + last.size * 1.5) {
    const perChar = (l.x1 - l.x0) / Math.max(1, l.text.length);
    const nextWord = (l.text.split(' ')[0].length + 1) * perChar;
    if ((right[last.col] ?? last.x1) - last.x1 > nextWord + last.size * 1.5) { para.lead = true; return false; }
  }
  if (l.foot !== para.foot) return false;
  // A short bold line on its own is a heading: it neither continues the text above nor takes the
  // text below ("Keywords:" bold inside a line of body text never gets here, the line is mixed).
  if (l.bold !== last.bold && (l.bold ? l.text.length < 100 && !/[.,;]$/.test(l.text) : last.text.length < 100 && !/[.,;]$/.test(last.text))) return false;
  // A numbered section label ("2.1 Methods", "Part II") is a line of its own.
  if (isSectionLabel(l.text) || (para.lines.length === 1 && isSectionLabel(last.text))) return false;
  if (l.side !== last.side) return false;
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
  // Roles the author tagged: a real heading, a caption, a note.
  const role = para.role || '';
  if (/^H[1-6]$/.test(role) && text.length < 300) { b.kind = 'heading'; b.level = +role[1]; delete b.bodyHead; }
  else if (role === 'Title' && text.length < 300) { b.kind = 'heading'; b.level = 1; delete b.bodyHead; }
  else if (role === 'Caption') b.kind = 'caption';
  else if (role === 'Note' || role === 'FENote') b.foot = true;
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
