// SPDX-License-Identifier: GPL-3.0-or-later
// Turns a shared web address into reading blocks, on the phone. The page is fetched natively
// (no proxy, so the address goes only to the site itself), parsed with DOMParser (which never runs
// scripts or loads images), cleaned the same way the extension's extractor cleans a live page, and
// read with Mozilla Readability. The HTML is untrusted throughout: only text comes out.
import { Readability } from '@mozilla/readability';
import { extractBlocks, blocksFromText, neutralise, cleanText } from '../../../src/extractor/blocks.js';
import { LIMITS } from '../../../src/constants.js';
import { isWebUrl } from './shared-input.js';

export const MAX_HTML_CHARS = 8_000_000;
export const MAX_PDF_BYTES = 60 * 1024 * 1024; // the same cap as a file opened from the phone

export class ArticleError extends Error {
  /** @param {'bad-url'|'offline'|'http'|'not-html'|'too-big'|'no-text'} code */
  constructor(code, detail) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

/**
 * @param {string} html
 * @param {string} url
 * @param {{parse?: (html: string) => Document}} [o]
 * @returns {{title: string, source: string, blocks: object[], truncatedAt?: string}}
 */
export function articleFromHtml(html, url, { parse = (s) => new DOMParser().parseFromString(s, 'text/html') } = {}) {
  if (typeof html !== 'string' || !html.trim()) throw new ArticleError('no-text');
  if (html.length > MAX_HTML_CHARS) throw new ArticleError('too-big');
  const source = hostOf(url);
  let title = '';
  let result = { blocks: [] };
  try {
    const doc = neutralise(parse(html));
    title = cleanText(doc.title ?? '');
    const article = new Readability(doc, { keepClasses: false, charThreshold: 200 }).parse();
    if (article?.title) title = cleanText(article.title);
    if (article?.content) result = extractBlocks(parse(article.content).body);
  } catch {
    result = { blocks: [] };
  }
  if (!result.blocks.length) {
    // Readability found no article: fall back to the visible text of a fresh, neutralised copy.
    try {
      result = extractBlocks(neutralise(parse(html)).body);
    } catch {
      result = { blocks: [] };
    }
  }
  if (!result.blocks.length) throw new ArticleError('no-text');
  const out = { title: (title || source).slice(0, LIMITS.MAX_TITLE_CHARS), source, blocks: result.blocks };
  if (result.truncatedAt) out.truncatedAt = result.truncatedAt;
  return out;
}

/**
 * Fetches a page and reads it into blocks. A link to a PDF returns {kind: 'pdf-bytes', bytes, name}
 * instead, for the document reader.
 * @param {string} url
 * @param {{get: (o: object) => Promise<{status: number, headers: object, data: any}>}} http  CapacitorHttp
 */
export async function fetchArticle(url, http) {
  if (!isWebUrl(url)) throw new ArticleError('bad-url');
  let res;
  try {
    res = await http.get({
      url,
      responseType: 'text',
      headers: { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' },
      connectTimeout: 15000,
      readTimeout: 30000,
      shouldEncodeUrlParams: false,
    });
  } catch (e) {
    throw new ArticleError('offline', e?.message);
  }
  if (!res || res.status < 200 || res.status >= 300) throw new ArticleError('http', String(res?.status ?? ''));
  const type = headerOf(res.headers, 'content-type');
  if (/application\/pdf/i.test(type) || (/octet-stream/i.test(type) && /\.pdf$/i.test(pathOf(res.url || url)))) return fetchPdf(res.url || url, http);
  if (type && !/html|xml|text\/plain/i.test(type)) throw new ArticleError('not-html', type);
  const body = typeof res.data === 'string' ? res.data : '';
  if (/text\/plain/i.test(type)) {
    const blocks = blocksFromText(body);
    if (!blocks.length) throw new ArticleError('no-text');
    return { title: hostOf(res.url || url), source: hostOf(res.url || url), blocks };
  }
  return articleFromHtml(body, res.url || url);
}

/**
 * A link that turns out to be a PDF is fetched again as bytes. CapacitorHttp returns binary bodies
 * as base64 text on Android; a plain ArrayBuffer (desktop test harness) is accepted too.
 * @returns {Promise<{kind: 'pdf-bytes', bytes: Uint8Array, name: string}>}
 */
async function fetchPdf(url, http) {
  let res;
  try {
    res = await http.get({
      url,
      responseType: 'arraybuffer',
      headers: { Accept: 'application/pdf,*/*;q=0.5' },
      connectTimeout: 15000,
      readTimeout: 120000,
      shouldEncodeUrlParams: false,
    });
  } catch (e) {
    throw new ArticleError('offline', e?.message);
  }
  if (!res || res.status < 200 || res.status >= 300) throw new ArticleError('http', String(res?.status ?? ''));
  const data = res.data;
  if (typeof data === 'string' && data.length > (MAX_PDF_BYTES * 4) / 3 + 4) throw new ArticleError('too-big');
  const bytes = typeof data === 'string' ? base64ToBytes(data) : data instanceof ArrayBuffer ? new Uint8Array(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null;
  if (!bytes?.length) throw new ArticleError('no-text');
  if (bytes.length > MAX_PDF_BYTES) throw new ArticleError('too-big');
  return { kind: 'pdf-bytes', bytes, name: pdfNameOf(res.url || url) };
}

export function base64ToBytes(b64) {
  try {
    const bin = atob(b64.replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    throw new ArticleError('no-text');
  }
}

function pathOf(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
}

/** A file name for a PDF link: the last part of the path, else the site name. */
export function pdfNameOf(url) {
  let last = '';
  try {
    last = decodeURIComponent(pathOf(url).split('/').filter(Boolean).pop() ?? '');
  } catch {
    last = '';
  }
  if (!last) last = hostOf(url) || 'document';
  return /\.pdf$/i.test(last) ? last : `${last}.pdf`;
}

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '').slice(0, LIMITS.MAX_SOURCE_CHARS);
  } catch {
    return '';
  }
}

function headerOf(headers, name) {
  if (!headers) return '';
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === name) return String(v);
  return '';
}
