import type { AppPage } from './app.ts';
import { RED, WHITE } from './app.ts';
import { expect, test } from './fixtures.ts';
import { picture } from './pictures.ts';

/** White, with a red square of 40 by 40 whose corner is at 20, 20. */
async function openSquare(app: AppPage, width: number, height: number, answer?: string) {
  const buffer = await picture(app.page, {
    width,
    height,
    blocks: [{ x: 20, y: 20, width: 40, height: 40, colour: 'rgb(255 0 0)' }],
  });
  await app.openFile({ name: 'square.png', mimeType: 'image/png', buffer }, answer);
  await expect.poll(() => app.size()).toEqual({ width, height });
}
const size = (app: AppPage) =>
  app.page.locator('.options').getByRole('slider', { name: 'Size', exact: true });
const field = (app: AppPage) => app.page.getByRole('textbox', { name: 'Text', exact: true });
const textOf = (app: AppPage): Promise<string[]> =>
  app.page.evaluate(() =>
    window.__webpaintTest!.textObjects().map(({ runs }) => runs.map(({ text }) => text).join('')),
  );
const status = (app: AppPage) => app.page.locator('.status-bar .busy');

test('Sizes suit the picture that is opened, until one is picked', async ({ app }) => {
  await app.press('b');
  await expect(size(app)).toHaveValue('2');
  await openSquare(app, 3600, 2400);
  await expect(size(app)).toHaveValue('6');
  await app.press('y');
  await expect(size(app)).toHaveValue('51');
  await app.press('p');
  await expect(size(app), 'the pencil is for single pixels').toHaveValue('1');
  await app.press('t');
  await expect(size(app)).toHaveValue('108');
  await openSquare(app, 1200, 800);
  await expect(size(app)).toHaveValue('36');
  await app.press('b');
  await expect(size(app)).toHaveValue('2');
  await app.press(']');
  const picked = await size(app).inputValue();
  expect(picked).not.toBe('2');
  await openSquare(app, 3600, 2400);
  await expect(size(app)).toHaveValue(picked);
});

test('One undo brings back the text that Escape threw away', async ({ app }) => {
  await app.press('ControlOrMeta+0');
  await app.press('t');
  await app.page.waitForFunction(() => document.fonts.size === 16);
  await app.click({ x: 400, y: 300 });
  await app.page.keyboard.type('Half a letter');
  await app.press('Escape');
  await expect(field(app)).toHaveCount(0);
  expect(await textOf(app)).toEqual([]);
  await expect(status(app)).toHaveText('Undo brings the text back.');
  await app.press('ControlOrMeta+z');
  expect(await textOf(app)).toEqual(['Half a letter']);
  await expect(status(app), 'it is back').toHaveText('');

  // The same for what was added to a box that was there.
  await app.click({ x: 405, y: 310 });
  await expect(field(app)).toBeFocused();
  await app.press('ControlOrMeta+End');
  await app.page.keyboard.type(' and more');
  await app.press('Escape');
  expect(await textOf(app)).toEqual(['Half a letter']);
  await app.press('ControlOrMeta+z');
  expect(await textOf(app)).toEqual(['Half a letter and more']);

  // Nothing typed, nothing kept.
  const steps = await app.undoDepth();
  await app.press('ControlOrMeta+Enter');
  await app.click({ x: 405, y: 310 });
  await expect(field(app)).toBeFocused();
  await app.press('Escape');
  await expect(field(app)).toHaveCount(0);
  expect(await app.undoDepth()).toBe(steps);
});

test('After a flattened copy the words say what only a project keeps', async ({ app }) => {
  const { page } = app;
  const mark = page.locator('.unsaved');
  await app.press('ControlOrMeta+0');
  await app.press('t');
  await app.click({ x: 400, y: 300 });
  await page.keyboard.type('Hello');
  await app.press('ControlOrMeta+Enter');
  await expect(mark).toHaveText('Not saved');
  await app.save('PNG');
  await expect(mark).toHaveText('Copy saved');
  await expect(page.getByRole('alert')).toContainText(
    'Only the project (.webpaint) keeps the text editable.',
  );
  await expect(page, 'still marked, as leaving still asks').toHaveTitle(/^• /);
  let asked = '';
  page.once('dialog', (dialog) => {
    asked = dialog.type();
    void dialog.dismiss();
  });
  await page.evaluate(() => {
    location.reload();
  });
  await expect.poll(() => asked).toBe('beforeunload');

  await app.newPicture();
  const question = page.getByRole('dialog');
  await expect(question).toContainText(
    'A copy of "Untitled" was saved. Only the project (.webpaint)',
  );
  await app.press('Escape');

  await app.press('b');
  await app.click({ x: 600, y: 400 });
  await expect(mark, 'a change after it is not in the file').toHaveText('Not saved');
  await app.save('project');
  await expect(mark).toHaveCount(0);
  await app.save('PNG');
  await expect(mark, 'what is saved stays saved').toHaveCount(0);
});

