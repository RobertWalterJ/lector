// SPDX-License-Identifier: GPL-3.0-or-later
// Ported from an earlier PDF reading app by the same author (parse/extract.js).

import { mapOutline } from './pdf-text.js';
import { DOC_LIMITS } from './limits.js';

// Pull raw text items out of a PDF.js document, page by page.
//
// Kept separate from layout.js so the same layout code runs in the browser
// worker and in the Node tests (build/test-layout.mjs). This file only talks
// to the PDF.js API; it never imports PDF.js itself.

// Where images land on a page (photos, maps drawn as images, tables pasted as
// pictures), from PDF.js's list of drawing operations: follow the transform
// stack and note each image's box. Measured cheap: 2.1 s for the 126-page
// CPPS report on the PC. OPS is PDF.js's operator table, passed in so this
// file never imports PDF.js.
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
async function imagesOn(ops, OPS, W, H) {
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [], out = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i], a = ops.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = mul(ctm, a);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (a?.[0]) ctm = mul(ctm, a[0]); }
    else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) {
      const xs = [ctm[4], ctm[4] + ctm[0], ctm[4] + ctm[2], ctm[4] + ctm[0] + ctm[2]];
      const ys = [ctm[5], ctm[5] + ctm[1], ctm[5] + ctm[3], ctm[5] + ctm[1] + ctm[3]];
      // Clip to the page: images often bleed past the edge.
      const x0 = Math.max(0, Math.min(...xs)), x1 = Math.min(W, Math.max(...xs));
      const y0 = Math.max(0, Math.min(...ys)), y1 = Math.min(H, Math.max(...ys));
      const w = x1 - x0, h = y1 - y0;
      // Big enough to matter: not a logo, a rule or a bullet.
      if (w > 60 && h > 60 && w * h > W * H * 0.04) out.push({ x: x0, y: y0, w, h });
    }
  }
  return out;
}

// The tagged structure tree of a page, flattened to the content ids in the author's reading order.
// Each leaf names its block (the nearest paragraph, heading, caption... above it) and that
// block's role, so layout can read text in the tagged order. Null when the page has no tree.
const BLOCK_ROLES = /^(P|H|H[1-6]|Title|Caption|LI|LBody|Lbl|Note|FENote|Quote|BlockQuote|Code|TD|TH|TOCI|Figure|Table|Formula)$/;
async function structOrder(page) {
  let tree = null;
  try { tree = await page.getStructTree?.(); } catch { tree = null; }
  if (!tree) return null;
  const leaves = [];
  let counter = 0;
  const walk = (node, stack) => {
    if (node.type === 'content') {
      if (node.id == null) return;
      const block = [...stack].reverse().find((n) => BLOCK_ROLES.test(n.role)) || stack[stack.length - 1];
      leaves.push({ id: node.id, key: block ? block.n : 0, role: block?.role || '', fig: stack.some((n) => n.role === 'Figure'), table: stack.some((n) => n.role === 'Table'), toc: stack.some((n) => /^TOCI?$/.test(n.role)) });
      return;
    }
    const me = { n: ++counter, role: node.role || '' };
    for (const c of node.children || []) walk(c, [...stack, me]);
  };
  walk(tree, []);
  return leaves.length ? { leaves } : null;
}

