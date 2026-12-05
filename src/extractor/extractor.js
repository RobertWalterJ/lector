// SPDX-License-Identifier: GPL-3.0-or-later
// Injected into the page only on a user action. Bundled as one self-contained IIFE with no
// imports, no fetch and no storage. It returns plain JSON blocks and nothing else.
import { Readability } from '@mozilla/readability';
import { extractBlocks, blocksFromText, neutralise, cleanText } from './blocks.js';
import { EXTRACTOR_GLOBAL, LIMITS } from '../constants.js';

function selectionInfo() {
  const sel = globalThis.getSelection?.();
  const text = sel ? sel.toString() : '';
  return { text, has: cleanText(text).length > 0 };
}

function anchorFrom(selectionText) {
  const firstLine = selectionText.split(/\n+/).map(cleanText).find(Boolean) ?? '';
  return firstLine.slice(0, LIMITS.MAX_ANCHOR_CHARS);
}

function pageBlocks() {
  const clone = neutralise(document.cloneNode(true));
  let result = { blocks: [] };
  try {
    const article = new Readability(clone, { keepClasses: false, charThreshold: 200 }).parse();
    if (article?.content) {
      const parsed = new DOMParser().parseFromString(article.content, 'text/html');
      result = extractBlocks(parsed.body);
    }
  } catch {
    result = { blocks: [] };
  }
  if (result.blocks.length < 1) {
    // Fallback: visible body text of a fresh neutralised clone (Readability consumes its input).
    result = extractBlocks(neutralise(document.cloneNode(true)).body ?? document.body);
  }
  return result;
}

function run(mode) {
  const title = cleanText(document.title ?? '').slice(0, LIMITS.MAX_TITLE_CHARS);
  const source = (location.hostname || location.protocol).slice(0, LIMITS.MAX_SOURCE_CHARS);
  const sel = selectionInfo();

  if (mode === 'selection') {
    if (!sel.has) return { ok: false, code: 'no-selection' };
    const blocks = blocksFromText(sel.text);
    return blocks.length ? { ok: true, blocks, title, source, selectionOnly: true } : { ok: false, code: 'no-selection' };
  }

  const { blocks, truncatedAt } = pageBlocks();
  if (!blocks.length) return { ok: false, code: 'no-text' };
  const out = { ok: true, blocks, title, source };
  if (truncatedAt) out.truncatedAt = truncatedAt;
  if (mode === 'here' && sel.has) out.anchor = anchorFrom(sel.text);
  return out;
}

globalThis[EXTRACTOR_GLOBAL] = run;
