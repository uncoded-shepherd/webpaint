// Opens a deployment in a real browser and uses it like a person would: load,
// draw a line, save. Fails on any request that is not a same-origin GET, on
// anything the security policy blocks, and if saving does not download a file.
//
//   node deploy/smoke.mjs <base-url> [chromium|firefox|webkit]
import { statSync } from 'node:fs';
import { chromium, firefox, webkit } from '@playwright/test';

const [base, name = 'chromium'] = process.argv.slice(2);
const engine = { chromium, firefox, webkit }[name];
if (!base || !engine) {
  console.error('usage: node deploy/smoke.mjs <base-url> [chromium|firefox|webkit]');
  process.exit(2);
}
const origin = new URL(base).origin;
const problems = [];

const browser = await engine.launch();
try {
  const context = await browser.newContext({ acceptDownloads: true });
  context.on('request', (request) => {
    const url = new URL(request.url());
    // blob: and data: never leave the browser.
    if (url.protocol === 'blob:' || url.protocol === 'data:') return;
    if (url.origin !== origin || request.method() !== 'GET') {
      problems.push(`request: ${request.method()} ${request.url()}`);
    }
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(`error: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text()}`);
  });
  page.on('response', (response) => {
    // Browsers ask for this one by themselves.
    if (response.status() >= 400 && !response.url().endsWith('/favicon.ico')) {
      problems.push(`status ${response.status()}: ${response.url()}`);
    }
  });

  await page.goto(base, { waitUntil: 'load' });
  // The drawing surface is the largest canvas on the page.
  const surface = await page.waitForFunction(
    () => {
      const area = (c) => c.clientWidth * c.clientHeight;
      const all = [...document.querySelectorAll('canvas')].sort((a, b) => area(b) - area(a));
      return all[0] && area(all[0]) > 10000 ? all[0] : null;
    },
    undefined,
    { timeout: 15000 },
  );
  const box = await surface.asElement().boundingBox();
  const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
  await page.mouse.move(...at(0.4, 0.4));
  await page.mouse.down();
  await page.mouse.move(...at(0.5, 0.45), { steps: 5 });
  await page.mouse.move(...at(0.6, 0.6), { steps: 5 });
  await page.mouse.up();

  await page.keyboard.press('ControlOrMeta+s');
  await page.getByRole('dialog', { name: 'Save' }).waitFor({ timeout: 15000 });
  const waiting = page.waitForEvent('download', { timeout: 15000 });
  await page.keyboard.press('Enter');
  const download = await waiting;
  const size = statSync(await download.path()).size;
  if (size < 50) problems.push(`the saved file has only ${size} bytes`);
  console.log(`${name}: saved ${download.suggestedFilename()}, ${size} bytes`);
} catch (error) {
  problems.push(error.message);
} finally {
  await browser.close();
}
for (const problem of problems) console.error(`FAIL ${problem}`);
process.exit(problems.length ? 1 : 0);
