import type { PageOf } from '../../../packages/codecs/e2e/pdfPages.ts';
import { pdfOf } from '../../../packages/codecs/e2e/pdfPages.ts';
import type { AppPage } from './app.ts';
import { expect, test } from './fixtures.ts';

const THREE: readonly PageOf[] = [
  { width: 200, height: 100, rgb: [1, 0, 0] },
  { width: 300, height: 150, rgb: [0, 1, 0] },
  { width: 100, height: 200, rgb: [0, 0, 1] },
];

const status = (app: AppPage) => app.page.getByRole('group', { name: 'Pages' });
const edge = (app: AppPage, name: 'Previous page' | 'Next page' | 'New page') =>
  app.page.locator('.page-edges').getByRole('button', { name, exact: true });
const indicator = (app: AppPage) => status(app).getByRole('button', { name: /^Page \d+ of \d+$/ });
const pages = (app: AppPage) => app.page.evaluate(() => window.__webpaintTest!.pages());

async function openThree(app: AppPage): Promise<void> {
  await app.openFile({
    name: 'contract.pdf',
    mimeType: 'application/pdf',
    buffer: (await pdfOf(THREE)).bytes,
  });
  await expect(status(app)).toContainText('Page 1 of 3');
}

/** The middle of an element, in the window. */
async function middle(app: AppPage, selector: string): Promise<{ x: number; y: number }> {
  const box = (await app.page.locator(selector).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test('One page: there are no page buttons at all', async ({ app }) => {
  await expect(app.page.locator('.page-edge:visible')).toHaveCount(0);
  await expect(status(app)).toHaveCount(0);
  await app.press('PageDown');
  await expect(app.page.locator('.page-edge:visible')).toHaveCount(0);
});

test('The buttons at the sides turn the page; on the last one Next becomes New page', async ({
  app,
}) => {
  await openThree(app);
  await expect(edge(app, 'Previous page'), 'nowhere to go back to').toBeHidden();
  await expect(edge(app, 'Next page')).toBeVisible();
  const box = (await edge(app, 'Next page').boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(120);
  await expect(edge(app, 'Next page'), 'beside the page, not on it').not.toHaveAttribute(
    'data-over-page',
  );

  await edge(app, 'Next page').click();
  await expect(status(app)).toContainText('Page 2 of 3');
  await expect(edge(app, 'Previous page')).toBeVisible();
  await edge(app, 'Next page').click();
  await expect(status(app)).toContainText('Page 3 of 3');
  await expect(edge(app, 'Next page')).toHaveCount(0);
  await expect(edge(app, 'New page')).toBeVisible();
  await edge(app, 'Previous page').click();
  await expect(status(app)).toContainText('Page 2 of 3');
  await edge(app, 'Next page').click();
  await edge(app, 'New page').click();
  await expect(status(app)).toContainText('Page 4 of 4');
  expect((await pages(app)).count).toBe(4);
  await app.press('ControlOrMeta+z');
  await expect(status(app), 'one step of the history').toContainText('Page 3 of 3');
});

test('A drag that starts on a side button is a stroke, and the page stays', async ({ app }) => {
  await openThree(app);
  await app.press('p');
  // Beside the page: the line starts off the picture and comes onto it.
  const from = await middle(app, '.page-edge[data-page-edge="next"]');
  const to = await app.where({ x: 200, y: 100 });
  await app.page.mouse.move(from.x, from.y);
  await app.page.mouse.down();
  await app.page.mouse.move((from.x + to.x) / 2, from.y, { steps: 6 });
  await app.page.mouse.move(to.x, to.y, { steps: 6 });
  await app.page.mouse.up();
  await expect(status(app)).toContainText('Page 1 of 3');
  expect(await app.undoDepth(), 'a stroke').toBe(1);

  // Over the page, when it fills the view: a slim strip, still a tap or a stroke.
  for (let i = 0; i < 4; i++) await app.press('ControlOrMeta+=');
  const strip = app.page.locator('.page-edge[data-page-edge="next"]');
  await expect(strip).toHaveAttribute('data-over-page');
  const on = await middle(app, '.page-edge[data-page-edge="next"]');
  await app.page.mouse.move(on.x, on.y);
  await app.page.mouse.down();
  await app.page.mouse.move(on.x - 40, on.y + 10, { steps: 8 });
  await app.page.mouse.up();
  await expect(status(app)).toContainText('Page 1 of 3');
  expect(await app.undoDepth(), 'the stroke on the strip was drawn').toBe(2);
  await strip.click();
  await expect(status(app), 'a tap on the strip turns the page').toContainText('Page 2 of 3');
});

test('While a stroke goes on the side buttons are out of sight', async ({ app }) => {
  await openThree(app);
  await app.press('p');
  const next = edge(app, 'Next page');
  await expect(next).toHaveCSS('opacity', '1');
  await app.move({ x: 100, y: 100 });
  await app.page.mouse.down();
  await app.move({ x: 150, y: 110 });
  await expect(app.page.locator('.page-edges')).toHaveAttribute('data-at-work');
  await expect(next).toHaveCSS('opacity', '0');
  await expect(next).toHaveCSS('pointer-events', 'none');
  await app.page.mouse.up();
  await expect(next).toHaveCSS('opacity', '1');
});

test('Keyboard: the side buttons, Alt and the arrows, Page Up and Page Down', async ({
  app,
  browserName,
}) => {
  // WebKit, as Safari, tabs only through fields unless Alt is held.
  const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
  await openThree(app);
  await app.press('Alt+ArrowRight');
  await expect(status(app)).toContainText('Page 2 of 3');
  await app.press('Alt+ArrowLeft');
  await expect(status(app)).toContainText('Page 1 of 3');
  await app.press('PageDown');
  await expect(status(app)).toContainText('Page 2 of 3');
  await app.press('PageUp');
  await expect(status(app)).toContainText('Page 1 of 3');
  expect(new URL(app.page.url()).pathname, 'Alt and Left is not Back').toBe('/');

  // Tab from the canvas reaches the buttons; Enter turns the page.
  await app.canvas.focus();
  const name = () =>
    app.page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
  const where = () =>
    app.page.evaluate(() => {
      const at = document.activeElement;
      return at ? `${at.tagName}.${at.className}:${at.getAttribute('aria-label') ?? ''}` : '';
    });
  await expect(edge(app, 'Next page')).toBeVisible();
  const seen: string[] = [];
  for (let i = 0; i < 16 && (await name()) !== 'Next page'; i++) {
    await app.press(tab);
    seen.push(await where());
  }
  expect(await name(), seen.join(' > ')).toBe('Next page');
  expect(
    await app.page.evaluate(() => document.activeElement!.matches(':focus-visible')),
    'the ring is seen',
  ).toBe(true);
  await app.press('Enter');
  await expect(status(app)).toContainText('Page 2 of 3');
  // It is put back with the next frame.
  await expect(edge(app, 'Previous page')).toBeVisible();
  await app.press(`Shift+${tab}`);
  expect(await name()).toBe('Previous page');
  await app.press('Enter');
  await expect(status(app)).toContainText('Page 1 of 3');
  await expect.poll(name, 'Previous is gone: the keyboard goes on to Next').toBe('Next page');

  await app.menu('Help', 'Keyboard shortcuts');
  const help = app.page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(help).toContainText(/Next page\s*Page Down or Alt\+Right/);
  await expect(help).toContainText(/Previous page\s*Page Up or Alt\+Left/);
});

test('"Page 1 of 3" opens a list of the pages to go to one', async ({ app }) => {
  await openThree(app);
  await expect(indicator(app)).toHaveAccessibleName('Page 1 of 3');
  await expect(indicator(app)).toHaveAttribute('aria-haspopup', 'dialog');
  await indicator(app).click();
  const list = app.page.getByRole('dialog', { name: 'Go to page' });
  await expect(list.getByRole('button')).toHaveCount(3);
  await expect(list.getByRole('button', { name: 'Page 1' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(list.getByRole('button', { name: 'Page 1' })).toBeFocused();
  await list.getByRole('button', { name: 'Page 3' }).click();
  await expect(status(app)).toContainText('Page 3 of 3');
  await expect(list).toHaveCount(0);
  await expect(status(app).getByRole('status'), 'said to a screen reader').toHaveText(
    'Page 3 of 3',
  );

  await indicator(app).focus();
  await app.press('Enter');
  await expect(list.getByRole('button', { name: 'Page 3' })).toBeFocused();
  await app.press('ArrowUp');
  await expect(list.getByRole('button', { name: 'Page 2' })).toBeFocused();
  await app.press('Enter');
  await expect(status(app)).toContainText('Page 2 of 3');
  await expect(list).toHaveCount(0);
  await expect(indicator(app), 'the keyboard comes back').toBeFocused();

  await app.press('Enter');
  await expect(list).toBeVisible();
  await app.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(indicator(app)).toBeFocused();
  await expect(status(app)).toContainText('Page 2 of 3');

  await indicator(app).click();
  await app.page.mouse.click(5, 5);
  await expect(list, 'a click elsewhere closes it').toHaveCount(0);
});

test('On a phone the side buttons stay above the tools and are big enough', async ({ app }) => {
  await app.page.setViewportSize({ width: 390, height: 844 });
  await openThree(app);
  await edge(app, 'Next page').click();
  await expect(status(app)).toContainText('Page 2 of 3');
  const stage = (await app.page.locator('.stage').boundingBox())!;
  const rail = (await app.page.locator('.rail').boundingBox())!;
  for (const name of ['Previous page', 'Next page'] as const) {
    const box = (await edge(app, name).boundingBox())!;
    expect(box.width, name).toBeGreaterThanOrEqual(44);
    expect(box.height, name).toBeGreaterThanOrEqual(120);
    expect(box.x, name).toBeGreaterThanOrEqual(stage.x - 0.5);
    expect(box.x + box.width, name).toBeLessThanOrEqual(stage.x + stage.width + 0.5);
    expect(box.y, name).toBeGreaterThanOrEqual(stage.y - 0.5);
    expect(box.y + box.height, `${name} above the tools`).toBeLessThanOrEqual(rail.y + 0.5);
  }
  const bar = (await app.page.locator('.status-bar').boundingBox())!;
  const jump = (await indicator(app).boundingBox())!;
  expect(jump.y + jump.height).toBeLessThanOrEqual(bar.y + bar.height + 0.5);
  await indicator(app).click();
  const list = (await app.page.getByRole('dialog', { name: 'Go to page' }).boundingBox())!;
  expect(list.x + list.width).toBeLessThanOrEqual(390);
  expect(list.y).toBeGreaterThanOrEqual(0);
  expect(list.y + list.height, 'above its button').toBeLessThanOrEqual(jump.y + 0.5);
  const whole = (await app.page.locator('.app').boundingBox())!;
  expect(whole.y, 'nothing scrolled to show it').toBe(0);
});

test('Less motion: the buttons appear and go at once', async ({ app }) => {
  await openThree(app);
  await expect(edge(app, 'Next page')).toHaveCSS('transition-duration', '0.12s');
  await app.page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(edge(app, 'Next page')).toHaveCSS('transition-duration', '0s');
});

test('Twenty pages: a page that was seen comes back at once', async ({ app }) => {
  test.setTimeout(120_000);
  const twenty = Array.from({ length: 20 }, (_, index): PageOf => ({
    width: 612,
    height: 792,
    rgb: [index / 20, 0.5, 1 - index / 20],
  }));
  await app.openFile({
    name: 'twenty.pdf',
    mimeType: 'application/pdf',
    buffer: (await pdfOf(twenty)).bytes,
  });
  await expect(status(app)).toContainText('Page 1 of 20');
  const turn = async (key: string, to: number): Promise<number> => {
    const start = Date.now();
    await app.press(key);
    await expect(status(app)).toContainText(`Page ${to} of 20`);
    await app.frame();
    return Date.now() - start;
  };
  const first: number[] = [];
  for (let at = 2; at <= 20; at++) first.push(await turn('PageDown', at));
  // The last few are still held, the others are drawn again from the PDF.
  const back: number[] = [];
  for (let at = 19; at >= 15; at--) back.push(await turn('PageUp', at));
  const median = (list: readonly number[]) => [...list].sort((a, b) => a - b)[list.length >> 1]!;
  test.info().annotations.push({
    type: 'turns in ms',
    description: `first ${first.join(' ')}; back ${back.join(' ')}`,
  });
  expect(median(back), 'a held page').toBeLessThan(400);
  // Drawn again from the PDF: slower, and at the mercy of a busy machine; the middle one counts.
  expect(median(first), 'a page drawn the first time').toBeLessThan(1500);
});
