// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { extractBlocks, blocksFromText, neutralise, cleanText } from '../src/extractor/blocks.js';
import { validateExtractResponse } from '../src/shared/validate-message.js';
import { EXTRACTOR_GLOBAL } from '../src/constants.js';

const html = (s) => new DOMParser().parseFromString(`<body>${s}</body>`, 'text/html').body;

describe('extractBlocks', () => {
  it('produces headings, paragraphs, list items, quotes and table rows', () => {
    const { blocks } = extractBlocks(
      html(`<h1>Report</h1><p>First <b>bold</b> para.</p><ul><li>One</li><li>Two</li></ul>
            <blockquote><p>Quoted.</p></blockquote>
            <table><tr><th>Name</th><th>Height</th></tr><tr><td>Tower</td><td>12</td></tr></table>`),
    );
    expect(blocks.map((b) => [b.type, b.text])).toEqual([
      ['heading', 'Report'],
      ['paragraph', 'First bold para.'],
      ['listItem', 'One'],
      ['listItem', 'Two'],
      ['quote', 'Quoted.'],
      ['tableRow', 'Name, Height'],
      ['tableRow', 'Tower, 12'],
    ]);
    expect(blocks[0].level).toBe(1);
    expect(blocks.map((b) => b.id)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('keeps loose text inside divs and splits at block children', () => {
    const { blocks } = extractBlocks(html('<div>Loose text <span>inline</span><p>Para</p>after</div>'));
    expect(blocks.map((b) => b.text)).toEqual(['Loose text inline', 'Para', 'after']);
  });

  it('shows markup as literal text and never as elements', () => {
    const { blocks } = extractBlocks(html('<p>&lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(1)&gt;</p>'));
    expect(blocks[0].text).toBe('<script>alert(1)</script> <img src=x onerror=alert(1)>');
  });

  it('strips zero-width, soft hyphen and bidirectional controls', () => {
    expect(cleanText('a​b­c‮d⁦e﻿f')).toBe('abcdef');
  });

  it('survives deep nesting (600 levels, 3x the depth cap) without overflowing the stack', () => {
    const doc = document.implementation.createHTMLDocument('x');
    // Built bottom-up: appending into a detached node avoids jsdom's quadratic ancestor checks.
    let node = doc.createElement('div');
    node.textContent = 'deep text';
    for (let i = 0; i < 600; i++) {
      const parent = doc.createElement('div');
      parent.appendChild(node);
      node = parent;
    }
    doc.body.appendChild(node);
    const { blocks } = extractBlocks(doc.body);
    expect(blocks.map((b) => b.text).join(' ')).toContain('deep text');
  }, 120000);

  it('stops at the size cap and says where', () => {
    const { blocks, truncatedAt } = extractBlocks(html('<h2>Section 1</h2><p>aaaa</p><h2>Section 9</h2><p>' + 'x'.repeat(100) + '</p>'), { maxChars: 40 });
    expect(blocks.length).toBeLessThan(4);
    expect(truncatedAt).toBe('Section 9');
  });

  it('handles 50,000 paragraphs quickly and keeps every block', () => {
    const body = html(Array.from({ length: 50000 }, (_, i) => `<p>Paragraph number ${i}.</p>`).join(''));
    const t0 = performance.now();
    const { blocks } = extractBlocks(body);
    const ms = performance.now() - t0;
    expect(blocks).toHaveLength(50000);
    expect(ms, "extraction of 50,000 paragraphs (jsdom is far slower than Chrome)").toBeLessThan(20000);
  }, 120000);

  it('truncates one enormous paragraph rather than failing', () => {
    const { blocks } = extractBlocks(html('<p>' + 'word '.repeat(1_200_000) + '</p>'));
    expect(blocks.length).toBe(1);
    expect(blocks[0].text.length).toBeLessThanOrEqual(200000);
  }, 60000);
});

describe('neutralise', () => {
  it('removes scripts, resources and event handlers', () => {
    const doc = new DOMParser().parseFromString(
      '<body onload="x()"><script>evil()</script><img src="http://x/y.png" onerror="z()"><iframe src="http://x"></iframe><p onclick="q()">Hi</p><a href="javascript:bad()">l</a></body>',
      'text/html',
    );
    neutralise(doc);
    expect(doc.querySelector('script,img,iframe')).toBeNull();
    expect(doc.body.hasAttribute('onload')).toBe(false);
    expect(doc.querySelector('p').hasAttribute('onclick')).toBe(false);
    expect(doc.querySelector('a').hasAttribute('href')).toBe(false);
  });
});

describe('blocksFromText', () => {
  it('makes one paragraph per line', () => {
    expect(blocksFromText('One.\n\nTwo.\n  Three.').map((b) => b.text)).toEqual(['One.', 'Two.', 'Three.']);
  });
});

describe('extractor entry (jsdom)', () => {
  beforeEach(() => {
    document.title = 'Staff Report';
    document.body.innerHTML = `<header><nav>Menu Home About</nav></header><article><h1>Staff Report</h1>${'<p>The applicant proposes a nine storey building with 140 units, and staff recommend approval of the application. </p>'.repeat(8)}<h2>Recommendations</h2><p>Council should approve the amendment as drafted.</p></article>`;
  });

  it('returns blocks that pass the shared validator', async () => {
    await import('../src/extractor/extractor.js');
    const result = globalThis[EXTRACTOR_GLOBAL]('page');
    expect(result.ok).toBe(true);
    expect(validateExtractResponse(result).ok).toBe(true);
    expect(result.blocks.some((b) => b.type === 'heading' && b.text === 'Recommendations')).toBe(true);
    expect(result.blocks.map((b) => b.text).join(' ')).not.toContain('Menu Home About');
  });

  it('reports no selection for selection mode', async () => {
    await import('../src/extractor/extractor.js');
    expect(globalThis[EXTRACTOR_GLOBAL]('selection')).toEqual({ ok: false, code: 'no-selection' });
  });

  it('returns an anchor for read-from-here when text is selected', async () => {
    await import('../src/extractor/extractor.js');
    const p = document.querySelectorAll('p')[3];
    const range = document.createRange();
    range.selectNodeContents(p);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    const result = globalThis[EXTRACTOR_GLOBAL]('here');
    expect(result.ok).toBe(true);
    expect(result.anchor.startsWith('The applicant proposes')).toBe(true);
  });
});
