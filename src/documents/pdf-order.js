// SPDX-License-Identifier: GPL-3.0-or-later

// Reading order for one PDF page. Pure functions, no DOM, no PDF.js.
//
// The old approach found one or two global vertical gutters and cut every line at them. That
// fails on magazine and newsletter pages, where a photo spans some columns, a headline spans all
// of them and a sidebar sits beside an article: there is no straight gutter to find. This file
// works from local evidence instead:
//
//  1. Lines. Items on one baseline join only when the gap between them is small, or when the
//     lines above and below show no whitespace corridor at that spot. A line never crosses an
//     image, so four columns can no longer merge into one sentence.
//  2. Blocks. Consecutive lines that overlap horizontally, share a font size, keep a left edge
//     (or a centre) and sit within about 1.75 line heights of each other form a text block.
//  3. Nodes. Text blocks, tables and images are boxes on the page. Wide ones (a headline, an
//     abstract, a full-width table) split the page into bands, as in XY-Cut++ (Liu et al. 2025,
//     arXiv 2504.10258: wide elements are masked first so they are placed before the columns
//     under them). A large vertical gap across the whole width also starts a new band, which
//     keeps a second article from being read among the columns of the first.
//  4. Order. Inside a band the order is Breuel's topological sort (Breuel 2003, "High
//     performance document layout analysis"): A comes before B when they overlap horizontally
//     and A is higher, or when A is wholly left of B and no box spans the space between them. An
//     image is a box too, so text below a photo is read after the text above it.

import { isSpacedRun, repairDisplaySpaces, looksDisplay, isKnownWord } from './pdf-text.js';

// A short list marker or section number before a tab gap belongs to the text after it.
const MARKER_LEAD = /^(?:[•●▪◦‣·*\-–—]|\(?[A-Za-z0-9]{1,3}[.)]|\d+(?:\.\d+)+\.?)$/;

const WEEKDAY = /^(mon|tues|wednes|thurs|fri|satur|sun)day,?$/i;
const MONTH = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?$/i;
const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

// ---------- 1. lines from local evidence ----------

// Where a word break falls on a line. The gaps between neighbouring runs form two groups when a
// line is kerned or tracked display type: small ones inside words, larger ones between words. A
// clear jump between the groups sets the limit (never below 0.15 em); otherwise, and for lines
// with fewer than four gaps, the plain 0.15 em rule applies.
function wordGapLimit(parts) {
  const gaps = [];
  for (let k = 1; k < parts.length; k++) {
    const a = parts[k - 1], b = parts[k];
    if (/\s$/.test(a.s) || /^\s/.test(b.s)) continue;
    gaps.push(Math.max(0, b.x - (a.x + a.w)) / Math.max(a.size, b.size));
  }
  let limit = 0.15;
  if (gaps.length >= 4) {
    const g = gaps.slice().sort((x, y) => x - y);
    let jump = 0, at = -1;
    for (let k = 1; k < g.length; k++) if (g[k] - g[k - 1] > jump) { jump = g[k] - g[k - 1]; at = k; }
    if (at > 0 && jump >= 0.1 && g[at] >= g[at - 1] * 1.5) limit = Math.max(0.15, (g[at] + g[at - 1]) / 2);
  }
  return (p) => limit * p.size;
}

// Is there a whitespace corridor through x0..x1 on the lines above and below? Walk each way from
// the row until a line has no clear stretch there; count the lines with text on both sides and a
// clear stretch (about half an em, or most of the gap) inside the interval. The stretch need not
// span the whole interval: ragged-right and indented lines make the gap's edges differ row to row.
function corridorLines(rows, ri, x0, x1, size) {
  const need = Math.min(size * 0.55, (x1 - x0) * 0.6);
  let count = 0;
  for (const dir of [-1, 1]) {
    for (let j = ri + dir, steps = 0; rows[j] && steps < 3 && Math.abs(rows[j].y - rows[ri].y) < size * 4.5; j += dir, steps++) {
      const its = rows[j].items;
      // Longest clear stretch of x0..x1 on this row.
      let free = 0, at = x0;
      for (const i of its) {
        if (i.x + i.w <= x0 || i.x >= x1) continue;
        free = Math.max(free, i.x - at);
        at = Math.max(at, i.x + i.w);
      }
      free = Math.max(free, x1 - at);
      if (free < need) break;
      if (its.some((i) => i.x + i.w <= x1 - need) && its.some((i) => i.x >= x0 + need)) count++;
    }
  }
  return count;
}

