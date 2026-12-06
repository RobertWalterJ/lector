// SPDX-License-Identifier: GPL-3.0-or-later
// Pure helpers that tie the reading text to the pages of a PDF: which page a sentence is on, where
// a sentence sits on the page (for the lamp), what a tap on a page means, and the contents list.
// A PDF block may carry rects: [{page, x, y, w, h, start, end}], one per source line, in PDF
// units with the origin top-left, where start/end are character offsets of that line in the block.
// Every function here copes with documents that have no rects, pages or outline at all.

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The page a character of a block sits on, or 0 when nothing is known. */
export function pageAt(block, offset = 0) {
  const rs = block?.rects;
  if (rs?.length) {
    const hit = rs.find((r) => offset >= r.start && offset < r.end) ?? rs[0];
    return hit.page;
  }
  return block?.page ?? 0;
}

/**
 * Page numbers for every block and sentence of a document. Blocks without a page of their own
 * carry the page of the block before (a paragraph sits on the page its neighbour left off).
 * @param {{blocks: object[], sentences: object[], outline?: object[], pageSizes?: object[]}} doc
 */
export function buildPageMap(doc) {
  const blocks = doc?.blocks ?? [];
  let last = 0;
  let known = false;
  const pageOfBlock = blocks.map((b) => {
    const p = pageAt(b, 0);
    if (p) {
      last = p;
      known = true;
    }
    return last;
  });
  const pageOfSentence = (doc?.sentences ?? []).map((s) => {
    const own = pageAt(blocks[s.blockIndex], s.start);
    return own || pageOfBlock[s.blockIndex] || 0;
  });
  let maxPage = doc?.pageSizes?.length ?? 0;
  for (const p of pageOfBlock) if (p > maxPage) maxPage = p;
  for (const o of doc?.outline ?? []) if (o.page > maxPage) maxPage = o.page;
  const firstSentenceOnPage = (n) => {
    if (!pageOfSentence.length) return -1;
    const exact = pageOfSentence.indexOf(n);
    if (exact >= 0) return exact;
    const later = pageOfSentence.findIndex((p) => p > n);
    return later >= 0 ? later : pageOfSentence.length - 1;
  };
  return { known, maxPage, pageOfBlock, pageOfSentence, firstSentenceOnPage };
}

/** Pieces of the lamp for a sentence: one per line it covers, clipped in proportion to the characters. */
export function lampSegments(block, start, end) {
  const out = [];
  for (const r of block?.rects ?? []) {
    const a = Math.max(start, r.start);
    const b = Math.min(end, r.end);
    if (b <= a) continue;
    const span = Math.max(1, r.end - r.start);
    const x0 = r.x + (r.w * (a - r.start)) / span;
    const x1 = r.x + (r.w * (b - r.start)) / span;
    out.push({ page: r.page, x: x0, y: r.y, w: Math.max(1, x1 - x0), h: r.h });
  }
  return out;
}

/** Lines by page, for finding what a tap landed on. */
export function indexRects(blocks) {
  const byPage = new Map();
  (blocks ?? []).forEach((b, blockIndex) => {
    for (const r of b.rects ?? []) {
      if (!byPage.has(r.page)) byPage.set(r.page, []);
      byPage.get(r.page).push({ blockIndex, r });
    }
  });
  return byPage;
}

/** The line under a point on a page (PDF units), with a little give around it. Returns {blockIndex, offset} or null. */
export function hitLine(index, page, x, y, slack = 4) {
  let best = null;
  let bestD = Infinity;
  for (const { blockIndex, r } of index.get(page) ?? []) {
    const dx = x < r.x ? r.x - x : x > r.x + r.w ? x - (r.x + r.w) : 0;
    const dy = y < r.y ? r.y - y : y > r.y + r.h ? y - (r.y + r.h) : 0;
    if (dx > slack * 2 || dy > slack) continue;
    const d = dy * 4 + dx;
    if (d < bestD) {
      bestD = d;
      best = { blockIndex, r };
    }
  }
  if (!best) return null;
  const { r } = best;
  const f = r.w > 0 ? Math.min(1, Math.max(0, (x - r.x) / r.w)) : 0;
  const offset = Math.min(Math.max(r.start, r.end - 1), r.start + Math.floor(f * (r.end - r.start)));
  return { blockIndex: best.blockIndex, offset };
}

/**
 * The contents list: the PDF's own bookmarks when it has them, otherwise the headings found in the
 * text. Each entry: {text, level, page, sentenceIndex}.
 */
export function contentsEntries(doc, map = buildPageMap(doc)) {
  const heads = (doc.headings ?? []).filter((x) => x.text && x.sentenceIndex !== undefined);
  const pageOfHead = (hd) => map.pageOfBlock[hd.blockIndex] || doc.blocks[hd.blockIndex]?.page || 0;
  if (doc.outline?.length) {
    const used = new Set();
    const entries = [];
    for (const o of doc.outline) {
      if (!o?.title) continue;
      const key = norm(o.title);
      const at = heads.findIndex((hd, i) => !used.has(i) && norm(hd.text) === key && (!o.page || !pageOfHead(hd) || Math.abs(pageOfHead(hd) - o.page) <= 1));
      let sentenceIndex;
      if (at >= 0) {
        used.add(at);
        sentenceIndex = heads[at].sentenceIndex;
      } else if (o.page) sentenceIndex = map.firstSentenceOnPage(o.page);
      else continue;
      if (sentenceIndex < 0) continue;
      entries.push({ text: o.title, level: o.level || 1, page: o.page || (at >= 0 ? pageOfHead(heads[at]) : 0), sentenceIndex });
    }
    if (entries.length) return entries;
  }
  return heads.map((hd) => ({ text: hd.text, level: hd.level || 1, page: pageOfHead(hd), sentenceIndex: hd.sentenceIndex }));
}

/** Index of the entry the reader is in: the last one that starts at or before the sentence. */
export function currentEntry(entries, index) {
  let at = -1;
  let best = -1;
  entries.forEach((e, i) => {
    if (e.sentenceIndex <= index && e.sentenceIndex >= best) {
      best = e.sentenceIndex;
      at = i;
    }
  });
  return at;
}

/** The heading sentence indexes, in order, for jumping between sections and for scrubber ticks. */
export function sectionStarts(doc) {
  return [...new Set((doc.headings ?? []).filter((x) => x.sentenceIndex !== undefined).map((x) => x.sentenceIndex))].sort((a, b) => a - b);
}

/** Sentence to jump to for "previous section" (dir -1) or "next section" (+1), or -1 when there is none. */
export function sectionJump(starts, index, dir) {
  if (dir > 0) return starts.find((s) => s > index) ?? -1;
  // The start of this section if we are part way in, else the one before it.
  return starts.filter((s) => s < index).at(-1) ?? -1;
}
