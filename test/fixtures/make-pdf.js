// SPDX-License-Identifier: GPL-3.0-or-later
// A tiny PDF writer for tests: text placed at exact positions in Helvetica. Fixtures are
// generated in code so no copyrighted file is ever committed.
// A "page" is a list of {x, y, size, bold, text}.

const esc = (s) => s.replace(/[\\()]/g, (c) => `\\${c}`);

/** @param {{x: number, y: number, size?: number, bold?: boolean, text?: string, runs?: {text: string, size?: number, rise?: number}[]}[][]} pages */
export function makePdf(pages, { W = 612, H = 792, title = '', outline = null } = {}) {
  const objs = [];
  const add = (body) => objs.push(body) && objs.length;
  const catalog = add('');
  const pagesObj = add('');
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const info = title ? add(`<< /Title (${esc(title)}) >>`) : 0;
  const kids = [];
  for (const items of pages) {
    const stream = items.map((i) => {
      if (!i.runs) return `BT /${i.bold ? 'F2' : 'F1'} ${i.size ?? 10} Tf ${i.x} ${i.y} Td (${esc(i.text)}) Tj ET`;
      // Runs with their own size and text rise: a raised, smaller run is a superscript marker.
      const parts = i.runs.map((r) => `/F1 ${r.size ?? 10} Tf ${r.rise ?? 0} Ts (${esc(r.text)}) Tj`);
      return `BT ${i.x} ${i.y} Td ${parts.join(' ')} ET`;
    }).join('\n');
    const c = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  // Bookmarks: [{title, page (1-based), children?}], any depth.
  let outlinesRef = '';
  if (outline?.length) {
    const build = (items, parent) => {
      const ids = items.map(() => add(''));
      items.forEach((it, i) => {
        const kid = it.children?.length ? build(it.children, ids[i]) : null;
        objs[ids[i] - 1] = `<< /Title (${esc(it.title)}) /Parent ${parent} 0 R${i ? ` /Prev ${ids[i - 1]} 0 R` : ''}${i < ids.length - 1 ? ` /Next ${ids[i + 1]} 0 R` : ''}${kid ? ` /First ${kid.first} 0 R /Last ${kid.last} 0 R /Count ${kid.count}` : ''} /Dest [${kids[it.page - 1]} 0 R /Fit] >>`;
      });
      return { first: ids[0], last: ids[ids.length - 1], count: items.length };
    };
    const root = add('');
    const top = build(outline, root);
    objs[root - 1] = `<< /Type /Outlines /First ${top.first} 0 R /Last ${top.last} 0 R /Count ${top.count} >>`;
    outlinesRef = ` /Outlines ${root} 0 R`;
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R${outlinesRef} >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R${info ? ` /Info ${info} 0 R` : ''} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, (c) => c.charCodeAt(0) & 0xff);
}

const WORDS = 'the council reviewed planning policy for waterfront housing transit streets parks and heritage buildings across several neighbourhoods while residents described traffic noise shade safety and rents'.split(' ');

/** A deterministic paragraph that starts with `tag` and ends with a full stop. */
export function sentence(tag, n = 40, seed = 0) {
  const words = [tag];
  for (let i = 0; i < n; i++) words.push(WORDS[(i * 7 + seed * 3 + i * i) % WORDS.length]);
  return `${words.join(' ')}.`;
}

/** Wraps text to lines of at most `max` characters. */
export function wrap(text, max = 42) {
  const lines = [];
  let line = '';
  for (const w of text.split(/\s+/)) {
    if (line && line.length + 1 + w.length > max) {
      lines.push(line);
      line = w;
    } else line = line ? `${line} ${w}` : w;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Lays out blocks ({text, heading?}) down a column; returns the items and the last y.
 * Body 10 pt on a 12 pt leading with a gap between paragraphs; headings 16 pt bold.
 */
export function column(blocks, x, yTop, { max = 42 } = {}) {
  const items = [];
  let y = yTop;
  for (const b of blocks) {
    if (b.heading) {
      y -= 8;
      items.push({ x, y, size: 16, bold: true, text: b.text });
      y -= 22;
      continue;
    }
    if (b.runs) {
      items.push({ x, y, runs: b.runs });
      y -= 22;
      continue;
    }
    for (const l of b.lines ?? wrap(b.text, b.max ?? max)) {
      items.push({ x, y, size: 10, text: l });
      y -= 12;
    }
    y -= 10;
  }
  return { items, y };
}

/** Running header and page number for page n of total. */
export function furniture(n, header = 'Journal of Waterfront Studies') {
  return [
    { x: 54, y: 760, size: 8, text: header },
    { x: 300, y: 30, size: 8, text: String(n) },
  ];
}