function splitsHere(rows, ri, cur, b, figures) {
  const a = cur.parts[cur.parts.length - 1];
  const size = Math.max(a.size, b.size);
  const gap = b.x - cur.x1;
  // A drop cap or a lone display letter is not part of the small text beside it.
  if (Math.max(a.size, b.size) >= Math.min(a.size, b.size) * 2.2 && gap > Math.min(a.size, b.size) * 0.2) return true;
  if (gap <= size * 0.55) return false;
  if (gap >= size * 3) return true;
  if (figures.some((f) => f.y <= rows[ri].y && f.y + f.h >= rows[ri].y && f.x < b.x && f.x + f.w > cur.x1)) return true;
  // A bare page number set larger than the title beside it ("2  LAYING ...") is its own line.
  if (cur.parts.length === 1 && /^\d{1,3}$/.test(a.s.trim()) && gap > size * 0.9 && a.size >= b.size * 1.3) return true;
  if (cur.parts.length === 1 && MARKER_LEAD.test(a.s.trim())) return false;
  // "WEDNESDAY, DECEMBER 3": a comma ends a phrase, not a column, and a date stays whole.
  if (gap < size * 2.5 && (/[,;]$/.test(a.s.trim()) || (WEEKDAY.test(a.s.trim()) && MONTH.test(b.s.trim())))) return false;
  const c = corridorLines(rows, ri, cur.x1, b.x, size);
  return c >= 2 || (c >= 1 && gap > size);
}

