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
const all = (app: AppPage) => app.page.getByRole('radio', { name: 'All pages' });

async function openThree(app: AppPage, isOffered: boolean): Promise<void> {
  if (isOffered) await app.page.evaluate(() => localStorage.setItem('webpaint:all-pages', 'on'));
  await app.openFile({
    name: 'contract.pdf',
    mimeType: 'application/pdf',
    buffer: (await pdfOf(THREE)).bytes,
  });
  await expect(status(app)).toContainText('Page 1 of 3');
}

async function box(app: AppPage, selector: string) {
  await app.frame();
  return (await app.page.locator(selector).boundingBox())!;
}

test('All pages is a trial: a fresh browser never shows it or its column', async ({ app }) => {
  const flag = () => app.page.evaluate(() => localStorage.getItem('webpaint:all-pages'));
  expect(await flag(), 'a fresh profile has no switch').toBeNull();
  const none = async (where: string) => {
    await expect(all(app), where).toHaveCount(0);
    await expect(app.page.getByRole('radiogroup', { name: 'Pages shown' }), where).toHaveCount(0);
    await expect(app.page.getByText('All pages', { exact: true }), where).toHaveCount(0);
    await expect(app.page.getByText('One page', { exact: true }), where).toHaveCount(0);
    await expect(app.page.locator('.page-view, .page-column, .column-page'), where).toHaveCount(0);
  };
  await none('a new picture');
  await openThree(app, false);
  await none('a PDF of three pages');

  // Every way to another page: the side buttons, the keys, the list.
  await app.page.locator('.page-edges').getByRole('button', { name: 'Next page' }).click();
  await expect(status(app)).toContainText('Page 2 of 3');
  await app.canvas.focus();
  await app.press('Alt+ArrowRight');
  await expect(status(app)).toContainText('Page 3 of 3');
  await app.press('PageUp');
  await expect(status(app)).toContainText('Page 2 of 3');
  await status(app)
    .getByRole('button', { name: /^Page \d+ of \d+$/ })
    .click();
  await app.page
    .getByRole('dialog', { name: 'Go to page' })
    .getByRole('button', { name: 'Page 1' })
    .click();
  await expect(status(app)).toContainText('Page 1 of 3');
  await none('after turning the pages');

  // Not in any menu either.
  for (const title of ['File', 'Edit', 'View', 'Image', 'Pages', 'Tools', 'Text', 'Help']) {
    await app.page.getByRole('menuitem', { name: title, exact: true }).click();
    await expect(app.page.getByRole('menu', { name: title, exact: true })).toBeVisible();
    await none(`the ${title} menu`);
    await app.press('Escape');
  }
  expect(await flag(), 'the app does not switch it on').toBeNull();
});

test('All pages: one under another, scrolled through, and drawn on in place', async ({ app }) => {
  await openThree(app, true);
  await all(app).check();
  await expect(app.page.locator('.column-page')).toHaveCount(3);
  const shown = await box(app, '.column-page[data-shown]');
  const sheet = await box(app, '.sheet');
  expect(Math.abs(shown.x - sheet.x), 'the column is round the page shown').toBeLessThan(2);
  expect(Math.abs(shown.y - sheet.y)).toBeLessThan(2);

  // The wheel goes down the column, past the end of the first page.
  const before = await box(app, '.column-page:nth-child(2)');
  const view = await box(app, '.canvas');
  await app.page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
  for (let i = 0; i < 3; i++) await app.page.mouse.wheel(0, 120);
  const second = await box(app, '.column-page:nth-child(2)');
  expect(second.y, 'the whole column moved up').toBeLessThan(before.y - 50);
  await expect(status(app)).toContainText('Page 1 of 3');

  // A press on the second page: it is the one worked on, and nothing moves.
  await app.canvas.focus();
  await app.press('p');
  await app.page.mouse.click(second.x + second.width / 2, second.y + second.height / 2);
  await expect(status(app)).toContainText('Page 2 of 3');
  await expect(app.page.locator('.column-page:nth-child(2)')).toHaveAttribute('data-shown');
  expect(await app.undoDepth(), 'the press was not a stroke').toBe(0);
  const after = await box(app, '.column-page:nth-child(2)');
  expect(Math.abs(after.y - second.y), 'the column stayed put').toBeLessThan(2);
  const now = await box(app, '.sheet');
  expect(Math.abs(now.y - after.y), 'the page is drawn where it was seen').toBeLessThan(2);

  // Drawn on in place.
  // Its middle: its top may be scrolled out of the view.
  const y = now.y + now.height / 2;
  await app.page.mouse.move(now.x + 20, y);
  await app.page.mouse.down();
  await app.page.mouse.move(now.x + 120, y + 20, { steps: 6 });
  await app.page.mouse.up();
  expect(await app.undoDepth()).toBe(1);
  await expect(status(app)).toContainText('Page 2 of 3');

  await app.page.getByRole('radio', { name: 'One page' }).check();
  await expect(app.page.locator('.column-page')).toHaveCount(0);
  await expect(status(app)).toContainText('Page 2 of 3');
});
