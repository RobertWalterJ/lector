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
 * Fetches a page and reads it into blocks.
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
  if (type && !/html|xml|text\/plain/i.test(type)) throw new ArticleError('not-html', type);
  const body = typeof res.data === 'string' ? res.data : '';
  if (/text\/plain/i.test(type)) {
    const blocks = blocksFromText(body);
    if (!blocks.length) throw new ArticleError('no-text');
    return { title: hostOf(res.url || url), source: hostOf(res.url || url), blocks };
  }
  return articleFromHtml(body, res.url || url);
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
