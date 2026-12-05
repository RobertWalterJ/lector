// SPDX-License-Identifier: GPL-3.0-or-later
// All interface text comes from _locales/*/messages.json through chrome.i18n (spec 2.13).
// "{Name}" in a message is replaced with the product name, so renaming costs one edit.
import { APP_NAME } from '../constants.js';

let table = null; // test/preview override: { key: message }

export function setMessages(messages) {
  table = messages;
}

function raw(key, subs) {
  if (table) return table[key] ?? '';
  return globalThis.chrome?.i18n?.getMessage(key, subs) ?? '';
}

export function appName() {
  return raw('appName') || APP_NAME;
}

/** Looks up a message. Substitutions fill $1, $2 … in order. Missing keys return the key itself. */
export function t(key, ...subs) {
  let msg = raw(key, subs.map(String));
  if (!msg) return key;
  if (table) subs.forEach((s, i) => (msg = msg.replaceAll(`$${i + 1}`, String(s))));
  return msg.replaceAll('{Name}', appName());
}

/** Fills every element carrying data-i18n (textContent), data-i18n-label (aria-label) or data-i18n-title. */
export function localizeDom(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-label]')) el.setAttribute('aria-label', t(el.dataset.i18nLabel));
  // Visible tooltips show on hover AND keyboard focus (UX/UI spec 4.5); CSS reads data-tip.
  for (const el of (root.body ?? root).querySelectorAll('[data-i18n-title]')) el.dataset.tip = t(el.dataset.i18nTitle);
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
  if (root === document) document.title = t(document.documentElement.dataset.i18nTitle || 'appName');
}
