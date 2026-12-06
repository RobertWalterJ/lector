// SPDX-License-Identifier: GPL-3.0-or-later
// Settings > About > "Why the name Lector": a short story, with a photo when the build includes one.
// The photo is assets/lector-1929.webp (see scripts/make-about-photo.cjs). Without it, the sheet is just the text.
import { h } from '../../../src/shared/dom.js';
import { openSheet } from './sheet.js';

export const ABOUT_PHOTO = 'assets/lector-1929.webp';
export const ABOUT_COPY = Object.freeze({
  title: 'Why the name Lector',
  history: 'In 1865, cigar makers in Cuba began hiring a reader of their own, a lector, to read newspapers and books aloud while they worked. The custom spread to Ybor City in Tampa, Florida. It ended in the United States after the 1931 strike, and it continues in Cuba today.',
  name: 'Lector is named for those readers. You choose what to hear, and it reads to you.',
  caption: 'A lector reading at the Cuesta-Rey Cigar Company, Tampa, Florida, 1929. Public domain, via Wikimedia Commons.',
});

export function openAboutLector() {
  return openSheet({
    title: ABOUT_COPY.title,
    build(body) {
      // The picture and its caption stay out of the page until the file has loaded, and go if it is missing.
      const img = h('img', { class: 'about-photo-img', attrs: { src: ABOUT_PHOTO, alt: 'A lector reading aloud to cigar workers, Tampa, 1929.', decoding: 'async' } });
      const figure = h('figure', { class: 'about-photo', attrs: { hidden: true } }, img, h('figcaption', { class: 'about-caption', text: ABOUT_COPY.caption }));
      img.addEventListener('load', () => { figure.hidden = false; });
      img.addEventListener('error', () => figure.remove());
      body.append(
        figure,
        h('p', { class: 'about-story', text: ABOUT_COPY.history }),
        h('p', { class: 'about-story', text: ABOUT_COPY.name }),
      );
    },
  });
}
