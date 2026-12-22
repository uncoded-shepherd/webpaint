// Draws the PNG icons from the two SVG files. Run it after changing those, in
// the browser tests' image, and commit what it writes:
//
//   node apps/web/src/pwa/build/render-icons.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const icons = new URL('../icons/', import.meta.url);
const browser = await chromium.launch();
for (const [from, to, size] of [
  ['icon.svg', 'icon-192.png', 192],
  ['icon.svg', 'icon-512.png', 512],
  // The system cuts these to its own shape, so the color runs to the edge.
  ['icon-full.svg', 'icon-maskable-512.png', 512],
  ['icon-full.svg', 'icon-apple-180.png', 180],
]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  const svg = readFileSync(new URL(from, icons), 'utf8');
  await page.setContent(`<style>body{margin:0}svg{display:block}</style>${svg}`);
  await page.screenshot({ path: fileURLToPath(new URL(to, icons)), omitBackground: true });
}
await browser.close();