/** Line fragments for a page: items on one baseline, cut where a column gap or an image is. */
export function buildLines(page, figures = []) {
  const items = page.items.slice().sort((a, b) => b.y - a.y || a.x - b.x);
  const rows = [];
  for (const it of items) {
    let row = null;
    for (let k = rows.length - 1; k >= 0 && k >= rows.length - 12; k--) {
      // A drop cap or display letter is much larger than the text beside it: its baseline sits lower
      // than the first line's, so judge the offset by the smaller size when the sizes are far apart.
      const a = rows[k].size, hi = Math.max(a, it.size), lo = Math.min(a, it.size);
      if (Math.abs(rows[k].y - it.y) < Math.max(2, (hi >= lo * 2 ? lo : hi) * 0.4)) { row = rows[k]; break; }
    }
    if (!row) { row = { y: it.y, size: it.size, items: [] }; rows.push(row); }
    row.items.push(it);
  }
  rows.sort((a, b) => b.y - a.y);
  for (const r of rows) r.items.sort((a, b) => a.x - b.x);

  const lines = [];
  rows.forEach((row, ri) => {
    let cur = null;
    for (const it of row.items) {
      if (cur && splitsHere(rows, ri, cur, it, figures)) cur = null;
      if (!cur) { cur = { y: row.y, x0: it.x, x1: it.x + it.w, parts: [], size: it.size, page: page.n }; lines.push(cur); }
      cur.parts.push(it);
      cur.x0 = Math.min(cur.x0, it.x); cur.x1 = Math.max(cur.x1, it.x + it.w);
      cur.size = Math.max(cur.size, it.size);
    }
  });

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
    const wordGap = wordGapLimit(l.parts);
    for (const p of l.parts) {
      const gap = prevEnd == null ? 0 : p.x - prevEnd;
      // Separate letter-spaced items are separate words, whatever the gap.
      if (prevEnd != null && (gap > wordGap(p) || p.ls || prevPart?.ls) && !t.endsWith(' ') && !p.s.startsWith(' ') && p.s) t += ' ';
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
  const out = lines.filter((l) => l.text || l.unreadable);
  // A space inside a word of display type ("APPRO VALS") is mended from the word list.
  const body = bodySize(out);
  for (const l of out) if (l.text && looksDisplay(l.text, l.size, body)) l.text = repairDisplaySpaces(l.text);
  return out;
}

// ---------- 2. text blocks ----------

function joinsBlock(b, l, figures) {
  const last = b.lines[b.lines.length - 1];
  const lead = Math.max(last.size, l.size);
  const gap = last.y - l.y;
  if (gap < lead * 0.5 || gap > lead * 1.75) return false;
  if (Math.abs(last.size - l.size) > 0.9) return false;
  const ov = Math.min(last.x1, l.x1) - Math.max(last.x0, l.x0);
  const minW = Math.min(last.x1 - last.x0, l.x1 - l.x0);
  if (ov < Math.max(2, minW * 0.5)) return false;
  const centred = Math.abs((last.x0 + last.x1) / 2 - (l.x0 + l.x1) / 2) <= 4;
  if (!centred && Math.abs(l.x0 - last.x0) > lead * 2.5 && Math.abs(l.x0 - b.x0) > lead * 2.5) return false;
  // A photo between two lines separates them.
  if (figures.some((f) => f.y < last.y && f.y + f.h > l.y && f.x < l.x1 && f.x + f.w > l.x0)) return false;
  return true;
}

/** Groups lines into text blocks and tags each line with its block number (l.side) and column key (l.col). */
export function groupBlocks(lines, figures = []) {
  const sorted = lines.slice().sort((a, b) => b.y - a.y || a.x0 - b.x0);
  const blocks = [];
  for (const l of sorted) {
    let best = null, bestGap = Infinity;
    for (const b of blocks) {
      const gap = b.lines[b.lines.length - 1].y - l.y;
      if (gap < bestGap && joinsBlock(b, l, figures)) { best = b; bestGap = gap; }
    }
    if (!best) { best = { lines: [], x0: l.x0, x1: l.x1 }; blocks.push(best); }
    best.lines.push(l);
    best.x0 = Math.min(best.x0, l.x0); best.x1 = Math.max(best.x1, l.x1);
  }
  blocks.forEach((b, k) => {
    const first = b.lines[0], last = b.lines[b.lines.length - 1];
    b.kind = 'text';
    b.t = first.y + first.size * 0.9;
    b.b = last.y - last.size * 0.25;
    b.id = k + 1;
    // Lines of one column share a key: the same left edge and about the same widest line.
    b.col = `${Math.round(b.x0 / 8)}:${Math.round(b.x1 / 16)}`;
    for (const l of b.lines) { l.side = b.id; l.col = b.col; }
  });
  return blocks;
}

// ---------- 3 and 4. bands and reading order ----------

// Bands: a horizontal cut across the whole width, where nothing crosses, starts a new band when
// the gap is large (a new article) or when a full-width text block or table sits against it.
function splitBands(nodes, body) {
  const sorted = nodes.slice().sort((a, b) => b.t - a.t || a.x0 - b.x0);
  const W = Math.max(...sorted.map((n) => n.x1)) - Math.min(...sorted.map((n) => n.x0));
  const wide = (n) => n.kind !== 'figure' && n.x1 - n.x0 >= W * 0.85 && W > 0;
  const bands = [];
  let cur = [], low = Infinity;
  for (const n of sorted) {
    const gap = low - n.t;
    if (cur.length && gap > 0.5) {
      const above = cur.filter((c) => c.b <= low + 1.5);
      const below = sorted.filter((c) => c.t >= n.t - 1.5 && c.t <= n.t + 1.5);
      if (gap >= body * 1.5 || (gap >= body * 0.5 && (above.some(wide) || below.some(wide)))) { bands.push(cur); cur = []; low = Infinity; }
    }
    cur.push(n);
    low = Math.min(low, n.b);
  }
  if (cur.length) bands.push(cur);
  return bands;
}

function breuel(nodes) {
  const n = nodes.length;
  const ns = nodes.slice().sort((a, b) => b.t - a.t || a.x0 - b.x0);
  if (n < 2) return ns;
  const overlapX = (u, v) => Math.min(u.x1, v.x1) - Math.max(u.x0, v.x0) > 2;
  // w separates u (left) from v when it spans the space between them and shares their height.
  const separates = (w, u, v) => !(w.b > Math.max(u.t, v.t) || w.t < Math.min(u.b, v.b)) && w.x0 < u.x1 && w.x1 > v.x0;
  const out = ns.map(() => []);
  const indeg = new Array(n).fill(0);
  const edge = (i, j) => { out[i].push(j); indeg[j]++; };
  const cheap = n > 400;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const u = ns[i], v = ns[j];
      if (overlapX(u, v)) { if (i < j) edge(i, j); }       // ns is sorted top-down, so i < j means u is higher
      else if (u.x0 + u.x1 < v.x0 + v.x1) {
        if (cheap || !ns.some((w, k) => k !== i && k !== j && separates(w, u, v))) edge(i, j);
      }
    }
  }
  const done = new Array(n).fill(false);
  const result = [];
  for (let step = 0; step < n; step++) {
    let pick = -1;
    for (let k = 0; k < n; k++) if (!done[k] && indeg[k] === 0) { pick = k; break; }   // first = top-most, then left-most
    if (pick < 0) { // a cycle in an odd layout: take the node with the fewest unmet predecessors
      for (let k = 0; k < n; k++) if (!done[k] && (pick < 0 || indeg[k] < indeg[pick])) pick = k;
    }
    done[pick] = true;
    result.push(ns[pick]);
    for (const j of out[pick]) indeg[j]--;
  }
  return result;
}

