// SPDX-License-Identifier: GPL-3.0-or-later
// Turns an inert HTML document into JSON blocks. textContent only:
// no HTML ever leaves the page. Pure functions so they can be tested in jsdom.
import { LIMITS } from '../constants.js';
import { breakLongWords } from '../documents/limits.js';

// Zero-width, soft hyphen and bidirectional control characters.
const INVISIBLE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

// Control characters (NUL, bell, escape, DEL and the C1 range) and the Unicode "tag" characters that can
// carry hidden text. They are never speech and never layout.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u{E0000}-\u{E007F}]/gu;

export function cleanText(s) {
  return s.replace(INVISIBLE, '').replace(CONTROL, '').replace(/\s+/g, ' ').trim();
}

const HEADING = /^H([1-6])$/;
const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'IMG', 'SVG', 'CANVAS', 'VIDEO', 'AUDIO', 'LINK', 'META', 'HEAD']);
const CONTAINER_AS_INLINE = new Set(['A', 'SPAN', 'B', 'STRONG', 'I', 'EM', 'U', 'CODE', 'SMALL', 'SUP', 'SUB', 'MARK', 'ABBR', 'CITE', 'Q', 'S', 'DEL', 'INS', 'TIME', 'KBD', 'LABEL', 'FONT', 'BDI', 'BDO']);
const BLOCKISH = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'ASIDE', 'HEADER', 'FOOTER', 'NAV', 'FIGURE', 'FIGCAPTION', 'UL', 'OL', 'LI', 'DL', 'DT', 'DD', 'BLOCKQUOTE', 'PRE', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'FORM', 'FIELDSET', 'DETAILS', 'SUMMARY', 'ADDRESS', 'HR', 'BODY', 'HTML']);

/**
 * @param {Node} root
 * @returns {{blocks: object[], truncatedAt?: string}}
 */
export function extractBlocks(root, { maxChars = LIMITS.MAX_TEXT_CHARS } = {}) {
  const blocks = [];
  let total = 0;
  let lastHeading = '';
  let stopped = false;
  let truncatedAt;

  const push = (type, text, level) => {
    if (stopped) return;
    const t = breakLongWords(cleanText(text).slice(0, LIMITS.MAX_BLOCK_CHARS)); // a page with a huge encoded string is not one 'word'
    if (!t) return;
    if (total + t.length > maxChars || blocks.length >= LIMITS.MAX_BLOCKS) {
      stopped = true;
      truncatedAt = lastHeading || undefined;
      return;
    }
    total += t.length;
    const block = { id: blocks.length, type, text: t };
    if (type === 'heading') {
      block.level = level;
      lastHeading = t.slice(0, LIMITS.MAX_TITLE_CHARS);
    }
    blocks.push(block);
  };

  const walk = (node, ctx, depth) => {
    if (stopped) return;
    if (depth > LIMITS.MAX_DEPTH) {
      push(ctx.quote ? 'quote' : 'paragraph', node.textContent ?? '');
      return;
    }
    let inline = '';
    const flush = () => {
      if (inline.trim()) push(ctx.li ? 'listItem' : ctx.quote ? 'quote' : 'paragraph', inline);
      inline = '';
    };
    for (const child of node.childNodes) {
      if (stopped) return;
      if (child.nodeType === 3) {
        inline += child.nodeValue;
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = child.tagName.toUpperCase();
      if (SKIP.has(tag)) continue;
      if (tag === 'BR') {
        inline += ' ';
        continue;
      }
      const h = HEADING.exec(tag);
      if (h) {
        flush();
        push('heading', child.textContent ?? '', Number(h[1]));
      } else if (tag === 'TR') {
        flush();
        const cells = [...child.children].map((c) => cleanText(c.textContent ?? '')).filter(Boolean);
        push('tableRow', cells.join(', '));
      } else if (tag === 'LI') {
        flush();
        walk(child, { ...ctx, li: true }, depth + 1);
      } else if (tag === 'BLOCKQUOTE') {
        flush();
        walk(child, { ...ctx, quote: true }, depth + 1);
      } else if (tag === 'PRE') {
        flush();
        push(ctx.quote ? 'quote' : 'paragraph', child.textContent ?? '');
      } else if (CONTAINER_AS_INLINE.has(tag) || !BLOCKISH.has(tag)) {
        // Inline content: contributes text to the current run. If it holds block children
        // (rare, malformed pages), descend so nothing is lost.
        if (child.querySelector?.('p,div,li,tr,h1,h2,h3,h4,h5,h6,blockquote')) {
          flush();
          walk(child, ctx, depth + 1);
        } else {
          inline += child.textContent ?? '';
        }
      } else if (tag === 'P' && (!child.firstElementChild || !child.querySelector('p,div,li,tr,blockquote'))) {
        flush();
        push(ctx.li ? 'listItem' : ctx.quote ? 'quote' : 'paragraph', child.textContent ?? '');
      } else {
        flush();
        walk(child, ctx, depth + 1);
      }
    }
    flush();
  };

  walk(root, {}, 0);
  return { blocks, truncatedAt };
}

/** Selected text → paragraph blocks, one per line. */
export function blocksFromText(text) {
  return textBlocks(text).blocks;
}

/** One pasted line longer than this becomes several paragraphs, cut at a sentence end or a space, rather than losing the rest. */
const PASTE_LINE_CHARS = 20_000;

function splitPastedLine(t) {
  if (t.length <= PASTE_LINE_CHARS) return [t];
  const out = [];
  let rest = t;
  while (rest.length > PASTE_LINE_CHARS) {
    let cut = rest.lastIndexOf('. ', PASTE_LINE_CHARS);
    if (cut < PASTE_LINE_CHARS / 2) cut = rest.lastIndexOf(' ', PASTE_LINE_CHARS);
    if (cut < PASTE_LINE_CHARS / 2) cut = PASTE_LINE_CHARS - 1;
    // Never cut through a surrogate pair.
    const c = rest.charCodeAt(cut);
    if (c >= 0xd800 && c <= 0xdbff) cut--;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Pasted or shared text as paragraphs, one per line, with the same size limits as a document. `truncated` is true
 * when the text was longer than the limits allow and the end was left off, so the reader can say so.
 * @returns {{blocks: object[], truncated: boolean}}
 */
export function textBlocks(text) {
  const blocks = [];
  let total = 0;
  let truncated = false;
  outer: for (const line of String(text).split(/\n+/)) {
    const t = breakLongWords(cleanText(line));
    if (!t) continue;
    for (const piece of splitPastedLine(t)) {
      if (total + piece.length > LIMITS.MAX_TEXT_CHARS || blocks.length >= LIMITS.MAX_BLOCKS) {
        truncated = true;
        break outer;
      }
      total += piece.length;
      blocks.push({ id: blocks.length, type: 'paragraph', text: piece });
    }
  }
  return { blocks, truncated };
}

/** Strips scripts, handlers and resource-loading elements from a cloned document. */
export function neutralise(doc) {
  for (const el of doc.querySelectorAll('script,style,iframe,img,picture,source,video,audio,link,object,embed,canvas,svg,noscript,template')) el.remove();
  for (const el of doc.querySelectorAll('*')) {
    for (const attr of [...el.attributes]) {
      if (/^on/i.test(attr.name) || /^(src|srcset|href|poster|data)$/i.test(attr.name) && /^\s*(javascript|data):/i.test(attr.value)) el.removeAttribute(attr.name);
    }
  }
  return doc;
}
