// SPDX-License-Identifier: GPL-3.0-or-later
// Pronunciation dictionary (spec 5.4): packs plus the user's own entries, applied to the
// audio only. The user's entries always win. Every substitution is recorded so highlighting
// can be mapped back to the displayed text.
import { LIMITS } from '../constants.js';

const WORD = '\\p{L}\\p{N}_';
// "capital" must stay case-sensitive even though the whole rule set matches without regard to case.
const NEXT_LOOKAHEAD = { digit: '(?=\\s*[\\d(])', capital: '(?=\\s+(?-i:\\p{Lu}))' };

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const looseApostrophes = (s) => s.replace(/['’]/g, "['’]");

/**
 * Rule shapes. Pack files are packaged and reviewed like code; the user's own entries are
 * always plain literals.
 *   { from, to }                           literal, whole words, case-insensitive
 *   { from, to, caseSensitive: true }      literal, exact case (acronyms such as "CA" or "OP")
 *   { from, to, next: 'digit'|'capital' }  literal, only when a number / capital word follows
 *   { pattern, to, caseSensitive? }        regular expression with NAMED groups only;
 *                                          "to" can use {name} to insert what a group matched
 * @typedef {{from?: string, pattern?: string, to: string, next?: 'digit'|'capital', caseSensitive?: boolean}} Entry
 * @param {Entry[][]} layers  lowest priority first; later layers win
 */
export function compileRules(layers) {
  const literals = new Map();
  const patternLayers = [];
  for (const layer of layers) {
    const pats = [];
    for (const e of layer) {
      if (!e || typeof e.to !== 'string') continue;
      if (typeof e.pattern === 'string' && e.pattern) pats.push(e);
      else if (typeof e.from === 'string' && e.from.trim()) {
        const key = `${e.caseSensitive ? e.from : e.from.toLowerCase()}|${e.next ?? ''}|${e.caseSensitive ? 1 : 0}`;
        literals.set(key, e);
      }
    }
    patternLayers.push(pats);
  }
  // Patterns first (later layers first), then literals longest-first, so the most specific wins.
  const ordered = [
    ...patternLayers.reverse().flat(),
    ...[...literals.values()].sort((x, y) => y.from.length - x.from.length),
  ];
  if (!ordered.length) return { regex: null, lookup: new Map() };

  const lookup = new Map();
  const parts = [];
  ordered.forEach((r, i) => {
    const flag = `r${i}`;
    let body;
    if (typeof r.pattern === 'string') {
      body = r.pattern.replace(/\(\?<([A-Za-z]\w*)>/g, `(?<${flag}_$1>`);
    } else {
      body = looseApostrophes(escapeRegex(r.from.trim())).replace(/\s+/g, '\\s+') + (r.next ? NEXT_LOOKAHEAD[r.next] ?? '' : '');
    }
    if (r.caseSensitive) body = `(?-i:${body})`;
    const part = `(?<${flag}>${body})`;
    try {
      new RegExp(part, 'iu'); // a bad rule is skipped, never fatal
    } catch {
      return;
    }
    lookup.set(flag, r);
    parts.push(part);
  });
  if (!parts.length) return { regex: null, lookup };
  const regex = new RegExp(`(?<![${WORD}])(?:${parts.join('|')})(?![${WORD}])`, 'giu');
  return { regex, lookup };
}

/**
 * @returns {{text: string, spans: {oStart: number, oEnd: number, nStart: number, nEnd: number}[]}}
 */
export function applyPronunciations(text, compiled) {
  if (!compiled?.regex) return { text, spans: [] };
  const spans = [];
  let out = '';
  let last = 0;
  compiled.regex.lastIndex = 0;
  for (const m of text.matchAll(compiled.regex)) {
    const flag = Object.keys(m.groups).find((k) => m.groups[k] !== undefined);
    const rule = compiled.lookup.get(flag);
    out += text.slice(last, m.index);
    const nStart = out.length;
    out += typeof rule.pattern === 'string' ? rule.to.replace(/\{(\w+)\}/g, (_, n) => m.groups[`${flag}_${n}`] ?? '') : rule.to;
    spans.push({ oStart: m.index, oEnd: m.index + m[0].length, nStart, nEnd: out.length });
    last = m.index + m[0].length;
  }
  out += text.slice(last);
  return { text: out, spans };
}

/**
 * Maps an index in the spoken text back to the displayed text.
 * Inside a replacement the whole replaced span is returned (spec: ambiguous means the whole span).
 * @returns {{index: number, span: {oStart: number, oEnd: number} | null}}
 */
export function mapToOriginal(spans, newIndex) {
  let shift = 0;
  for (const s of spans) {
    if (newIndex < s.nStart) break;
    if (newIndex < s.nEnd) return { index: s.oStart, span: { oStart: s.oStart, oEnd: s.oEnd } };
    shift = s.oEnd - s.nEnd;
  }
  return { index: newIndex + shift, span: null };
}

/**
 * Parses the plain-text import/export format: one "written -> spoken" per line.
 * Untrusted input: size-capped, validated line by line, never rendered as HTML.
 */
export function parseDictionaryText(raw) {
  const result = { entries: [], errors: [] };
  if (typeof raw !== 'string') return { entries: [], errors: [{ line: 0, reason: 'not-text' }] };
  if (new TextEncoder().encode(raw).length > LIMITS.DICT_IMPORT_BYTES) return { entries: [], errors: [{ line: 0, reason: 'too-large' }] };
  // eslint-disable-next-line no-control-regex
  const control = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
  raw.split(/\r?\n/).forEach((line, i) => {
    const text = line.trim();
    if (!text || text.startsWith('#')) return;
    if (control.test(text)) return result.errors.push({ line: i + 1, reason: 'bad-characters' });
    const at = text.indexOf('->');
    if (at < 1) return result.errors.push({ line: i + 1, reason: 'no-arrow' });
    const from = text.slice(0, at).trim();
    const to = text.slice(at + 2).trim();
    if (!from || !to) return result.errors.push({ line: i + 1, reason: 'empty' });
    if (from.length > LIMITS.DICT_ENTRY_CHARS || to.length > LIMITS.DICT_ENTRY_CHARS) return result.errors.push({ line: i + 1, reason: 'too-long' });
    result.entries.push({ from, to });
  });
  return result;
}

export function serializeDictionary(entries) {
  return entries.map((e) => `${e.from} -> ${e.to}`).join('\n') + (entries.length ? '\n' : '');
}

/** Splits entries across storage items so none exceeds the per-item limit. */
export function packForStorage(entries, itemBytes = LIMITS.DICT_ITEM_BYTES) {
  const enc = new TextEncoder();
  const items = [];
  let cur = [];
  let size = 2;
  for (const e of entries) {
    const bytes = enc.encode(JSON.stringify(e)).length + 1;
    if (cur.length && size + bytes > itemBytes) {
      items.push(cur);
      cur = [];
      size = 2;
    }
    cur.push(e);
    size += bytes;
  }
  if (cur.length) items.push(cur);
  const total = items.reduce((n, it) => n + enc.encode(JSON.stringify(it)).length, 0);
  return { items, total };
}
