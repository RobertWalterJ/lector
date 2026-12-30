// SPDX-License-Identifier: GPL-3.0-or-later
// What the reader says when something will not open: a title, the plain cause, an icon, and the next steps.
// `steps` are ids the reader turns into buttons: 'retry' (only offered when there is something to retry),
// 'file' (open another file), 'paste' (paste the text instead). Pure data, so every code is tested.

const FILE = ['file', 'paste'];

/** code -> [title, reason, icon, steps] */
const TABLE = {
  // web pages
  'bad-url': ["That isn’t a web address", "Lector can only open links that start with http or https.", 'link', ['paste']],
  offline: ["Couldn’t reach that page", 'There may be no connection, or the site is not answering. You can also copy the text and paste it into Lector.', 'wifiOff', ['retry', 'paste']],
  'not-html': ["That link isn’t a web page", 'Lector can read web pages and PDFs. This link leads to something else.', 'link', ['paste']],
  'too-big': ['That page is too big', 'Lector reads pages up to a reasonable size, and this one is over it.', 'alert', ['paste']],
  'no-text': ['No text on that page', 'The page may need you to sign in, or it may be mostly pictures. Copy the text and paste it into Lector instead.', 'file', ['paste']],
  // documents
  scanned: ['This PDF is pictures of pages', 'There is no text to read aloud. The Android app can read scanned pages when you choose Scan a page.', 'file', FILE],
  drm: ['This book is protected', "Its publisher locks it, so Lector can’t read it. It still opens in the app you bought it from.", 'lock', FILE],
  unsupported: ["Lector can’t read that kind of file", 'It reads PDF, books (EPUB, Kindle, FB2, CBZ), Word (.docx) and text files.', 'file', FILE],
  'doc-too-big': ['That file is too big', 'The limit is 60 MB.', 'alert', FILE],
  'doc-empty': ['No text in that file', 'It may be empty, or made of pictures. Copy the text and paste it into Lector if you can.', 'file', FILE],
  'no-words': ['No words in those pages', 'The pages may be pictures. Try Scan a page, or paste the text.', 'file', FILE],
  unreadable: ["Couldn’t open that file", 'It may be damaged, or not the kind of file its name says.', 'alert', FILE],
  password: ['This PDF needs a password', "Lector can’t open protected files. Save an unprotected copy, then open that.", 'lock', FILE],
  slow: ["That was taking too long", 'Lector stopped so you are not left waiting. Try again, or open a smaller file.', 'alert', ['retry', ...FILE]],
  unknown: ['Something went wrong', 'Lector could not open that. Try again, or paste the text instead.', 'alert', ['retry', 'paste']],
};

/** A shorter, one-sentence version for a toast (Save for later). */
const oneLine = ([title, reason]) => `${title}. ${reason}`;

/**
 * @param {string} code  an ArticleError or DocumentError code
 * @param {string|number|null} [detail]  the HTTP status for 'http'
 * @returns {{code: string, title: string, reason: string, icon: string, steps: string[], message: string}}
 */
export function describeError(code, detail = null) {
  if (code === 'http') {
    const row = [`That page didn’t open`, `The site answered with an error (${detail || 'unknown'}).`, 'alert', ['retry', 'paste']];
    return { code, title: row[0], reason: row[1], icon: row[2], steps: row[3], message: oneLine(row) };
  }
  const known = TABLE[code];
  const row = known ?? TABLE.unknown;
  return { code: known ? code : 'unknown', title: row[0], reason: row[1], icon: row[2], steps: [...row[3]], message: oneLine(row) };
}

export const ERROR_CODES = Object.freeze(Object.keys(TABLE));

/** What each step is called on its button. */
export const STEP_LABEL = Object.freeze({ retry: 'Try again', file: 'Open another file', paste: 'Paste the text instead' });