export async function extractPages(doc, { onPage, OPS } = {}) {
  const pages = [];
  let chars = 0;
  for (let p = 1; p <= doc.numPages; p++) {
    // Enough text is in hand: stop, and say so (the document opens, flagged as cut short).
    if (chars > DOC_LIMITS.PDF_MAX_CHARS) {
      pages.truncated = true;
      break;
    }
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    // A page larger than the PDF specification allows is skipped, not laid out.
    if (!(vp.width > 0 && vp.height > 0) || vp.width > DOC_LIMITS.PDF_MAX_PAGE_POINTS || vp.height > DOC_LIMITS.PDF_MAX_PAGE_POINTS) {
      pages.push({ n: p, W: 612, H: 792, items: [], images: [] });
      page.cleanup?.();
      onPage?.(p, doc.numPages);
      continue;
    }
    const tc = await page.getTextContent({ includeMarkedContent: true });
    // Loading the operator list also loads the page's fonts, so their real names (".-Bold") are known.
    const ops = await page.getOperatorList().catch(() => null);
    // PDF.js numbers fonts per page ("g_d0_f4"), so the real name (subset tag removed) is what
    // compares across pages.
    const info = new Map();
    const fontInfo = (fontName) => {
      if (!info.has(fontName)) {
        let nm = '';
        try { nm = page.commonObjs.get(fontName)?.name || ''; } catch { nm = ''; }
        info.set(fontName, { name: nm.replace(/^[A-Z]{6}\+/, '') || fontName || '', bold: /bold|black|heavy|semibold|demi/i.test(nm) });
      }
      return info.get(fontName);
    };
    const items = [];
    // Marked content: each run of text sits inside tagged content whose id the structure tree
    // refers to. Text inside an /Artifact (running heads, page numbers) is flagged.
    const mcStack = [];
    for (const i of tc.items) {
      if (i.type === 'beginMarkedContentProps' || i.type === 'beginMarkedContent') { mcStack.push({ id: i.id ?? null, tag: i.tag }); continue; }
      if (i.type === 'endMarkedContent') { mcStack.pop(); continue; }
      if (!i.str || !i.str.trim()) continue;
      const t = i.transform;
      // Skip rotated text (vertical margin notes, watermarks). Reading it in
      // line with the body would splice it into sentences.
      if (Math.abs(t[1]) > 0.01 || Math.abs(t[2]) > 0.01) continue;
      const size = Math.abs(t[3]) || Math.abs(t[0]) || i.height || 10;
      const mc = [...mcStack].reverse().find((m) => m.id != null)?.id;
      const it = { s: i.str, x: t[4], y: t[5], w: i.width, size, font: fontInfo(i.fontName).name, bold: fontInfo(i.fontName).bold };
      if (mc != null) it.mc = mc;
      if (mcStack.some((m) => m.tag === 'Artifact')) it.art = true;
      items.push(it);
    }
    const tags = await structOrder(page);
    const images = OPS && ops ? await imagesOn(ops, OPS, vp.width, vp.height).catch(() => []) : [];
    for (const it of items) chars += it.s.length;
    pages.push({ n: p, W: vp.width, H: vp.height, items, images, ...(tags ? { tags } : {}) });
    page.cleanup?.();
    onPage?.(p, doc.numPages);
  }
  return pages;
}

/** The PDF's own outline as [{title, page, level}], or [] when it has none. */
export async function readOutline(doc) {
  try {
    const raw = await doc.getOutline();
    if (!raw?.length) return [];
    return await mapOutline(raw, async (dest) => {
      const d = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
      const ref = Array.isArray(d) ? d[0] : null;
      if (ref == null) return null;
      return typeof ref === 'number' ? ref + 1 : (await doc.getPageIndex(ref)) + 1;
    });
  } catch {
    return [];
  }
}

export async function readMeta(doc) {
  try {
    const m = await doc.getMetadata();
    const info = m?.info || {};
    const year = /(?:D:)?(\d{4})/.exec(info.CreationDate || '')?.[1];
    return {
      title: clean(info.Title),
      author: clean(info.Author),
      year: year ? +year : null,
      producer: clean(info.Producer),
    };
  } catch {
    return {};
  }
}

function clean(s) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  // Word and InDesign leave junk titles behind: file names, "untitled", "Microsoft Word - x.docx".
  if (!s || /^(untitled|document\d*|microsoft word\b)/i.test(s) || /\.(docx?|indd|pdf)$/i.test(s)) return '';
  return s;
}
