import { describe, it, expect } from 'vitest';
import { validateMessage, validateExtractResponse, isBlock, isPanelSender } from '../src/shared/validate-message.js';
import { ACTIONS } from '../src/constants.js';

describe('validateMessage', () => {
  it('accepts well-formed messages', () => {
    expect(validateMessage({ type: ACTIONS.PANEL_READY }).ok).toBe(true);
    expect(validateMessage({ type: ACTIONS.EXTRACT, tabId: 4, mode: 'page' }).ok).toBe(true);
    expect(validateMessage({ type: ACTIONS.COMMAND, name: 'play-pause' }).ok).toBe(true);
    expect(validateMessage({ type: ACTIONS.READ_REQUEST, id: 1, mode: 'selection', tabId: 2, selectionText: 'hi' }).ok).toBe(true);
  });

  it('rejects non-objects, arrays and unknown types', () => {
    for (const bad of [null, undefined, 5, 'x', [], { type: 'nope' }, {}, { type: 42 }]) expect(validateMessage(bad).ok).toBe(false);
  });

  it('rejects missing, extra and wrongly typed fields', () => {
    expect(validateMessage({ type: ACTIONS.EXTRACT, mode: 'page' }).ok).toBe(false);
    expect(validateMessage({ type: ACTIONS.EXTRACT, tabId: '4', mode: 'page' }).ok).toBe(false);
    expect(validateMessage({ type: ACTIONS.EXTRACT, tabId: 4, mode: 'evil' }).ok).toBe(false);
    expect(validateMessage({ type: ACTIONS.EXTRACT, tabId: 4, mode: 'page', extra: 1 }).ok).toBe(false);
    expect(validateMessage({ type: ACTIONS.EXTRACT, tabId: -1, mode: 'page' }).ok).toBe(false);
    expect(validateMessage({ type: ACTIONS.EXTRACT, tabId: 1.5, mode: 'page' }).ok).toBe(false);
  });

  it('rejects oversized strings', () => {
    expect(validateMessage({ type: ACTIONS.READ_REQUEST, id: 1, mode: 'selection', tabId: 2, selectionText: 'x'.repeat(200001) }).ok).toBe(false);
  });

  it('rejects prototype-polluting keys', () => {
    expect(validateMessage(JSON.parse('{"type":"panel-ready","__proto__":{"a":1}}')).ok).toBe(false);
    expect(validateMessage(JSON.parse('{"type":"panel-ready","constructor":1}')).ok).toBe(false);
    expect(validateMessage(JSON.parse('{"type":"extract","tabId":1,"mode":"page","prototype":1}')).ok).toBe(false);
  });

  it('rejects inherited types such as "toString"', () => {
    expect(validateMessage({ type: 'toString' }).ok).toBe(false);
    expect(validateMessage({ type: 'hasOwnProperty' }).ok).toBe(false);
  });

  it('survives random garbage', () => {
    const junk = [() => 1, Symbol('s'), new Date(), new Map(), Object.create({ type: ACTIONS.PANEL_READY }), { type: ACTIONS.PANEL_READY, a: undefined }];
    for (const j of junk) expect(() => validateMessage(j)).not.toThrow();
    expect(validateMessage(Object.create({ type: ACTIONS.PANEL_READY })).ok).toBe(false);
  });
});

describe('validateExtractResponse', () => {
  const block = { id: 0, type: 'paragraph', text: 'Hello.' };

  it('accepts a good result and copies only known fields', () => {
    const r = validateExtractResponse({ ok: true, blocks: [block], title: 'T', source: 's.com' });
    expect(r.ok).toBe(true);
    expect(r.value.blocks).toEqual([block]);
  });

  it('accepts an error code from the fixed list only', () => {
    expect(validateExtractResponse({ ok: false, code: 'no-text' }).ok).toBe(true);
    expect(validateExtractResponse({ ok: false, code: '<script>' }).ok).toBe(false);
    expect(validateExtractResponse({ ok: false, code: 'no-text', detail: 'x' }).ok).toBe(false);
  });

  it('rejects malformed blocks', () => {
    for (const b of [
      { id: 0, type: 'paragraph', text: '' },
      { id: 0, type: 'script', text: 'x' },
      { id: -1, type: 'paragraph', text: 'x' },
      { id: 0, type: 'heading', text: 'x' },
      { id: 0, type: 'heading', level: 9, text: 'x' },
      { id: 0, type: 'paragraph', text: 'x', level: 2 },
      { id: 0, type: 'paragraph', text: 'x', html: '<b>' },
      { id: 0, type: 'paragraph', text: 5 },
    ]) {
      expect(isBlock(b)).toBe(false);
      expect(validateExtractResponse({ ok: true, blocks: [b], title: '', source: '' }).ok).toBe(false);
    }
  });

  it('accepts a heading with a level', () => {
    expect(isBlock({ id: 1, type: 'heading', level: 2, text: 'Title' })).toBe(true);
  });
});

describe('isPanelSender', () => {
  const url = 'chrome-extension://abc/sidepanel/sidepanel.html';
  it('accepts only our panel page', () => {
    expect(isPanelSender({ id: 'abc', url }, 'abc', url)).toBe(true);
    expect(isPanelSender({ id: 'abc', url: url + '#x' }, 'abc', url)).toBe(true);
  });
  it('rejects other extensions, tabs and pages', () => {
    expect(isPanelSender({ id: 'zzz', url }, 'abc', url)).toBe(false);
    expect(isPanelSender({ id: 'abc', url, tab: { id: 1 } }, 'abc', url)).toBe(false);
    expect(isPanelSender({ id: 'abc', url: 'https://evil.example/' }, 'abc', url)).toBe(false);
    expect(isPanelSender(undefined, 'abc', url)).toBe(false);
  });
});
