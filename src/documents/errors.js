// SPDX-License-Identifier: GPL-3.0-or-later
// One error type for everything that can go wrong opening a document. The app turns each code
// into a plain sentence.

export class DocumentError extends Error {
  /** @param {'scanned'|'drm'|'unsupported'|'too-big'|'no-text'|'unreadable'|'password'} code */
  constructor(code, detail) {
    super(code);
    this.name = 'DocumentError';
    this.code = code;
    this.detail = detail;
  }
}
