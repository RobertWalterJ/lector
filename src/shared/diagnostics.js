// SPDX-License-Identifier: GPL-3.0-or-later
// The diagnostic report (spec 5.7). Plain text the user reads in full before copying.
// It never contains page text, selected text, PDF content, URLs, document titles, reading
// history or dictionary entries. Nothing is sent from inside the extension.
import { APP_NAME } from '../constants.js';

function chromeVersion() {
  return /Chrome\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? 'unknown';
}

function platform() {
  return navigator.userAgentData?.platform || /\(([^)]+)\)/.exec(navigator.userAgent)?.[1]?.split(';')[0] || 'unknown';
}

/** @param {object} prefs  @param {{code: string, at: string}[]} errors */
export async function buildDiagnosticReport(prefs, errors) {
  const manifest = chrome.runtime.getManifest();
  const lines = [
    `${APP_NAME} diagnostic report`,
    `Extension version: ${manifest.version}`,
    `Chrome version: ${chromeVersion()}`,
    `Operating system: ${platform()}`,
    // The Natural voice name (for example "alba") is a fixed list item, never anything the person read.
    `Voice: ${prefs.engine === 'piper' ? `Natural (${prefs.piperVoice})` : 'Basic'}`,
    `Runs on: ${prefs.engine === 'piper' ? 'processor (WebAssembly)' : 'system voice'}`,
    `Cross-origin isolated: ${globalThis.crossOriginIsolated ? 'yes' : 'no'}`,
    `Word highlight: ${prefs.wordHighlight ? 'on' : 'off'}`,
    `Recent error codes: ${errors.length ? errors.map((e) => `${e.code} (${e.at})`).join(', ') : 'none'}`,
  ];
  return lines.join('\n') + '\n';
}
