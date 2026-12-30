// SPDX-License-Identifier: GPL-3.0-or-later
// First run: what an empty Library teaches, and the short built-in sample that lets a new person hear Lector at once.
// Pure data, so the wording is tested and the screen (ui/library.js) only draws it.

/** The sample’s title. It is a normal library item once opened, so it can be removed like any other. */
export const SAMPLE_TITLE = 'Hear how Lector reads';

/** A short text that shows the lamp and the underline at work, and says where the rest of the app is. */
export const SAMPLE_TEXT = [
  'Welcome to Lector. This is how it reads to you.',
  'The sentence being read is lit, and the word being spoken is underlined. Tap any sentence to start from there.',
  'To read a web page, open it in Chrome, tap Share, then choose Lector. To read a PDF, a book or a Word file, tap Add and open it. You can also paste any text.',
  'Pull up the player to change the speed, pick a voice or set a sleep timer.',
  'Everything stays on this phone. When you are ready, try a natural voice from Settings. It downloads once and then works with no connection.',
].join('\n\n');

/** The three ways in, in the order they are taught. `action` names a callback the Library is given. */
export const FIRST_RUN_STEPS = Object.freeze([
  { id: 'share', icon: 'share', title: 'Share from Chrome', text: 'On any web page, tap Share, then Lector.', action: null },
  { id: 'paste', icon: 'clipboard', title: 'Paste text or a link', text: 'Copy it anywhere, then paste it here.', action: 'onPaste' },
  { id: 'file', icon: 'file', title: 'Open a file', text: 'PDF, book, Word or a text file.', action: 'onFile' },
]);
