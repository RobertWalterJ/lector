// SPDX-License-Identifier: GPL-3.0-or-later
// Works out what was shared into Lector. Chrome's Share menu sends the page address, sometimes
// with the page title before it. Another app may send a selection, which can contain a link.
// Rule: if what is left after taking out the first link is short (a title at most), it is a link
// to fetch; otherwise the shared text itself is what to read.

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/i;
const TRAILING = /[).,;:!?\]}'"»”’]+$/;
const TITLE_MAX = 300;

/** @returns {{kind: 'url', url: string, title: string} | {kind: 'text', text: string, title: string} | null} */
export function interpretShared(input) {
  const text = String(input?.text ?? '').trim();
  const subject = String(input?.subject ?? '').trim().slice(0, TITLE_MAX);
  if (!text) return null;
  const m = URL_RE.exec(text);
  if (m) {
    const url = m[0].replace(TRAILING, '');
    const rest = (text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length)).replace(/\s+/g, ' ').trim();
    if (rest.length <= TITLE_MAX && !/\n\s*\n/.test(text) && isWebUrl(url)) {
      return { kind: 'url', url, title: subject || rest.replace(/^["“]|["”]$/g, '') };
    }
  }
  return { kind: 'text', text, title: subject || firstWords(text) };
}

const PLAY_BOOKS_RE = /\bhttps?:\/\/(?:play\.google\.com\/store\/books|books\.google\.[a-z.]+\/|play\.google\.com\/books\/)/i;
const PLAY_BOOKS_QUOTE_RE = /\bExcerpt from\b[^\n]*\bThis material may be protected by copyright\b/i;

/**
 * True when what was shared came from the Play Books app: a link to the book's store page (Play Books
 * sends only a short quote plus that link, never the book), or the app's "Excerpt from ..." wording.
 */
export function isPlayBooksShare(input) {
  const text = String(input?.text ?? '');
  const subject = String(input?.subject ?? '');
  return PLAY_BOOKS_RE.test(text) || PLAY_BOOKS_RE.test(subject) || PLAY_BOOKS_QUOTE_RE.test(text);
}

export function isWebUrl(s) {
  try {
    const u = new URL(s);
    return (u.protocol === 'https:' || u.protocol === 'http:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

/** A short title for pasted text: its first line, cut at a word, about 60 characters. */
export function firstWords(text, max = 60) {
  const line = String(text).split(/\n/).map((s) => s.trim()).find(Boolean) ?? '';
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > 30 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, '')}…`;
}
