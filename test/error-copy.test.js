// @vitest-environment jsdom
// Every error the reader can show has a title, a plain cause, an icon that exists, and a next step that exists.
import { describe, it, expect } from 'vitest';
import { ERROR_CODES, STEP_LABEL, describeError } from '../mobile/web/lib/error-copy.js';
import { icon } from '../mobile/web/ui/icons.js';
import { ArticleError } from '../mobile/web/lib/article.js';

describe('error copy', () => {
  const all = [...ERROR_CODES, 'http', 'not-a-code'];
  it('gives every code a title, a reason, a drawn icon and known next steps', () => {
    for (const code of all) {
      const e = describeError(code, 503);
      expect(e.title.length, code).toBeGreaterThan(5);
      expect(e.reason.length, code).toBeGreaterThan(15);
      expect(icon(e.icon).childNodes.length, `${code} icon ${e.icon}`).toBeGreaterThan(0);
      expect(e.steps.length, code).toBeGreaterThan(0);
      for (const s of e.steps) expect(Object.keys(STEP_LABEL), `${code} step ${s}`).toContain(s);
    }
  });
  it('writes plain Canadian copy: no em dashes, no straight apostrophes', () => {
    for (const code of all) {
      const e = describeError(code, 404);
      expect(`${e.title} ${e.reason}`, code).not.toMatch(/\u2014|[a-z]'[a-z]/);
    }
  });
  it('offers a file the way out of a file problem, and Try again only where it can help', () => {
    expect(describeError('unreadable').steps).toEqual(['file', 'paste']);
    expect(describeError('password').steps).toEqual(['file', 'paste']);
    expect(describeError('offline').steps[0]).toBe('retry');
    expect(describeError('slow').steps[0]).toBe('retry');
  });
  it('names the HTTP status, and falls back for a code it does not know', () => {
    expect(describeError('http', 503).reason).toMatch(/503/);
    expect(describeError('nonsense').code).toBe('unknown');
  });
  it('covers every code the article fetcher can raise', () => {
    const src = ['bad-url', 'offline', 'not-html', 'too-big', 'no-text', 'http'];
    for (const code of src) expect(() => new ArticleError(code)).not.toThrow();
    for (const code of src.filter((c) => c !== 'http')) expect(ERROR_CODES).toContain(code);
  });
});
