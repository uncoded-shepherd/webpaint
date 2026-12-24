import type { PageOf } from '../../../packages/codecs/e2e/pdfPages.ts';
import { pagesOf, pdfOf } from '../../../packages/codecs/e2e/pdfPages.ts';
import type { AppPage } from './app.ts';
import { expect, test } from './fixtures.ts';
import { picture } from './pictures.ts';

const THREE: readonly PageOf[] = [
  { width: 200, height: 100, rgb: [1, 0, 0] },
  { width: 300, height: 150, rgb: [0, 1, 0] },
  { width: 100, height: 200, rgb: [0, 0, 1] },
];

const strip = (app: AppPage) => app.page.getByRole('listbox', { name: 'Pages' });
const option = (app: AppPage, at: number, count: number) =>
  strip(app).getByRole('option', { name: `Page ${at} of ${count}`, exact: true });
const status = (app: AppPage) => app.page.getByRole('group', { name: 'Pages' });
const pages = (app: AppPage) => app.page.evaluate(() => window.__webpaintTest!.pages());

async function openPdf(app: AppPage, bytes: Buffer, name = 'contract.pdf'): Promise<void> {
  await app.openFile({ name, mimeType: 'application/pdf', buffer: bytes });
  await expect(strip(app).getByRole('option')).not.toHaveCount(0);
}

/**
 * The darkest of the pixels at and next to one, up and down. Below 100% a line drawn
 * through a pixel may be on the one next to it.
 */
async function darkest(app: AppPage, { x, y }: { x: number; y: number }): Promise<number> {
  let least = 255;
  for (let at = y - 2; at <= y + 2; at++) least = Math.min(least, (await app.pixel(x, at))![0]);
  return least;
}

/** A line across the middle of the page shown, with the pencil. */
async function line(app: AppPage, y?: number): Promise<void> {
  const { width, height } = await app.size();
  const at = y ?? Math.round(height / 2);
  await app.press('p');
  await app.drag([
    { x: Math.round(width * 0.2), y: at },
    { x: Math.round(width * 0.8), y: at },
  ]);
}

test('Three pages: each keeps its own history, and the file comes out in its new order', async ({
  app,
}) => {
  const pdf = await pdfOf(THREE);
  await openPdf(app, pdf.bytes);
  await expect(strip(app).getByRole('option')).toHaveCount(3);
  await expect(option(app, 1, 3)).toHaveAttribute('aria-selected', 'true');
  // 200 by 100 points at 144 dpi.
  expect(await app.size()).toEqual({ width: 400, height: 200 });

  await line(app, 60);
  await line(app, 140);
  expect(await app.undoDepth()).toBe(2);
  await option(app, 3, 3).click();
  await expect(status(app)).toContainText('Page 3 of 3');
  expect(await app.size()).toEqual({ width: 200, height: 400 });
  await line(app);
  expect(await app.undoDepth()).toBe(1);

  await option(app, 1, 3).click();
  await expect(status(app)).toContainText('Page 1 of 3');
  expect(await app.undoDepth(), 'page 1 kept its history').toBe(2);
  expect((await app.pixel(200, 140))![1], 'the second line').toBeLessThan(60);
  await app.press('ControlOrMeta+z');
  expect(await app.undoDepth()).toBe(1);
  expect(await app.pixel(200, 140), 'taken back on page 1').toEqual([255, 0, 0, 255]);
  expect((await app.pixel(200, 60))![1], 'the first line stays').toBeLessThan(60);
  await app.press('PageDown');
  await expect(status(app)).toContainText('Page 2 of 3');
  await app.press('PageDown');
  await expect(status(app)).toContainText('Page 3 of 3');
  expect(await app.undoDepth(), 'page 3 as it was').toBe(1);

  // A new page after the third, then gone again; Undo brings it back.
  await app.menu('Pages', 'New page');
  await expect(strip(app).getByRole('option')).toHaveCount(4);
  await expect(status(app)).toContainText('Page 4 of 4');
  expect(await app.size(), 'the size of the page it follows').toEqual({ width: 200, height: 400 });
  await app.menu('Pages', 'Delete page');
  await expect(strip(app).getByRole('option')).toHaveCount(3);
  await app.press('ControlOrMeta+z');
  await expect(strip(app).getByRole('option')).toHaveCount(4);
  await app.menu('Pages', 'Delete page');
  await expect(strip(app).getByRole('option')).toHaveCount(3);

  // Page 2, untouched, turned and moved to the end: 1, 3, 2.
  await option(app, 2, 3).click();
  await expect(status(app)).toContainText('Page 2 of 3');
  await app.menu('Pages', 'Rotate page right');
  await expect.poll(() => app.size()).toEqual({ width: 300, height: 600 });
  await app.press('Alt+ArrowDown');
  await expect(status(app)).toContainText('Page 3 of 3');

  const saved = await app.save();
  expect(saved.name).toBe('contract.pdf');
  const read = await pagesOf(saved.bytes);
  expect(read.map(({ width, height, rotation }) => [width, height, rotation])).toEqual([
    [200, 100, 0],
    [100, 200, 0],
    [300, 150, 90],
  ]);
  expect(read[2]!.raw, 'page 2 is copied as it was').toBe(pdf.contents[1]);
  for (const [index, page] of [read[0]!, read[1]!].entries()) {
    expect(page.contents, `page ${index + 1} is its picture`).toMatch(/\bDo\b/);
    expect(page.contents).not.toContain('% page-');
  }

  await app.openFile({ name: 'again.pdf', mimeType: '', buffer: saved.bytes });
  await expect(app.page.locator('.document-title')).toHaveText('again');
  await expect(strip(app).getByRole('option')).toHaveCount(3);
  expect(await app.size()).toEqual({ width: 400, height: 200 });
  expect((await app.pixel(200, 60))![1], 'the line is in the file').toBeLessThan(60);
  expect(await app.pixel(200, 140)).toEqual([255, 0, 0, 255]);
});

