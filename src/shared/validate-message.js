// SPDX-License-Identifier: GPL-3.0-or-later
// One shared validator for every message crossing an extension boundary (spec 7.2).
// Anything unknown, oversized, extra-keyed or malformed is rejected, never repaired.
import { ACTIONS, READ_MODES, LIMITS } from '../constants.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BLOCK_TYPES = new Set(['heading', 'paragraph', 'listItem', 'quote', 'tableRow']);
const COMMAND_NAMES = new Set(['play-pause', 'next-sentence', 'prev-sentence', 'repeat-sentence', 'slower', 'faster']);

const isPlain = (o) => {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) return false;
  const proto = Object.getPrototypeOf(o);
  return proto === Object.prototype || proto === null;
};
const hasForbiddenKey = (o) => Object.keys(o).some((k) => FORBIDDEN_KEYS.has(k));

const str = (max) => (v) => typeof v === 'string' && v.length <= max;
const int = (min, max) => (v) => Number.isInteger(v) && v >= min && v <= max;
const oneOf = (set) => (v) => typeof v === 'string' && set.has(v);

export function isBlock(b) {
  if (!isPlain(b) || hasForbiddenKey(b)) return false;
  const keys = Object.keys(b);
  const allowed = b.type === 'heading' ? ['id', 'type', 'level', 'text'] : ['id', 'type', 'text'];
  if (keys.length !== allowed.length || !keys.every((k) => allowed.includes(k))) return false;
  if (!int(0, LIMITS.MAX_BLOCKS)(b.id)) return false;
  if (!BLOCK_TYPES.has(b.type)) return false;
  if (b.type === 'heading' && !int(1, 6)(b.level)) return false;
  return typeof b.text === 'string' && b.text.length > 0 && b.text.length <= LIMITS.MAX_BLOCK_CHARS;
}

function checkBlocks(blocks) {
  if (!Array.isArray(blocks) || blocks.length > LIMITS.MAX_BLOCKS) return false;
  let total = 0;
  for (const b of blocks) {
    if (!isBlock(b)) return false;
    total += b.text.length;
    if (total > LIMITS.MAX_TEXT_CHARS) return false;
  }
  return true;
}

const MODES = new Set(Object.values(READ_MODES));

const SCHEMAS = {
  [ACTIONS.PANEL_READY]: { required: {}, optional: {} },
  [ACTIONS.READ_REQUEST]: {
    required: { id: int(0, Number.MAX_SAFE_INTEGER), mode: oneOf(MODES), tabId: int(0, 2 ** 31) },
    optional: { selectionText: str(LIMITS.MAX_SELECTION_CHARS) },
  },
  [ACTIONS.EXTRACT]: {
    required: { tabId: int(0, 2 ** 31), mode: oneOf(MODES) },
    optional: { selectionText: str(LIMITS.MAX_SELECTION_CHARS) },
  },
  [ACTIONS.COMMAND]: { required: { name: oneOf(COMMAND_NAMES) }, optional: {} },
};

/** @returns {{ok: true, value: object} | {ok: false}} */
export function validateMessage(msg) {
  if (!isPlain(msg) || hasForbiddenKey(msg)) return { ok: false };
  const schema = Object.hasOwn(SCHEMAS, msg.type) ? SCHEMAS[msg.type] : null;
  if (!schema) return { ok: false };
  const value = { type: msg.type };
  for (const key of Object.keys(msg)) {
    if (key === 'type') continue;
    if (!Object.hasOwn(schema.required, key) && !Object.hasOwn(schema.optional, key)) return { ok: false };
  }
  for (const [key, check] of Object.entries(schema.required)) {
    if (!Object.hasOwn(msg, key) || !check(msg[key])) return { ok: false };
    value[key] = msg[key];
  }
  for (const [key, check] of Object.entries(schema.optional)) {
    if (!Object.hasOwn(msg, key)) continue;
    if (!check(msg[key])) return { ok: false };
    value[key] = msg[key];
  }
  return { ok: true, value };
}

/**
 * Validates the extractor's output. It is derived from page content, so it is untrusted.
 * Error results carry only a code from a fixed list.
 */
export const EXTRACT_ERROR_CODES = new Set(['unreadable-page', 'no-text', 'no-selection', 'inject-failed', 'tab-gone']);

export function validateExtractResponse(res) {
  if (!isPlain(res) || hasForbiddenKey(res)) return { ok: false };
  if (res.ok === false) {
    return typeof res.code === 'string' && EXTRACT_ERROR_CODES.has(res.code) && Object.keys(res).length === 2
      ? { ok: true, value: { ok: false, code: res.code } }
      : { ok: false };
  }
  const allowed = new Set(['ok', 'blocks', 'title', 'source', 'anchor', 'truncatedAt', 'selectionOnly']);
  if (res.ok !== true || !Object.keys(res).every((k) => allowed.has(k))) return { ok: false };
  if (!checkBlocks(res.blocks)) return { ok: false };
  if (!str(LIMITS.MAX_TITLE_CHARS)(res.title ?? '') || !str(LIMITS.MAX_SOURCE_CHARS)(res.source ?? '')) return { ok: false };
  if (res.anchor !== undefined && !str(LIMITS.MAX_ANCHOR_CHARS)(res.anchor)) return { ok: false };
  if (res.truncatedAt !== undefined && !str(LIMITS.MAX_TITLE_CHARS)(res.truncatedAt)) return { ok: false };
  if (res.selectionOnly !== undefined && typeof res.selectionOnly !== 'boolean') return { ok: false };
  return {
    ok: true,
    value: {
      ok: true,
      blocks: res.blocks.map((b) => ({ ...b })),
      title: res.title ?? '',
      source: res.source ?? '',
      anchor: res.anchor,
      truncatedAt: res.truncatedAt,
      selectionOnly: res.selectionOnly === true,
    },
  };
}

/** Sender checks. `extensionId` is chrome.runtime.id; `panelUrl` the packaged panel page. */
export function isPanelSender(sender, extensionId, panelUrl) {
  return Boolean(sender) && sender.id === extensionId && !sender.tab && typeof sender.url === 'string' && sender.url.startsWith(panelUrl);
}
export function isServiceWorkerSender(sender, extensionId, workerUrl) {
  return Boolean(sender) && sender.id === extensionId && !sender.tab && typeof sender.url === 'string' && sender.url.startsWith(workerUrl);
}
