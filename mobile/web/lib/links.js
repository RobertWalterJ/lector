// SPDX-License-Identifier: GPL-3.0-or-later
// The only way a link from a document or a book leaves the app. A tap on a link in a book calls
// openExternal(); that checks the address (http or https only) and asks the phone's own browser to
// open it, through the native ShareIn.openLink, which checks it again. No link ever navigates the
// app's own page: a document cannot send the WebView anywhere.
import { safeLinkUrl } from '../../../src/shared/url-safety.js';

export { safeLinkUrl };

let opener = null;

/** @param {((url: string) => Promise<unknown>)|null} fn the native call; null in a browser, where nothing opens */
export function setExternalOpener(fn) {
  opener = typeof fn === 'function' ? fn : null;
}

/** @returns {Promise<boolean>} true when the system browser was asked to open the link */
export async function openExternal(href) {
  const url = safeLinkUrl(href);
  if (!url || !opener) return false;
  try {
    await opener(url);
    return true;
  } catch {
    return false;
  }
}

/**
 * A capture-phase click guard for the app's own page: no anchor in the app ever navigates the WebView.
 * (Downloads of a blob made by the app itself, with a download attribute, are left alone.)
 * @param {Document} doc
 */
export function guardNavigation(doc = document) {
  doc.addEventListener(
    'click',
    (e) => {
      const a = e.target?.closest?.('a[href]');
      if (!a || a.hasAttribute('download')) return;
      e.preventDefault();
      void openExternal(a.getAttribute('href'));
    },
    true,
  );
}
