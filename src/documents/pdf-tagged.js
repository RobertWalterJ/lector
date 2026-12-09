// SPDX-License-Identifier: GPL-3.0-or-later

// Tagged PDFs carry the author's own reading order: a structure tree whose leaves name the
// marked-content ids of the text. When a page is tagged and the tags cover almost all of its text,
// the text is read in tree order (one tagged paragraph, heading or caption at a time), and
// geometry is used only inside a block (to order its lines) and for the few untagged items
// (running heads, page numbers). A tree that contradicts the page (it jumps back up a column) is
// not trusted, and the geometric engine in pdf-order.js reads the page instead.

import { buildLines, groupBlocks, readingOrder, bodySize } from './pdf-order.js';

const COVERAGE = 0.9;

const nodeOf = (lines, extra = {}) => {
  const first = lines[0], last = lines[lines.length - 1];
  return {
    kind: 'text', lines, ...extra,
    t: Math.max(...lines.map((l) => l.y + l.size * 0.9)), b: Math.min(...lines.map((l) => l.y - l.size * 0.25)),
    x0: Math.min(...lines.map((l) => l.x0)), x1: Math.max(...lines.map((l) => l.x1)), first, last,
  };
};

// Tree order contradicts the page when, among blocks that share a column, the next one is often
// well above the one before it.
function treeIsBroken(nodes, body) {
  let pairs = 0, back = 0;
  for (let k = 1; k < nodes.length; k++) {
    const a = nodes[k - 1], b = nodes[k];
    const ov = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
    if (ov < Math.min(a.x1 - a.x0, b.x1 - b.x0) * 0.5) continue;
    pairs++;
    if (b.t > a.t + body * 2.5) back++;
  }
  return pairs >= 6 && back / pairs > 0.3;
}

/**
 * Text nodes in the tagged reading order, or null when the page is not tagged well enough.
 * `items` are the page's prose items (tables already taken out); `figures` the image boxes.
 * Items inside tagged Figure content are returned in `figureItems`: they are map and chart text.
 * @returns {{seq: object[], figureItems: object[]}|null}
 */
export function taggedSeq(pg, items, figures, headBand) {
  const leaves = pg.tags?.leaves;
  if (!leaves?.length) return null;
  const at = new Map(leaves.map((l, i) => [l.id, i]));
  let total = 0, covered = 0;
  for (const i of items) {
    const n = i.s.replace(/\s/g, '').length;
    total += n;
    if (i.mc != null && at.has(i.mc) && !i.art) covered += n;
  }
  if (!total || covered / total < COVERAGE) return null;

  const byLeaf = new Map(), rest = [];
  for (const i of items) {
    if (i.mc != null && at.has(i.mc) && !i.art) { const k = at.get(i.mc); (byLeaf.get(k) || byLeaf.set(k, []).get(k)).push(i); } else rest.push(i);
  }
  const groups = [];
  leaves.forEach((leaf, k) => {
    const its = byLeaf.get(k);
    if (!its) return;
    const g = groups[groups.length - 1];
    if (g && g.key === leaf.key) g.items.push(...its);
    else groups.push({ key: leaf.key, role: leaf.role, fig: leaf.fig, items: [...its] });
  });

  const figureItems = [];
  const nodes = [];
  groups.forEach((g, gi) => {
    if (g.fig) { figureItems.push(...g.items); return; }
    const lines = buildLines({ ...pg, items: g.items }, figures);
    if (!lines.length) return;
    const blocks = groupBlocks(lines, figures);
    const ordered = readingOrder(blocks, bodySize(lines), { cut: false }).flatMap((b) => b.lines);
    for (const l of ordered) { l.side = 1000 + gi; l.tag = gi; l.role = g.role; }
    nodes.push(nodeOf(ordered, { tagged: true }));
  });
  if (!nodes.length) return null;
  const body = bodySize(nodes.flatMap((n) => n.lines));
  if (treeIsBroken(nodes, body)) return null;

  // Items the tags do not cover go where their place on the page says: heads first, the rest last.
  let top = [], tail = [];
  if (rest.length) {
    const lines = buildLines({ ...pg, items: rest }, figures);
    const bl = groupBlocks(lines, figures);
    const ord = readingOrder(bl, body);
    for (const b of ord) (b.t > pg.H * (1 - headBand) ? top : tail).push(nodeOf(b.lines, { col: b.col }));
  }
  return { seq: [...top, ...nodes, ...tail], figureItems };
}
