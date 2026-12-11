// SPDX-License-Identifier: GPL-3.0-or-later
// Turns an inert HTML document into JSON blocks (spec 4, "Extractor"). textContent only:
// no HTML ever leaves the page. Pure functions so they can be tested in jsdom.
import { LIMITS } from '../constants.js';

// Zero-width, soft hyphen and bidirectional control characters (spec 5.1).
const INVISIBLE = /[­​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;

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
    const t = cleanText(text).slice(0, LIMITS.MAX_BLOCK_CHARS);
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
  const blocks = [];
  let total = 0;
  for (const line of String(text).split(/\n+/)) {
    const t = cleanText(line).slice(0, LIMITS.MAX_BLOCK_CHARS);
    if (!t) continue;
    total += t.length;
    if (total > LIMITS.MAX_TEXT_CHARS || blocks.length >= LIMITS.MAX_BLOCKS) break;
    blocks.push({ id: blocks.length, type: 'paragraph', text: t });
  }
  return blocks;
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