/** Nodes ({kind, x0, x1, t, b}, y up) in reading order. `body` is the body text size in points. */
export function readingOrder(nodes, body = 10, { cut = true } = {}) {
  if (nodes.length < 2) return nodes.slice();
  if (!cut) return breuel(nodes);
  return splitBands(nodes, body).flatMap(breuel);
}

// ---------- evidence helpers ----------

// Page-local body size: the font size carrying the most text.
export function bodySize(lines) {
  const m = new Map();
  for (const l of lines) if (!l.unreadable) m.set(l.size, (m.get(l.size) || 0) + l.text.length);
  return [...m].sort((a, b) => b[1] - a[1])[0]?.[0] || 10;
}

/** Number of text columns: runs of blocks side by side, narrower than 1.5 typical columns. */
export function countColumns(blocks, lines) {
  const body = bodySize(lines);
  const widths = lines.filter((l) => Math.abs(l.size - body) < 0.9 && l.text.length >= 15).map((l) => l.x1 - l.x0).sort((a, b) => a - b);
  if (widths.length < 8) return 1;
  const colW = widths[Math.floor(widths.length * 0.8)];
  const spans = blocks.filter((b) => b.lines.length >= 2 && b.x1 - b.x0 <= colW * 1.5 && Math.abs(b.lines[0].size - body) < 0.9)
    .map((b) => ({ x0: b.x0, x1: b.x1, n: b.lines.length })).sort((a, b) => a.x0 - b.x0);
  const tracks = [];
  for (const s of spans) {
    const t = tracks[tracks.length - 1];
    if (t && s.x0 < t.x1 - 2) { t.x1 = Math.max(t.x1, s.x1); t.n += s.n; } else tracks.push({ ...s });
  }
  return Math.max(1, tracks.filter((t) => t.n >= 3).length);
}

// Narrow prose columns put several short cells on every row, which is what a table looks like.
// A page with three or more aligned left edges, each carrying many lines of sentence length, is columns.
export function looksLikeColumns(lines, H, band) {
  const body = lines.filter((l) => l.y > H * band && l.y < H * (1 - band));
  if (body.length < 60 || median(body.map((l) => l.text.length)) < 22) return false;
  const edges = [];
  for (const l of body.slice().sort((a, b) => a.x0 - b.x0)) {
    const e = edges[edges.length - 1];
    if (e && l.x0 - e.x <= 4) { e.n++; e.lens.push(l.text.length); } else edges.push({ x: l.x0, n: 1, lens: [l.text.length] });
  }
  const strong = edges.filter((e) => e.n >= 8 && median(e.lens) >= 20);
  let tracks = 0, lastX = -Infinity;
  for (const e of strong) if (e.x - lastX > 60) { tracks++; lastX = e.x; }
  return tracks >= 3;
}

// ---------- a boxed table of contents ("Inside this issue") ----------

const NUM_RE = /^(?:page\s+|p\.\s*)?\d{1,3}$/i;
const upperShare = (t) => { const l = t.replace(/[^A-Za-z]/g, ''); return l ? l.replace(/[^A-Z]/g, '').length / l.length : 0; };

