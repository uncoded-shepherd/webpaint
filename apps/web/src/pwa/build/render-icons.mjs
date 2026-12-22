// Draws the icons of the browser tab and of the installed app from the SVG files next to
// them. Run it after changing one of those, in the browser tests' image, and commit what
// it writes:
//
//   node apps/web/src/pwa/build/render-icons.mjs
//
// The page is larger in the tab's icon, where there is little room. icon-full.svg has no
// round corners, for systems that cut their own. icon-maskable.svg keeps to the middle
// that every phone shows, and icon-mono.svg is the shape Android tints.
import { Buffer } from 'node:buffer';
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const PICTURES = [
  ['favicon.svg', 'favicon-16.png', 16],
  ['favicon.svg', 'favicon-32.png', 32],
  ['favicon.svg', 'favicon-48.png', 48],
  ['favicon.svg', 'favicon-96.png', 96],
  ['icon.svg', 'icon-192.png', 192],
  ['icon.svg', 'icon-512.png', 512],
  ['icon-full.svg', 'icon-apple-180.png', 180],
  ['icon-maskable.svg', 'icon-maskable-512.png', 512],
  ['icon-mono.svg', 'icon-mono-512.png', 512],
];
const icons = new URL('../icons/', import.meta.url);
const browser = await chromium.launch();
const page = await browser.newPage();
for (const [from, to, size] of PICTURES) {
  const svg = readFileSync(new URL(from, icons), 'utf8');
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>body{margin:0}svg{display:block}</style>${svg}`);
  writeFileSync(new URL(to, icons), await page.screenshot({ omitBackground: true }));
}
await browser.close();

// favicon.ico: a list of the pictures, 16 bytes each, and then the pictures.
const inside = [16, 32, 48].map((size) => ({
  size,
  png: readFileSync(new URL(`favicon-${size}.png`, icons)),
}));
const list = Buffer.alloc(6 + 16 * inside.length);
list.writeUInt16LE(1, 2);
list.writeUInt16LE(inside.length, 4);
let start = list.length;
for (const [i, { size, png }] of inside.entries()) {
  const at = 6 + 16 * i;
  list.writeUInt8(size, at);
  list.writeUInt8(size, at + 1);
  list.writeUInt16LE(1, at + 4);
  list.writeUInt16LE(32, at + 6);
  list.writeUInt32LE(png.length, at + 8);
  list.writeUInt32LE(start, at + 12);
  start += png.length;
}
writeFileSync(new URL('favicon.ico', icons), Buffer.concat([list, ...inside.map((i) => i.png)]));