test('Sixty pages: few are held at once, and the ones not drawn on are copied', async ({ app }) => {
  test.setTimeout(120_000);
  const sixty = Array.from({ length: 60 }, (_, index): PageOf => ({
    width: 612,
    height: 792,
    rgb: [index / 60, 0.5, 1 - index / 60],
  }));
  const pdf = await pdfOf(sixty);
  await openPdf(app, pdf.bytes, 'sixty.pdf');
  await expect(strip(app).getByRole('option')).toHaveCount(60);
  await line(app);
  for (let at = 2; at <= 20; at++) {
    await app.press('PageDown');
    await expect(status(app)).toContainText(`Page ${at} of 60`);
    const { drawn } = await pages(app);
    expect(drawn, `held after page ${at}`).toBeLessThanOrEqual(6);
  }
  expect(await pages(app)).toEqual({ count: 60, index: 19, drawn: 6 });
  // The last pages are drawn small when they come into view.
  await option(app, 20, 60).focus();
  await app.press('End');
  await expect(status(app)).toContainText('Page 60 of 60');
  await expect(option(app, 60, 60).locator('canvas')).toBeVisible();
  await app.press('Home');
  await expect(status(app)).toContainText('Page 1 of 60');
  expect(await app.undoDepth(), 'the page drawn on kept its history').toBe(1);

  const read = await pagesOf((await app.save()).bytes);
  expect(read).toHaveLength(60);
  expect(read[0]!.contents).toMatch(/\bDo\b/);
  for (let index = 1; index < 60; index++) {
    expect(read[index]!.raw, `page ${index + 1}`).toBe(pdf.contents[index]);
    expect([read[index]!.width, read[index]!.height]).toEqual([612, 792]);
  }
});

test('Pages are moved by dragging them in the list, and by the keyboard', async ({ app }) => {
  await openPdf(app, (await pdfOf(THREE)).bytes);
  await option(app, 1, 3).dragTo(option(app, 3, 3));
  await expect(status(app), 'the page shown went along').toContainText('Page 3 of 3');
  expect(await app.size()).toEqual({ width: 400, height: 200 });
  await option(app, 3, 3).focus();
  await app.press('Home');
  await expect(status(app)).toContainText('Page 1 of 3');
  await expect(option(app, 1, 3)).toBeFocused();
  expect(await app.size(), 'the page that was second').toEqual({ width: 600, height: 300 });
  await app.press('ArrowDown');
  await expect(status(app)).toContainText('Page 2 of 3');
  await expect(option(app, 2, 3)).toBeFocused();
  await app.press('ControlOrMeta+z');
  await expect(status(app), 'Undo puts the page back').toContainText('Page 1 of 3');
  expect(await app.size()).toEqual({ width: 400, height: 200 });

  const read = await pagesOf((await app.save()).bytes);
  expect(read.map(({ width }) => width)).toEqual([200, 300, 100]);
});

test('Pages from a second PDF and from a picture are added after the page shown', async ({
  app,
}) => {
  const first = await pdfOf(THREE);
  const second = await pdfOf([
    { width: 400, height: 400, rgb: [1, 1, 0] },
    { width: 500, height: 250, rgb: [0, 1, 1] },
  ]);
  await openPdf(app, first.bytes);
  const add = async (file: { name: string; mimeType: string; buffer: Buffer }) => {
    const chooser = app.page.waitForEvent('filechooser');
    await app.menu('Pages', 'Add pages from a file…');
    await (await chooser).setFiles(file);
  };
  await add({ name: 'more.pdf', mimeType: 'application/pdf', buffer: second.bytes });
  await expect(strip(app).getByRole('option')).toHaveCount(5);
  await expect(status(app)).toContainText('Page 2 of 5');
  const png = await picture(app.page, {
    width: 120,
    height: 80,
    blocks: [{ x: 0, y: 0, width: 60, height: 80, colour: '#f00' }],
  });
  await add({ name: 'photo.png', mimeType: 'image/png', buffer: png });
  await expect(strip(app).getByRole('option')).toHaveCount(6);
  await expect(status(app)).toContainText('Page 3 of 6');
  expect(await app.pixel(30, 40)).toEqual([255, 0, 0, 255]);

  const read = await pagesOf((await app.save()).bytes);
  expect(read).toHaveLength(6);
  expect(read[0]!.raw).toBe(first.contents[0]);
  expect(read[1]!.raw).toBe(second.contents[0]);
  expect(read[3]!.raw).toBe(second.contents[1]);
  expect(read[4]!.raw).toBe(first.contents[1]);
  expect(read[5]!.raw).toBe(first.contents[2]);
  expect(read[2]!.contents).toMatch(/\bDo\b/);
});

