// SPDX-License-Identifier: GPL-3.0-or-later
// DEV ONLY (never shipped): serves dist/ over http://localhost so the built pages can be viewed
// and exercised in an ordinary browser tab. Every HTML page gets /harness/chrome-stub.js injected
// first, which fakes the few chrome.* APIs the pages use, plus an optional fake voice.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, '..', '..', 'dist');
const port = Number(process.argv[2] || process.env.PORT || 4173);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let path = decodeURIComponent(url.pathname);
    if (path === '/') path = '/sidepanel/sidepanel.html';
    const file = path.startsWith('/harness/') ? join(here, path.slice('/harness/'.length)) : join(dist, normalize(path));
    if (!file.startsWith(path.startsWith('/harness/') ? here : dist)) { res.writeHead(403).end(); return; }
    let body = await readFile(file);
    const type = TYPES[extname(file)] ?? 'application/octet-stream';
    if (type.startsWith('text/html')) body = Buffer.from(body.toString('utf8').replace('<head>', '<head>\n<script src="/harness/chrome-stub.js"></script>'));
    const headers = { 'content-type': type, 'cache-control': 'no-store' };
    if (process.env.ISOLATED === '1' || process.argv[3] === 'isolated') {
      headers['cross-origin-opener-policy'] = 'same-origin';
      headers['cross-origin-embedder-policy'] = 'require-corp';
      headers['cross-origin-resource-policy'] = 'same-origin';
    }
    res.writeHead(200, headers).end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
}).listen(port, () => console.log(`harness on http://localhost:${port}/`));