/**
 * Finds a narrow box of entries that each carry a page number, as newsletters print on the front
 * page. The numbers line up in a column, run upward through the pages and sit beside or after the
 * entry they belong to. Returns { lines, entries, t, b, x0, x1 } (the lines of the box, one entry
 * per title with its blurb and page number) or null. `lines` are not used for anything else.
 */
export function extractToc(lines, W, H, band) {
  const inBody = (l) => l.y > H * band && l.y < H * (1 - band);
  const nums = lines.filter((l) => !l.unreadable && NUM_RE.test(l.text) && inBody(l));
  const anyNums = lines.filter((l) => !l.unreadable && NUM_RE.test(l.text));
  if (anyNums.length >= 2) { const lead = tocLead(lines, anyNums, W); if (lead) return lead; }
  if (nums.length < 3) return null;
  for (const key of ['x1', 'x0']) {
    const sorted = nums.slice().sort((a, b) => a[key] - b[key]);
    for (let i = 0; i < sorted.length; i++) {
      const group = sorted.filter((n) => Math.abs(n[key] - sorted[i][key]) <= 4).sort((a, b) => b.y - a.y);
      if (group.length < 3) continue;
      const found = tocFrom(lines, group, W, band, H);
      if (found) return found;
    }
  }
  return null;
}

function tocFrom(lines, group, W, band, H) {
  // Page numbers climb (or repeat) from the top of the box down, and sit a few lines apart.
  const vals = group.map((n) => parseInt(n.text.replace(/\D/g, ''), 10));
  for (let k = 1; k < vals.length; k++) if (vals[k] < vals[k - 1]) return null;
  for (let k = 1; k < group.length; k++) if (group[k - 1].y - group[k].y < group[k].size * 2.2) return null;
  const nx0 = Math.min(...group.map((n) => n.x0)), nx1 = Math.max(...group.map((n) => n.x1));
  const top0 = group[0].y, bottom0 = group[group.length - 1].y;
  const body = bodySize(lines);
  // The box: lines in the numbers' column near them fix its edges.
  const probe = lines.filter((l) => !group.includes(l) && l.y <= top0 + body * 8 && l.y >= bottom0 - body * 8 && l.x0 < nx1 + 1 && l.x1 > nx0 - 1);
  if (!probe.length) return null;
  const bl = Math.min(...probe.map((l) => l.x0), nx0) - 3, br = Math.max(...probe.map((l) => l.x1), nx1) + 3;
  if (br - bl > W * 0.5) return null;
  const inside = lines.filter((l) => l.x0 >= bl - 1 && l.x1 <= br + 1 && !l.unreadable && inBodyBand(l, H, band));
  // Grow the box upward and downward from the numbers while lines stay close and inside it.
  const sortedIn = inside.slice().sort((a, b) => (Math.abs(a.y - b.y) < Math.max(2, Math.max(a.size, b.size) * 0.4) ? a.x0 - b.x0 : b.y - a.y));
  const isNum = new Set(group);
  let first = sortedIn.findIndex((l) => l === group[0]);
  let last = sortedIn.findIndex((l) => l === group[group.length - 1]);
  if (first < 0 || last < 0) return null;
  const near = (a, b) => a.y - b.y <= Math.max(a.size, b.size) * 2.4;
  while (first > 0 && near(sortedIn[first - 1], sortedIn[first]) && sortedIn[first - 1].x1 - sortedIn[first - 1].x0 < (br - bl) + 2) first--;
  while (last < sortedIn.length - 1 && near(sortedIn[last], sortedIn[last + 1])) last++;
  const box = sortedIn.slice(first, last + 1);
  if (box.length < 6) return null;

  // Entries. A number beside a title line belongs to that title; otherwise it ends its entry.
  const entries = [];
  const mates = group.map((n) => box.find((l) => !isNum.has(l) && Math.abs(l.y - n.y) < Math.max(2, n.size * 0.4) && l.x1 <= n.x0 + 2));
  const titleish = (l) => l && (l.bold || upperShare(l.text) >= 0.7);
  let inlineTitle = 0;
  group.forEach((n, k) => {
    const m = mates[k];
    const next = m && box[box.indexOf(m) + 1];
    if (m && titleish(m) && next && !isNum.has(next) && !titleish(next)) inlineTitle++;
  });
  const asTitle = inlineTitle * 2 >= group.length;
  let cur = null;
  const page = (l) => l.text.replace(/\D/g, '');
  for (const l of box) {
    if (isNum.has(l)) {
      if (cur) { cur.page = page(l); cur.lines.push(l); if (!asTitle) { entries.push(cur); cur = null; } }
      continue;
    }
    // With the number beside a title, each numbered line opens a new entry; otherwise entries
    // run from after the last number to the next one.
    if (asTitle && mates.includes(l) && cur) { entries.push(cur); cur = null; }
    if (!cur) cur = { lines: [], parts: [] };
    cur.lines.push(l);
    cur.parts.push(l.text);
  }
  if (cur) entries.push(cur);
  const good = entries.filter((e) => e.parts.join(' ').replace(/[^A-Za-z]/g, '').length >= 8 && e.page);
  if (good.length < 3) return null;
  const text = (e) => e.parts.join(' ').replace(/(\w)- (\w)/g, '$1$2').replace(/\s+/g, ' ').trim();
  const outEntries = entries.filter((e) => e.parts.length).map((e) => ({ text: text(e), page: e.page || '', lines: e.lines, t: Math.max(...e.lines.map((l) => l.y + l.size * 0.9)), b: Math.min(...e.lines.map((l) => l.y - l.size * 0.25)), x0: Math.min(...e.lines.map((l) => l.x0)), x1: Math.max(...e.lines.map((l) => l.x1)) }));
  return {
    lines: new Set(box), entries: outEntries,
    t: Math.max(...outEntries.map((e) => e.t)), b: Math.min(...outEntries.map((e) => e.b)),
    x0: Math.min(...outEntries.map((e) => e.x0)), x1: Math.max(...outEntries.map((e) => e.x1)),
  };
}