test('A new document of two pages is one PDF, and a picture is the page shown', async ({ app }) => {
  await app.newPicture();
  const size = await app.size();
  await app.menu('Pages', 'New page');
  await expect(status(app)).toContainText('Page 2 of 2');
  expect(await app.size()).toEqual(size);
  await line(app);
  const middle = { x: Math.round(size.width / 2), y: Math.round(size.height / 2) };
  expect(await darkest(app, middle), 'drawn on page 2').toBeLessThan(60);
  await app.press('PageUp');
  await expect(status(app)).toContainText('Page 1 of 2');
  expect(await darkest(app, middle), 'page 1 is as it was').toBe(255);
  await app.press('PageDown');
  await expect(status(app)).toContainText('Page 2 of 2');
  expect(await darkest(app, middle), 'page 2 kept it').toBeLessThan(60);
  await app.menu('Pages', 'Rotate page right');
  expect(await app.size()).toEqual({ width: size.height, height: size.width });
  const thumb = (await option(app, 2, 2).locator('.page-thumb').boundingBox())!;
  expect(thumb.height, 'the list shows it turned').toBeGreaterThan(thumb.width);
  await app.press('ControlOrMeta+z');
  expect(await app.size()).toEqual(size);

  await app.press('ControlOrMeta+s');
  const dialog = app.page.getByRole('dialog', { name: 'Save' });
  await expect(dialog).toContainText('Page 2 of 2 only');
  await dialog.getByRole('radio', { name: 'PDF', exact: true }).click();
  await expect(dialog).toContainText('Every page, one after the other');
  await app.press('Escape');
  const read = await pagesOf((await app.save('PDF')).bytes);
  expect(read).toHaveLength(2);
  expect([read[1]!.width, read[1]!.height]).toEqual([read[0]!.width, read[0]!.height]);

  const project = await app.save('project');
  await app.openFile({ name: project.name, mimeType: '', buffer: project.bytes });
  // The document before was on page 2 of 2 as well, with a step to undo.
  await expect.poll(() => app.undoDepth(), 'the project is open').toBe(0);
  await expect(status(app), 'it opens at the page it was saved on').toContainText('Page 2 of 2');
  await expect(strip(app).getByRole('option')).toHaveCount(2);
  await expect(option(app, 2, 2)).toHaveAttribute('aria-selected', 'true');
  expect(await darkest(app, middle), 'the line is in the project').toBeLessThan(60);
  await app.press('PageUp');
  await expect(status(app)).toContainText('Page 1 of 2');
  expect(await darkest(app, middle), 'page 1 is still blank').toBe(255);
});

test('A project opens again at a page that is only in its PDF', async ({ app }) => {
  await openPdf(app, (await pdfOf(THREE)).bytes);
  await option(app, 3, 3).click();
  await expect(status(app)).toContainText('Page 3 of 3');
  await app.press('ControlOrMeta+s');
  const dialog = app.page.getByRole('dialog', { name: 'Save' });
  await dialog.getByRole('radio', { name: 'PDF', exact: true }).click();
  await expect(dialog).toContainText(
    'Page and Scale apply to page 3, the one shown. The other pages keep their own size.',
  );
  await app.press('Escape');
  const project = await app.save('project');
  await app.newPicture();
  await app.openFile({ name: project.name, mimeType: '', buffer: project.bytes });
  await expect(status(app)).toContainText('Page 3 of 3');
  await expect(option(app, 3, 3)).toHaveAttribute('aria-selected', 'true');
  expect(await app.size()).toEqual({ width: 200, height: 400 });
  await option(app, 1, 3).click();
  await expect(status(app)).toContainText('Page 1 of 3');
  expect(await app.size()).toEqual({ width: 400, height: 200 });
});

test('Help says how pages are saved', async ({ app }) => {
  await app.menu('Help', 'Working with pages');
  const help = app.page.getByRole('dialog', { name: 'Working with pages' });
  await expect(help).toContainText('Save writes every page');
  await expect(help).toContainText('is the current page only');
});

test('On a phone the pages are a row under the picture', async ({ app }) => {
  await app.page.setViewportSize({ width: 390, height: 844 });
  await openPdf(app, (await pdfOf(THREE)).bytes);
  const box = (await app.page.locator('.page-strip').boundingBox())!;
  const bar = (await app.page.locator('.status-bar').boundingBox())!;
  expect(box.width).toBeGreaterThan(380);
  expect(box.height).toBeLessThan(110);
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y + 1);
  await option(app, 2, 3).click();
  await expect(status(app)).toContainText('Page 2 of 3');
});
