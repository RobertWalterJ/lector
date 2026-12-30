// SPDX-License-Identifier: GPL-3.0-or-later
// The version of the PDF reading engine, in its own tiny file so the app can tell a stale saved
// reading from a current one without loading the engine itself. Bump it whenever pdf-layout.js,
// pdf-order.js, pdf-tagged.js or pdf-text.js would read a file differently.
export const LAYOUT_VERSION = 8;
