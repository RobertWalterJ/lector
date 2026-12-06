// SPDX-License-Identifier: GPL-3.0-or-later
// Reads a table aloud. If the first row looks like column headings, every later row is read as
// "Heading: value, Heading: value"; otherwise a row is its cells joined by commas. Empty cells are
// skipped. Shared by the PDF and Word readers.
import { cleanText } from '../extractor/blocks.js';

const NUMERIC = /^[-+(]?[$]?\d[\d,.]*\s*%?[)]?$/;

/** @param {string[][]} rows cells as text; empty cells kept so columns line up */
export function looksLikeHeader(rows) {
  if (rows.length < 2) return false;
  const head = rows[0].map((c) => cleanText(c));
  const filled = head.filter(Boolean);
  if (head.length < 2 || filled.length < 2) return false;
  if (filled.filter((c) => !NUMERIC.test(c)).length / filled.length < 0.7) return false;
  return rows.slice(1).every((r) => r.length === head.length);
}

/**
 * @param {string[][]} rows
 * @returns {string[]} one line of text per row to read (the header row is not repeated)
 */
export function tableLines(rows) {
  return tableLinesWithRows(rows).map((l) => l.text);
}

/** Like tableLines, but each line says which input row it came from (for page geometry). */
export function tableLinesWithRows(rows) {
  const clean = rows.map((r) => r.map((c) => cleanText(c)));
  const header = looksLikeHeader(clean);
  const lines = [];
  const body = header ? clean.slice(1) : clean;
  const base = header ? 1 : 0;
  for (const [ri, r] of body.entries()) {
    const cells = header ? r.map((c, i) => (c ? `${clean[0][i] ? `${clean[0][i]}: ` : ''}${c}` : '')) : r;
    const line = cells.filter(Boolean).join(', ');
    if (line) lines.push({ text: line, row: ri + base });
  }
  return lines;
}
