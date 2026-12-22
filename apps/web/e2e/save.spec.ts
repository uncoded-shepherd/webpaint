import type { AppPage } from './app.ts';
import { KINDS, pickKind } from './app.ts';
import { expect, test } from './fixtures.ts';
import { pdfOfThree, picture } from './pictures.ts';

const dialogOf = (app: AppPage) => app.page.getByRole('dialog', { name: 'Save' });
const field = (app: AppPage) => dialogOf(app).getByRole('textbox', { name: 'File name' });
const chosen = (app: AppPage) => dialogOf(app).getByRole('group', { name: 'Kind' });
const message = (app: AppPage) => app.page.getByRole('alert');
const mark = (app: AppPage) => app.page.locator('.unsaved');
/** The whole name, as it stands in the dialog. */
const shownName = async (app: AppPage) =>
  (await field(app).inputValue()) + (await dialogOf(app).locator('.file-ending').innerText());

async function expectKind(app: AppPage, kind: keyof typeof KINDS): Promise<void> {
  await app.press('ControlOrMeta+s');
  await expect(chosen(app).getByRole('radio', { name: KINDS[kind], exact: true })).toBeChecked();
  await app.press('Escape');
  await expect(dialogOf(app)).toHaveCount(0);
}
async function openHouse(app: AppPage, answer?: string): Promise<void> {
  const buffer = await picture(app.page, { width: 200, height: 120, blocks: [] });
  await app.openFile({ name: 'house.png', mimeType: 'image/png', buffer }, answer);
  await expect(app.page.locator('.document-title')).toHaveText('house');
}
async function write(app: AppPage, words: string): Promise<void> {
  await app.press('ControlOrMeta+0');
  await app.press('t');
  await app.click({ x: 20, y: 40 });
  await app.page.keyboard.type(words);
  await app.press('ControlOrMeta+Enter');
}

test('Save asks for a name and a kind, and Enter saves', async ({ app }) => {
  await openHouse(app);
  await app.press('ControlOrMeta+s');
  await expect(field(app), 'the name is ready to be typed over').toBeFocused();
  expect(await shownName(app)).toBe('house.png');
  for (const [name, line] of [
    ['Picture (PNG)', 'Opens anywhere'],
    ['Photo (JPEG)', 'Smaller, no transparency'],
    ['webpaint project', 'Keeps text editable, opens only here'],
  ] as const) {
    await expect(chosen(app).getByRole('radio', { name, exact: true })).toHaveAccessibleDescription(
      line,
    );
  }
  await app.page.keyboard.type('Our garden');
  expect(await shownName(app)).toBe('Our garden.png');
  await pickKind(dialogOf(app), 'JPEG');
  expect(await shownName(app), 'the ending goes with the kind').toBe('Our garden.jpg');
  await expect(field(app)).toHaveAccessibleDescription('.jpg');
  const { name } = await app.download(() => app.press('Enter'));
  expect(name).toBe('Our garden.jpg');
  await expect(dialogOf(app)).toHaveCount(0);
  await expect(message(app)).toHaveText(/^Saved Our garden\.jpg\s*Photo \(JPEG\)\.$/);
  await expect(app.page.locator('.document-title')).toHaveText('Our garden');
});

test('Escape closes it and nothing is saved', async ({ app }) => {
  let downloads = 0;
  app.page.on('download', () => (downloads += 1));
  await openHouse(app);
  await app.press('ControlOrMeta+s');
  await app.page.keyboard.type('other');
  // Pressed once more, it must not reach the browser, which would save the page.
  await app.page.evaluate(() => {
    window.addEventListener('keydown', (event) => {
      document.body.dataset['taken'] = String(event.defaultPrevented);
    });
  });
  await app.press('ControlOrMeta+s');
  await expect(app.page.locator('body')).toHaveAttribute('data-taken', 'true');
  await app.press('Escape');
  await expect(dialogOf(app)).toHaveCount(0);
  await app.page.waitForTimeout(300);
  expect(downloads).toBe(0);
  await expect(app.page.locator('.document-title')).toHaveText('house');
});

test('The kind used last for this picture is chosen, and each new one starts anew', async ({
  app,
}) => {
  await expectKind(app, 'PNG');
  await openHouse(app);
  await expectKind(app, 'PNG');
  await app.save('BMP');
  await expectKind(app, 'BMP');
  const project = await app.save('project');
  await openHouse(app);
  await expectKind(app, 'PNG');
  await app.openFile({ name: project.name, mimeType: '', buffer: project.bytes });
  await expect(app.page.locator('.document-title')).toHaveText('house');
  await expectKind(app, 'project');
  await app.openFile({ name: 'contract.pdf', mimeType: '', buffer: pdfOfThree().bytes });
  await expect(app.page.locator('.document-title')).toHaveText('contract');
  await expectKind(app, 'PDF');
  await app.menu('File', 'New');
  await expectKind(app, 'PNG');
});

test('An ending that is typed picks its kind, and is not written twice', async ({ app }) => {
  await openHouse(app);
  await app.press('ControlOrMeta+s');
  await app.page.keyboard.type('roof.gif');
  await expect(chosen(app).getByRole('radio', { name: 'GIF', exact: true })).toBeChecked();
  expect(await shownName(app)).toBe('roof.gif');
  await pickKind(dialogOf(app), 'PNG');
  expect(await shownName(app)).toBe('roof.png');
  await field(app).fill('roof.png');
  expect((await app.download(() => app.press('Enter'))).name).toBe('roof.png');
});