test('A picture saved as PDF opens again at its own size', async ({ app }) => {
  await openSquare(app, 640, 401);
  const { bytes } = await app.save('PDF');
  await app.openFile({ name: 'other.png', mimeType: 'image/png', buffer: await blank(app) });
  await expect.poll(() => app.size()).toEqual({ width: 50, height: 50 });
  await app.openFile({ name: 'square.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect.poll(() => app.size()).toEqual({ width: 640, height: 401 });
  expect(await app.pixel(40, 40)).toEqual(RED);
  expect(await app.pixel(15, 40)).toEqual(WHITE);
  expect(await app.pixel(64, 40)).toEqual(WHITE);
});
const blank = (app: AppPage) => picture(app.page, { width: 50, height: 50, blocks: [] });

test('A paste lands beside what was copied, and the next one beside that', async ({
  app,
  context,
  browserName,
}) => {
  if (browserName === 'chromium') {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  }
  await openSquare(app, 300, 200);
  await app.press('ControlOrMeta+0');
  await app.press('m');
  await app.drag([
    { x: 20, y: 20 },
    { x: 59, y: 59 },
  ]);
  await app.press('ControlOrMeta+c');
  await app.page.waitForTimeout(500);
  await app.press('ControlOrMeta+v');
  await expect.poll(() => app.shown({ x: 72, y: 72 })).toEqual(RED);
  expect(await app.shown({ x: 72, y: 24 })).toEqual(WHITE);
  await app.press('ControlOrMeta+v');
  await expect.poll(() => app.shown({ x: 88, y: 88 })).toEqual(RED);
  await app.press('Enter');
  for (const at of [24, 72, 88]) expect(await app.pixel(at, at)).toEqual(RED);
});

test('The first part that is moved says what fills its place', async ({ app }) => {
  await openSquare(app, 300, 200);
  await app.press('ControlOrMeta+0');
  await app.press('m');
  const lift = async () => {
    await app.drag([
      { x: 20, y: 20 },
      { x: 59, y: 59 },
    ]);
    await expect(status(app)).toHaveText('');
    await app.drag([
      { x: 40, y: 40 },
      { x: 140, y: 120 },
    ]);
  };
  await lift();
  await expect(status(app)).toHaveText('The gap is filled with Color 2.');
  await expect(status(app), 'for a moment').toHaveText('', { timeout: 12_000 });
  await app.press('Escape');
  await app.press('ControlOrMeta+z');
  await lift();
  await expect(app.page.getByTestId('region')).not.toBeEmpty();
  await expect(status(app), 'once').toHaveText('');
});

test('On a phone the options open folded, and leave the picture in view', async ({ app }) => {
  const { page } = app;
  await page.setViewportSize({ width: 390, height: 760 });
  await page.reload();
  await app.open();
  const options = page.locator('.options');
  const more = options.getByRole('button', { name: 'More' });
  for (const key of ['p', 'b', 'y', 'h', 'c', 'u', 't', 'n', 'k', 'm', 'r', 's']) {
    await app.press(key);
    await expect(options).toBeVisible();
    const canvas = (await app.canvas.boundingBox())!;
    const box = (await options.boundingBox())!;
    expect(box.height, `options of ${key}`).toBeLessThan(canvas.height * 0.4);
  }
  await app.press('b');
  const tip = options.getByRole('radio', { name: 'Square', exact: true });
  await expect(size(app)).toBeVisible();
  await expect(tip).toBeHidden();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.click();
  await expect(tip).toBeVisible();
  await options.getByRole('button', { name: 'Less' }).click();
  await expect(tip).toBeHidden();

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(tip, 'next to the picture there is room').toBeVisible();
  await expect(more).toBeHidden();

  await page.setViewportSize({ width: 390, height: 760 });
  // The page learns of its new width a frame later, and folds them then.
  await expect(options).toBeHidden();
  await app.press('t');
  await expect(size(app), 'the size matters before the font').toBeVisible();
  await expect(options.getByText('Font', { exact: true })).toBeHidden();
});
