// SPDX-License-Identifier: GPL-3.0-or-later
// The document the reader works on: blocks, a flat list of sentences, and the headings.
// Sentence boundaries are computed once, from the displayed text (spec 5.4).
import { splitSentences } from './sentences.js';

/**
 * @typedef {{id: number, type: string, level?: number, text: string}} Block
 * @typedef {{blockIndex: number, blockId: number, start: number, end: number, text: string, indexInBlock: number}} Sentence
 */

function wholeText(text) {
  const start = text.length - text.trimStart().length;
  const end = text.trimEnd().length;
  return end > start ? [{ start, end }] : [];
}

export function buildDocument(blocks, meta = {}) {
  /** @type {Sentence[]} */
  const sentences = [];
  const firstSentenceOfBlock = [];
  let totalChars = 0;
  blocks.forEach((b, blockIndex) => {
    firstSentenceOfBlock.push(sentences.length);
    // A heading is read as one unit: "3. Entrenching Municipalities…" must not split after "3.".
    const parts = b.type === 'heading' ? wholeText(b.text) : splitSentences(b.text);
    parts.forEach((s, indexInBlock) => {
      const text = b.text.slice(s.start, s.end);
      sentences.push({ blockIndex, blockId: b.id, start: s.start, end: s.end, text, indexInBlock });
      totalChars += text.length;
    });
  });
  const headings = blocks
    .map((b, blockIndex) => ({ b, blockIndex }))
    .filter(({ b }) => b.type === 'heading')
    .map(({ b, blockIndex }) => ({ blockId: b.id, blockIndex, level: b.level, text: b.text, sentenceIndex: firstSentenceOfBlock[blockIndex] }));
  return { blocks, sentences, headings, firstSentenceOfBlock, totalChars, ...meta };
}

/** Index of the sentence containing character `offset` of block `blockIndex`. */
export function sentenceAt(doc, blockIndex, offset) {
  const first = doc.firstSentenceOfBlock[blockIndex];
  if (first === undefined) return -1;
  let found = first;
  for (let i = first; i < doc.sentences.length && doc.sentences[i].blockIndex === blockIndex; i++) {
    found = i;
    if (offset < doc.sentences[i].end) break;
  }
  return found;
}

/** Characters from sentence `index` (inclusive) to the end, for the time-left estimate. */
export function charsRemaining(doc, index) {
  let n = 0;
  for (let i = Math.max(0, index); i < doc.sentences.length; i++) n += doc.sentences[i].text.length;
  return n;
}

export function normaliseForMatch(s) {
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Finds the sentence where "read from here" should start, from the anchor (spec 4).
 * Returns -1 if the anchor cannot be matched, so reading starts at the top and the panel says so.
 */
export function findAnchorSentence(doc, anchor) {
  const a = normaliseForMatch(anchor ?? '');
  if (a.length < 3) return -1;
  const attempts = [a, a.slice(0, 40), a.slice(0, 20)].filter((x, i, arr) => x.length >= 3 && arr.indexOf(x) === i);
  for (const needle of attempts) {
    for (let bi = 0; bi < doc.blocks.length; bi++) {
      const text = normaliseForMatch(doc.blocks[bi].text);
      const at = text.indexOf(needle);
      if (at >= 0) return sentenceAt(doc, bi, at);
    }
  }
  return -1;
}

export function formatTimeLeft(chars, speed, charsPerSecondAt1x) {
  const seconds = chars / (charsPerSecondAt1x * speed);
  return Math.max(0, Math.round(seconds / 60));
}