test('Options are folded, but for the shortcut that asks for them', async ({ app }) => {
  await openHouse(app);
  const dialog = dialogOf(app);
  const fold = dialog.getByRole('button', { name: 'Options' });
  const scale = dialog.getByRole('group', { name: 'Scale' });
  await app.press('ControlOrMeta+s');
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(scale).toHaveCount(0);
  await fold.click();
  await expect(scale).toBeVisible();
  await app.press('Escape');

  await app.press('ControlOrMeta+Shift+e');
  await expect(scale).toBeVisible();
  await expect(dialog.getByRole('slider', { name: 'Quality' })).toHaveCount(0);
  await scale.getByRole('radio', { name: '200%' }).click();
  await expect(dialog.getByText('400 × 240 px')).toBeVisible();
  await pickKind(dialog, 'JPEG');
  await expect(dialog.getByRole('slider', { name: 'Quality' })).toBeVisible();
  await pickKind(dialog, 'project');
  await expect(fold, 'a project is always whole').toHaveCount(0);
  await expect(dialog.getByText('200 × 120 px')).toBeVisible();
  const { bytes } = await app.download(() => app.press('Enter'));
  await openHouse(app);
  await app.openFile({ name: 'whole.webpaint', mimeType: '', buffer: bytes });
  await expect(app.page.locator('.document-title')).toHaveText('whole');
  expect(await app.size()).toEqual({ width: 200, height: 120 });
});

test('What a flat copy does to text is said once for each picture', async ({ app }) => {
  const only = 'Only the project (.webpaint) keeps the text editable.';
  await openHouse(app);
  await write(app, 'Hi');
  await app.save('project');
  await expect(message(app)).toHaveText(/^Saved house\.webpaint\s*webpaint project\.$/);
  await expect(mark(app)).toHaveCount(0);
  await write(app, 'Ho');
  await app.save('JPEG');
  await expect(message(app)).toContainText(`Photo (JPEG). ${only}`);
  await app.save('PNG');
  await expect(message(app)).toContainText('Picture (PNG).');
  await expect(message(app)).not.toContainText('Only');
  await expect(mark(app)).toHaveAttribute('title', only);
  await openHouse(app, 'Discard');
  await expect(message(app), 'that was about the other picture').toBeEmpty();
  await write(app, 'He');
  await app.save('PNG');
  await expect(message(app)).toContainText(only);
});

test('With a PDF open, only its own page put back at full size counts as saved', async ({
  app,
}) => {
  await app.openFile({ name: 'contract.pdf', mimeType: '', buffer: pdfOfThree().bytes });
  await expect(app.page.locator('.document-title')).toHaveText('contract');
  await app.press('p');
  await app.drag([
    { x: 200, y: 150 },
    { x: 300, y: 150 },
  ]);
  await app.press('ControlOrMeta+s');
  await expect(
    chosen(app).getByRole('radio', { name: 'PDF', exact: true }),
  ).toHaveAccessibleDescription('Puts this page back, and keeps the others as they were');
  await app.press('Escape');
  for (const [kind, scale] of [['PNG'], ['project'], ['PDF', '50%']] as const) {
    await app.save(kind, scale);
    await expect(mark(app), kind).toHaveText('Copy saved');
  }
  await expect(mark(app)).toHaveAttribute('title', 'Only saving as PDF puts the page back.');
  await app.save('PDF');
  await expect(mark(app)).toHaveCount(0);
});

test.describe('On a phone', () => {
  test.use({ viewport: { width: 390, height: 700 }, hasTouch: true });

  test('It fits, with every row large enough for a finger', async ({ app, browserName }) => {
    const { page } = app;
    await page.getByRole('button', { name: 'Save', exact: true }).tap();
    const dialog = dialogOf(app);
    const inside = () =>
      dialog.evaluate((box) => {
        const { left, right, top, bottom } = box.getBoundingClientRect();
        const isWhole = left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight;
        return isWhole && box.scrollWidth <= box.clientWidth;
      });
    expect(await inside()).toBe(true);
    expect(
      await dialog.evaluate((box) => box.scrollHeight <= box.clientHeight),
      'nothing to scroll before more is asked for',
    ).toBe(true);
    const rows = await dialog
      .locator('.kind')
      .evaluateAll((all) => all.map((row) => row.getBoundingClientRect().height));
    expect(rows).toHaveLength(4);
    expect(Math.min(...rows)).toBeGreaterThanOrEqual(44);
    await dialog.getByRole('button', { name: 'More kinds' }).tap();
    await dialog.getByRole('button', { name: 'Options' }).tap();
    expect(await inside(), 'open, it scrolls down and not to the side').toBe(true);
    if (browserName === 'chromium') return;
    await app.press('Escape');
    await expect(dialog).toHaveCount(0);
  });

  test('A long name does not push its ending away', async ({ app }) => {
    await app.press('ControlOrMeta+s');
    await field(app).fill('A very long name for a very small picture of the garden in autumn');
    const box = (await dialogOf(app).locator('.file-name').boundingBox())!;
    const ending = (await dialogOf(app).locator('.file-ending').boundingBox())!;
    expect(ending.width).toBeGreaterThan(10);
    expect(ending.x + ending.width).toBeLessThanOrEqual(box.x + box.width);
  });
});
