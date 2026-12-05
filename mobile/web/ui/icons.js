// SPDX-License-Identifier: GPL-3.0-or-later
// Small inline icons for the phone screens (stroke icons in the Lucide style, ISC licence).
// Built with createElementNS only.
const NS = 'http://www.w3.org/2000/svg';

const PATHS = {
  back: [['path', { d: 'M19 12H5' }], ['path', { d: 'm12 19-7-7 7-7' }]],
  sliders: [
    ['line', { x1: 4, x2: 20, y1: 7, y2: 7 }], ['line', { x1: 4, x2: 20, y1: 17, y2: 17 }],
    ['circle', { cx: 9, cy: 7, r: 2.5, fill: 'currentColor' }], ['circle', { cx: 15, cy: 17, r: 2.5, fill: 'currentColor' }],
  ],
  play: [['polygon', { points: '7 4 20 12 7 20 7 4', fill: 'currentColor' }]],
  pause: [['rect', { x: 14, y: 4, width: 4, height: 16, rx: 1, fill: 'currentColor' }], ['rect', { x: 6, y: 4, width: 4, height: 16, rx: 1, fill: 'currentColor' }]],
  prev: [['polygon', { points: '19 20 9 12 19 4 19 20', fill: 'currentColor' }], ['line', { x1: 5, x2: 5, y1: 19, y2: 5 }]],
  next: [['polygon', { points: '5 4 15 12 5 20 5 4', fill: 'currentColor' }], ['line', { x1: 19, x2: 19, y1: 5, y2: 19 }]],
  replay: [['path', { d: 'M3 12a9 9 0 1 0 3-6.7L3 8' }], ['path', { d: 'M3 3v5h5' }]],
  x: [['path', { d: 'M18 6 6 18' }], ['path', { d: 'm6 6 12 12' }]],
  check: [['path', { d: 'M20 6 9 17l-5-5' }]],
  file: [['path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' }], ['path', { d: 'M14 2v6h6' }], ['path', { d: 'M8 13h8' }], ['path', { d: 'M8 17h5' }]],
  down: [['path', { d: 'M12 5v14' }], ['path', { d: 'm19 12-7 7-7-7' }]],
};

export function icon(name, size = 24) {
  const svg = document.createElementNS(NS, 'svg');
  const attrs = { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, String(v));
  for (const [tag, a] of PATHS[name] ?? []) {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(a)) node.setAttribute(k, String(v));
    svg.append(node);
  }
  return svg;
}