const inBodyBand = (l, H, band) => l.y > H * band && l.y < H * (1 - band);

// ---------- repairs on ordered text ----------

/**
 * A drop cap is a large capital set in its own box, left of the first lines of a paragraph that
 * then starts in mid-word ("he City of"). Joins the letter to that paragraph and removes it from
 * where it sat. `seq` holds ordered nodes; text nodes keep their lines.
 */
export function repairDropCaps(seq, body) {
  for (let k = seq.length - 1; k >= 0; k--) {
    const cap = seq[k];
    if (cap.kind !== 'text' || cap.lines.length !== 1) continue;
    const c = cap.lines[0];
    if (!/^[A-Z“"]{1,2}$/.test(c.text) || c.size < body * 2) continue;
    let target = null;
    for (const n of seq) {
      if (n === cap || n.kind !== 'text') continue;
      const l = n.lines[0];
      // The paragraph's first line starts right of the cap and its baseline falls within the cap's height.
      if (l.x0 >= c.x1 - 2 && l.x0 - c.x1 < body * 3 && l.y > c.y - 2 && l.y < c.y + c.size * 1.1 && /^[a-z]/.test(l.text) && (!target || l.y < target.lines[0].y)) target = n;
    }
    if (!target) continue;
    const l = target.lines[0];
    // "A" and "I" are words: "A number", but "A" + "nother" is one word.
    const first = l.text.split(' ')[0];
    const sep = /^[AI]$/.test(c.text) && isKnownWord(first) && !isKnownWord(c.text + first) ? ' ' : '';
    l.text = c.text + sep + l.text;
    l.x0 = Math.min(l.x0, c.x0);
    l.parts.unshift(...c.parts);
    target.x0 = Math.min(target.x0, l.x0);
    seq.splice(k, 1);
  }
}

/**
 * Two tagged boxes that are one line of text ("WEDNESDAY," and "DECEMBER 9, 2026" set as separate
 * paragraphs on one baseline) are joined when the first ends in a comma or is a weekday.
 */
export function joinSplitLines(seq) {
  for (let k = seq.length - 2; k >= 0; k--) {
    const a = seq[k], b = seq[k + 1];
    if (a.kind !== 'text' || b.kind !== 'text' || a.lines.length !== 1 || b.lines.length !== 1) continue;
    const la = a.lines[0], lb = b.lines[0];
    const size = Math.max(la.size, lb.size);
    const dateLike = /[,;]$/.test(la.text) || (WEEKDAY.test(la.text) && MONTH.test(lb.text.split(' ')[0]));
    if (!dateLike) continue;
    // Stacked: the second sits right under the first, so the two are one paragraph.
    if (la.y - lb.y > 0 && la.y - lb.y <= size * 1.8 && Math.min(la.x1, lb.x1) - Math.max(la.x0, lb.x0) > 2) {
      for (const l of b.lines) { l.tag = la.tag; l.side = la.side; }
      a.lines.push(...b.lines); a.b = Math.min(a.b, b.b); a.x0 = Math.min(a.x0, b.x0); a.x1 = Math.max(a.x1, b.x1);
      seq.splice(k + 1, 1);
      continue;
    }
    if (Math.abs(la.y - lb.y) > 2 || lb.x0 < la.x1 - 1 || lb.x0 - la.x1 > size * 2.5) continue;
    la.text = `${la.text} ${lb.text}`;
    la.x1 = lb.x1; la.parts.push(...lb.parts);
    a.x1 = Math.max(a.x1, b.x1);
    seq.splice(k + 1, 1);
  }
}

// The other common shape: each entry opens with its page number set just left of the title, the
// number's baseline within a line of the title's. Two such entries in a narrow box are enough,
// because the pairing (a bare number hugging an all-caps or bold title) is itself the evidence.
function tocLead(lines, nums, W) {
  const used = new Set();
  const starts = [];
  for (const n of nums) {
    const mate = lines.find((l) => l !== n && !NUM_RE.test(l.text) && l.x0 >= n.x1 - 1 && l.x0 - n.x1 < n.size * 2.5 && Math.abs(l.y - n.y) <= n.size * 0.8 && (l.bold || upperShare(l.text) >= 0.7));
    if (mate) starts.push({ n, mate });
  }
  if (starts.length < 2) return null;
  starts.sort((a, b) => b.mate.y - a.mate.y);
  // The titles line up, and so do the numbers.
  if (starts.some((s) => Math.abs(s.mate.x0 - starts[0].mate.x0) > 3 || Math.abs(s.n.x1 - starts[0].n.x1) > 4)) return null;
  const vals = starts.map((s) => parseInt(s.n.text.replace(/\D/g, ''), 10));
  for (let k = 1; k < vals.length; k++) if (vals[k] < vals[k - 1]) return null;
  const x0 = starts[0].mate.x0;
  const column = lines.filter((l) => Math.abs(l.x0 - x0) <= 3 && l.x0 - x0 > -4 && !NUM_RE.test(l.text)).sort((a, b) => b.y - a.y);
  const entries = [];
  starts.forEach((s, k) => {
    const from = column.indexOf(s.mate);
    const stop = k + 1 < starts.length ? column.indexOf(starts[k + 1].mate) : column.length;
    const run = [s.mate];
    for (let j = from + 1; j < stop; j++) {
      const prev = run[run.length - 1];
      if (prev.y - column[j].y > Math.max(prev.size, column[j].size) * 2.4) break;
      run.push(column[j]);
    }
    if (run.length < 2) return;
    run.push(s.n);
    used.add(s.n);
    entries.push({ lines: run, page: s.n.text.replace(/\D/g, ''), parts: run.filter((l) => l !== s.n).map((l) => l.text) });
  });
  if (entries.length < 2) return null;
  const outEntries = entries.map((e) => ({
    text: e.parts.join(' ').replace(/(\w)- (\w)/g, '$1$2').replace(/\s+/g, ' ').trim(), page: e.page, lines: e.lines,
    t: Math.max(...e.lines.map((l) => l.y + l.size * 0.9)), b: Math.min(...e.lines.map((l) => l.y - l.size * 0.25)),
    x0: Math.min(...e.lines.map((l) => l.x0)), x1: Math.max(...e.lines.map((l) => l.x1)),
  }));
  return {
    lines: new Set(entries.flatMap((e) => e.lines)), entries: outEntries,
    t: Math.max(...outEntries.map((e) => e.t)), b: Math.min(...outEntries.map((e) => e.b)),
    x0: Math.min(...outEntries.map((e) => e.x0)), x1: Math.max(...outEntries.map((e) => e.x1)),
  };
}
