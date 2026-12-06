// Makes the photo for Settings > About > Why the name Lector.
// Usage: node mobile/scripts/make-about-photo.cjs <source.jpg>
// Writes mobile/web/assets/lector-1929.webp: the photo as a duotone (shadows in the app's ink #1D2433,
// highlights in paper #FBF7EC), at most 1200 px wide, WebP at about 80 percent quality.
// Needs Playwright with Chromium (no new dependencies). The build copies web/assets/ into the app.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const INK = [0x1d, 0x24, 0x33];
const PAPER = [0xfb, 0xf7, 0xec];
const MAX_WIDTH = 1200;
const QUALITY = 0.8;

(async () => {
  const src = process.argv[2];
  if (!src || !fs.existsSync(src)) {
    console.error('Usage: node mobile/scripts/make-about-photo.cjs <source.jpg>');
    process.exit(1);
  }
  const out = path.join(__dirname, '..', 'web', 'assets', 'lector-1929.webp');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const dataUrl = `data:image/jpeg;base64,${fs.readFileSync(src).toString('base64')}`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const webp = await page.evaluate(async ({ dataUrl, INK, PAPER, MAX_WIDTH, QUALITY }) => {
      const img = new Image();
      img.src = dataUrl;
      await img.decode();
      const scale = Math.min(1, MAX_WIDTH / img.naturalWidth);
      const w = Math.round(img.naturalWidth * scale);
      const h = Math.round(img.naturalHeight * scale);
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, w, h);
      const px = ctx.getImageData(0, 0, w, h);
      const d = px.data;
      for (let i = 0; i < d.length; i += 4) {
        const t = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255; // 0 shadows, 1 highlights
        for (let k = 0; k < 3; k++) d[i + k] = Math.round(INK[k] + (PAPER[k] - INK[k]) * t);
        d[i + 3] = 255;
      }
      ctx.putImageData(px, 0, 0);
      return c.toDataURL('image/webp', QUALITY);
    }, { dataUrl, INK, PAPER, MAX_WIDTH, QUALITY });
    if (!webp.startsWith('data:image/webp')) throw new Error('This browser could not encode WebP.');
    fs.writeFileSync(out, Buffer.from(webp.split(',')[1], 'base64'));
    console.log(`Wrote ${out}`);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
