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
  skipBack: [['path', { d: 'M3 12a9 9 0 1 0 3-6.7L3 8' }], ['path', { d: 'M3 3v5h5' }]],
  skipFwd: [['path', { d: 'M21 12a9 9 0 1 1-3-6.7L21 8' }], ['path', { d: 'M21 3v5h-5' }]],
  replay: [['path', { d: 'M3 12a9 9 0 1 0 3-6.7L3 8' }], ['path', { d: 'M3 3v5h5' }]],
  x: [['path', { d: 'M18 6 6 18' }], ['path', { d: 'm6 6 12 12' }]],
  check: [['path', { d: 'M20 6 9 17l-5-5' }]],
  file: [['path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' }], ['path', { d: 'M14 2v6h6' }], ['path', { d: 'M8 13h8' }], ['path', { d: 'M8 17h5' }]],
  up: [['path', { d: 'M12 19V5' }], ['path', { d: 'm5 12 7-7 7 7' }]],
  queue: [['path', { d: 'M11 12H3' }], ['path', { d: 'M16 6H3' }], ['path', { d: 'M16 18H3' }], ['path', { d: 'M18 9v6' }], ['path', { d: 'M21 12h-6' }]],
  grip: [['circle', { cx: 9, cy: 6, r: 1.5, fill: 'currentColor', stroke: 'none' }], ['circle', { cx: 15, cy: 6, r: 1.5, fill: 'currentColor', stroke: 'none' }], ['circle', { cx: 9, cy: 12, r: 1.5, fill: 'currentColor', stroke: 'none' }], ['circle', { cx: 15, cy: 12, r: 1.5, fill: 'currentColor', stroke: 'none' }], ['circle', { cx: 9, cy: 18, r: 1.5, fill: 'currentColor', stroke: 'none' }], ['circle', { cx: 15, cy: 18, r: 1.5, fill: 'currentColor', stroke: 'none' }]],
  playNext: [['polygon', { points: '4 3.5 12 8.5 4 13.5 4 3.5' }], ['path', { d: 'M16 5h5' }], ['path', { d: 'M16 12h5' }], ['path', { d: 'M3 19h18' }]],
  listEnd: [['path', { d: 'M3 6h13' }], ['path', { d: 'M3 12h9' }], ['path', { d: 'M3 18h9' }], ['path', { d: 'M18 15v6' }], ['path', { d: 'M15 18h6' }]],
  down: [['path', { d: 'M12 5v14' }], ['path', { d: 'm19 12-7 7-7-7' }]],
  search: [['circle', { cx: 11, cy: 11, r: 7 }], ['path', { d: 'm21 21-4.3-4.3' }]],
  settings: [['path', { d: 'M12 2v2' }], ['path', { d: 'M12 20v2' }], ['path', { d: 'm4.9 4.9 1.4 1.4' }], ['path', { d: 'm17.7 17.7 1.4 1.4' }], ['path', { d: 'M2 12h2' }], ['path', { d: 'M20 12h2' }], ['path', { d: 'm4.9 19.1 1.4-1.4' }], ['path', { d: 'm17.7 6.3 1.4-1.4' }], ['circle', { cx: 12, cy: 12, r: 4 }]],
  plus: [['path', { d: 'M12 5v14' }], ['path', { d: 'M5 12h14' }]],
  minus: [['path', { d: 'M5 12h14' }]],
  more: [['circle', { cx: 12, cy: 5, r: 1.6, fill: 'currentColor' }], ['circle', { cx: 12, cy: 12, r: 1.6, fill: 'currentColor' }], ['circle', { cx: 12, cy: 19, r: 1.6, fill: 'currentColor' }]],
  clipboard: [['rect', { x: 8, y: 2, width: 8, height: 4, rx: 1 }], ['path', { d: 'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2' }]],
  link: [['path', { d: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7' }], ['path', { d: 'M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7' }]],
  globe: [['circle', { cx: 12, cy: 12, r: 10 }], ['path', { d: 'M2 12h20' }], ['path', { d: 'M12 2a15 15 0 0 1 4 10 15 15 0 0 1-4 10 15 15 0 0 1-4-10 15 15 0 0 1 4-10z' }]],
  text: [['path', { d: 'M4 6h16' }], ['path', { d: 'M4 12h16' }], ['path', { d: 'M4 18h10' }]],
  book: [['path', { d: 'M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20' }]],
  lock: [['rect', { x: 4, y: 11, width: 16, height: 10, rx: 2 }], ['path', { d: 'M8 11V7a4 4 0 0 1 8 0v4' }]],
  list: [['path', { d: 'M8 6h13' }], ['path', { d: 'M8 12h13' }], ['path', { d: 'M8 18h13' }], ['path', { d: 'M3 6h.01' }], ['path', { d: 'M3 12h.01' }], ['path', { d: 'M3 18h.01' }]],
  bookmark: [['path', { d: 'm19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z' }]],
  highlight: [['path', { d: 'm9 11-6 6v3h9l3-3' }], ['path', { d: 'm22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4' }]],
  note: [['path', { d: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z' }], ['path', { d: 'M14 3v6h6' }], ['path', { d: 'M9 15h6' }]],
  copy: [['rect', { x: 9, y: 9, width: 13, height: 13, rx: 2 }], ['path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }]],
  moon: [['path', { d: 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z' }]],
  focus: [['path', { d: 'M3 7V5a2 2 0 0 1 2-2h2' }], ['path', { d: 'M17 3h2a2 2 0 0 1 2 2v2' }], ['path', { d: 'M21 17v2a2 2 0 0 1-2 2h-2' }], ['path', { d: 'M7 21H5a2 2 0 0 1-2-2v-2' }]],
  trash: [['path', { d: 'M3 6h18' }], ['path', { d: 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6' }], ['path', { d: 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2' }]],
  share: [['circle', { cx: 18, cy: 5, r: 3 }], ['circle', { cx: 6, cy: 12, r: 3 }], ['circle', { cx: 18, cy: 19, r: 3 }], ['path', { d: 'm8.6 13.5 6.8 4' }], ['path', { d: 'm15.4 6.5-6.8 4' }]],
  aside: [['circle', { cx: 12, cy: 12, r: 10 }], ['path', { d: 'M12 16v-4' }], ['path', { d: 'M12 8h.01' }]],
  graduation: [['path', { d: 'M22 10 12 5 2 10l10 5z' }], ['path', { d: 'M6 12v5c3 2 9 2 12 0v-5' }]],
  chevron: [['path', { d: 'm9 18 6-6-6-6' }]],
  chevronUp: [['path', { d: 'm18 15-6-6-6 6' }]],
  sort: [['path', { d: 'm3 8 4-4 4 4' }], ['path', { d: 'M7 4v16' }], ['path', { d: 'm21 16-4 4-4-4' }], ['path', { d: 'M17 20V4' }]],
  upload: [['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }], ['path', { d: 'm17 8-5-5-5 5' }], ['path', { d: 'M12 3v12' }]],
  external: [['path', { d: 'M15 3h6v6' }], ['path', { d: 'M10 14 21 3' }], ['path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }]],
  speaker: [['polygon', { points: '11 5 6 9 2 9 2 15 6 15 11 19 11 5' }], ['path', { d: 'M15.5 8.5a5 5 0 0 1 0 7' }]],
  library: [['path', { d: 'm16 6 4 14' }], ['path', { d: 'M12 6v14' }], ['path', { d: 'M8 8v12' }], ['path', { d: 'M4 4v16' }]],
  timer: [['circle', { cx: 12, cy: 13, r: 8 }], ['path', { d: 'M12 9v4l2 2' }], ['path', { d: 'M9 2h6' }]],
  grid: [['rect', { x: 3, y: 3, width: 7, height: 7, rx: 1 }], ['rect', { x: 14, y: 3, width: 7, height: 7, rx: 1 }], ['rect', { x: 3, y: 14, width: 7, height: 7, rx: 1 }], ['rect', { x: 14, y: 14, width: 7, height: 7, rx: 1 }]],
  camera: [['path', { d: 'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z' }], ['circle', { cx: 12, cy: 13, r: 3.5 }]],
  shelf: [['path', { d: 'M3 21h18' }], ['path', { d: 'M5 21V8l7-4 7 4v13' }], ['path', { d: 'M9 21v-6h6v6' }]],
  tag: [['path', { d: 'M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z' }], ['circle', { cx: 7.5, cy: 7.5, r: 1, fill: 'currentColor' }]],
  filter: [['path', { d: 'M3 5h18l-7 8.5V20l-4-2v-4.5z' }]],
  pencil: [['path', { d: 'M17 3a2.8 2.8 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5z' }], ['path', { d: 'm15 5 4 4' }]],
  download: [['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }], ['path', { d: 'm7 10 5 5 5-5' }], ['path', { d: 'M12 15V3' }]],
  bookmarkPlus: [['path', { d: 'm19 21-7-4-7 4V5a2 2 0 0 1 2-2h5' }], ['path', { d: 'M18 3v6' }], ['path', { d: 'M15 6h6' }]],
  headphones: [['path', { d: 'M3 14v-2a9 9 0 0 1 18 0v2' }], ['path', { d: 'M21 15a2 2 0 0 1-2 2h-1v-5h1a2 2 0 0 1 2 2z' }], ['path', { d: 'M3 15a2 2 0 0 0 2 2h1v-5H5a2 2 0 0 0-2 2z' }]],
  alert: [['path', { d: 'm21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3z' }], ['path', { d: 'M12 9v4' }], ['path', { d: 'M12 17h.01' }]],
  wifiOff: [['path', { d: 'M12 20h.01' }], ['path', { d: 'M8.5 16.4a5 5 0 0 1 7 0' }], ['path', { d: 'M2 8.8a15 15 0 0 1 4.2-2.6' }], ['path', { d: 'M22 8.8a15 15 0 0 0-9.4-3.7' }], ['path', { d: 'M5 12.9a10 10 0 0 1 5.2-2.7' }], ['path', { d: 'M19 12.9a10 10 0 0 0-2-1.4' }], ['path', { d: 'm2 2 20 20' }]],
  eye: [['path', { d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z' }], ['circle', { cx: 12, cy: 12, r: 3 }]],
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
