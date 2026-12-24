import type { AppPage } from './app.ts';
import { KINDS, RED, WHITE, pickKind } from './app.ts';
import { expect, test } from './fixtures.ts';
import { decoded, pageSizes, pdfOfThree, picture } from './pictures.ts';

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
/** Under another name when one is open already: the title is what says that it is in. */
async function openHouse(app: AppPage, name = 'house', answer?: string): Promise<void> {
  const buffer = await picture(app.page, { width: 200, height: 120, blocks: [] });
  await app.openFile({ name: `${name}.png`, mimeType: 'image/png', buffer }, answer);
  await expect(app.page.locator('.document-title')).toHaveText(name);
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
  const stem = (await dialogOf(app).locator('.file-stem').boundingBox())!;
  const ending = (await dialogOf(app).locator('.file-ending').boundingBox())!;
  expect(ending.x - stem.x - stem.width, 'right behind the name').toBeLessThan(2);
  expect(stem.width, 'which is as wide as its letters').toBeLessThan(110);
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
  await openHouse(app, 'shed');
  await expectKind(app, 'PNG');
  await app.openFile({ name: project.name, mimeType: '', buffer: project.bytes });
  await expect(app.page.locator('.document-title')).toHaveText('house');
  await expectKind(app, 'project');
  await app.openFile({ name: 'contract.pdf', mimeType: '', buffer: pdfOfThree().bytes });
  await expect(app.page.locator('.document-title')).toHaveText('contract');
  await expectKind(app, 'PDF');
  await app.newPicture();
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
  await openHouse(app, 'shed');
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
  await openHouse(app, 'shed', 'Discard');
  await expect(message(app), 'that was about the other picture').toBeEmpty();
  await write(app, 'He');
  await app.save('PNG');
  await expect(message(app)).toContainText(only);
});

async function draw(app: AppPage, y: number): Promise<void> {
  await app.press('p');
  await app.drag([
    { x: 20, y },
    { x: 60, y },
  ]);
  await expect(mark(app)).toHaveText('Not saved');
}

test('A picture that loses nothing in the file counts as saved', async ({ app }) => {
  const everything = 'Only a PNG at full size or the project (.webpaint) keeps everything.';
  await openHouse(app);
  let y = 10;
  for (const kind of ['PNG', 'TIFF', 'BMP'] as const) {
    await draw(app, (y += 10));
    await app.save(kind, '50%');
    await expect(mark(app), `${kind}, smaller`).toHaveText('Copy saved');
    await expect(mark(app)).toHaveAttribute('title', everything);
    await app.save(kind);
    await expect(mark(app), kind).toHaveCount(0);
  }
});

test('A picture that loses something in the file is a copy', async ({ app }) => {
  await openHouse(app);
  let y = 10;
  for (const kind of ['JPEG', 'GIF', 'AVIF', 'ICO', 'PDF'] as const) {
    await draw(app, (y += 10));
    await app.save(kind);
    await expect(mark(app), kind).toHaveText('Copy saved');
  }
});

test('After a save that lost nothing there is no question', async ({ app }) => {
  const { page } = app;
  let questions = 0;
  page.on('dialog', (question) => {
    questions += 1;
    void question.accept();
  });
  await openHouse(app);
  await draw(app, 20);
  await app.save('PNG');
  await expect(mark(app)).toHaveCount(0);
  await openHouse(app, 'shed');
  expect(await page.getByRole('dialog').count(), 'another one opens unasked').toBe(0);
  await draw(app, 20);
  await app.save('PNG');
  await expect(mark(app)).toHaveCount(0);
  await app.open();
  expect(questions, 'and so does closing').toBe(0);

  // A BMP has no clear parts.
  await app.newPicture(true);
  await app.press('p');
  await app.drag([
    { x: 20, y: 20 },
    { x: 60, y: 20 },
  ]);
  await app.save('BMP');
  await expect(mark(app)).toHaveText('Copy saved');
  await app.save('PNG');
  await expect(mark(app)).toHaveCount(0);
});

test('A new picture has the size that is typed, and is clear when asked', async ({ app }) => {
  test.slow();
  const { page } = app;
  const dialog = page.getByRole('dialog', { name: 'New picture' });
  const clear = dialog.getByRole('checkbox', { name: 'Clear background' });
  const wide = dialog.getByRole('textbox', { name: 'Width' });
  const create = dialog.getByRole('button', { name: 'Create' });
  const Color2 = page.getByRole('button', { name: /^Color 2/ });
  const before = await Color2.getAttribute('aria-label');
  await app.menu('File', 'New…');
  await expect(wide).toBeFocused();
  await expect(clear, 'off at first').not.toBeChecked();
  await expect(clear).toHaveAccessibleDescription(/shows through/);
  for (const [text, isGiven] of [
    ['', true],
    ['0', true],
    ['99999', false],
  ] as const) {
    await wide.fill(text);
    await expect(create).toBeDisabled();
    await expect(dialog.getByRole('alert')).toHaveCount(isGiven ? 0 : 1);
  }
  await wide.fill('300');
  await dialog.getByRole('textbox', { name: 'Height' }).fill('200');
  await clear.check();
  await app.press('Escape');
  await expect(dialog).toHaveCount(0);
  await app.menu('File', 'New…');
  await expect(clear, 'nothing was made').not.toBeChecked();
  await wide.fill('300');
  await dialog.getByRole('textbox', { name: 'Height' }).fill('200');
  await clear.check();
  await create.click();
  await expect.poll(() => app.size()).toEqual({ width: 300, height: 200 });
  expect(await app.pixel(10, 10)).toEqual([0, 0, 0, 0]);

  await app.press('ControlOrMeta+0');
  await app.press('p');
  await app.drag([
    { x: 20, y: 100 },
    { x: 200, y: 100 },
  ]);
  expect((await app.pixel(100, 100))![3]).toBe(255);
  await app.press('e');
  await app.drag([
    { x: 80, y: 100 },
    { x: 120, y: 100 },
  ]);
  expect(await app.pixel(100, 100), 'the eraser leaves nothing behind').toEqual([0, 0, 0, 0]);
  await app.press('ControlOrMeta+s');
  await expect(
    chosen(app).getByRole('radio', { name: 'Picture (PNG)', exact: true }),
  ).toBeChecked();
  await pickKind(dialogOf(app), 'JPEG');
  await expect(dialogOf(app)).toContainText('The clear parts will be filled with Color 2 (white).');
  await pickKind(dialogOf(app), 'PNG');
  const { bytes } = await app.download(() => app.press('Enter'));
  const points = [
    [10, 10],
    [30, 100],
  ] as const;
  const { pixels } = await decoded(page, bytes, 'image/png', points);
  expect(pixels).toEqual([
    [0, 0, 0, 0],
    [0, 0, 0, 255],
  ]);

  await app.open();
  await app.menu('File', 'New…');
  await expect(clear, 'as it was left').toBeChecked();
  await create.click();
  await expect.poll(async () => (await app.pixel(10, 10))![3]).toBe(0);
  await app.newPicture(false);
  await expect.poll(async () => (await app.pixel(10, 10))![3]).toBe(255);
  expect(await Color2.getAttribute('aria-label'), 'as it was').toBe(before);
  await app.menu('File', 'New…');
  await expect(clear).not.toBeChecked();
});

test('With a PDF open, only every page at full size, as a PDF or a project, counts as saved', async ({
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
  ).toHaveAccessibleDescription('Every page: the ones not drawn on stay as they were');
  await app.press('Escape');
  for (const [kind, scale] of [['PNG'], ['PDF', '50%']] as const) {
    await app.save(kind, scale);
    await expect(mark(app), kind).toHaveText('Copy saved');
  }
  await app.press('ControlOrMeta+s');
  await pickKind(dialogOf(app), 'PDF');
  await dialogOf(app).getByRole('combobox', { name: 'Page' }).selectOption('A5');
  await dialogOf(app).getByRole('radio', { name: 'Actual size' }).click();
  await app.download(() => app.press('Enter'));
  await expect(mark(app), 'edges may be gone').toHaveText('Copy saved');
  await expect(mark(app)).toHaveAttribute(
    'title',
    'Only saving as PDF or as the project keeps every page.',
  );
  await app.save('PDF');
  await expect(mark(app)).toHaveCount(0);
  await app.drag([
    { x: 200, y: 160 },
    { x: 300, y: 160 },
  ]);
  await app.save('project');
  await expect(mark(app), 'the project keeps every page').toHaveCount(0);
});

test('A PDF gets the page that is chosen, and the choice is kept', async ({ app }) => {
  const dialog = dialogOf(app);
  const page = dialog.getByRole('combobox', { name: 'Page' });
  const words = dialog.getByRole('status');
  const savePdf = async () => pageSizes((await app.download(() => app.press('Enter'))).bytes);
  await openHouse(app);
  await app.press('ControlOrMeta+s');
  await expect(page, 'only a PDF has a page').toHaveCount(0);
  await pickKind(dialog, 'PDF');
  await expect(page).toHaveValue('same');
  await expect(words).toHaveText('1.39 × 0.83 in (35 × 21 mm)');
  expect(await savePdf(), 'as large as the picture').toEqual([[100, 60]]);

  await app.press('ControlOrMeta+s');
  await page.selectOption('Letter');
  await expect(
    dialog.getByRole('radio', { name: 'Sideways' }),
    'the picture is wider than high',
  ).toBeChecked();
  await expect(words).toHaveText('11 × 8.5 in (279 × 216 mm)');
  const sheet = dialog.getByRole('img', { name: 'The picture on the page' });
  const { width, height } = (await sheet.boundingBox())!;
  expect(width / height).toBeCloseTo(11 / 8.5, 1);
  expect(await savePdf()).toEqual([[792, 612]]);

  await app.press('ControlOrMeta+s');
  await expect(page).toHaveValue('letter');
  await dialog.getByRole('radio', { name: 'Upright' }).click();
  await dialog.getByRole('radio', { name: 'Normal' }).click();
  expect(await savePdf()).toEqual([[612, 792]]);

  await app.press('ControlOrMeta+s');
  await page.selectOption('Custom');
  const wide = dialog.getByRole('textbox', { name: 'Page width' });
  await wide.fill('0');
  await expect(dialog.getByRole('alert')).toContainText('1 to 200 inches');
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await wide.fill('1');
  await dialog.getByRole('textbox', { name: 'Page height' }).fill('5');
  await dialog.getByRole('radio', { name: 'Actual size' }).click();
  await expect(words).toContainText('Its edges are cut off.');
  await wide.fill('4');
  await expect(words).toHaveText('4 × 5 in (102 × 127 mm)');
  expect(await savePdf()).toEqual([[288, 360]]);

  await app.page.reload();
  await expect(app.canvas).toBeVisible();
  await app.press('ControlOrMeta+s');
  await pickKind(dialog, 'PDF');
  await expect(page, 'on this computer').toHaveValue('custom');
  await expect(words).toContainText('4 × 5 in');
});

test('A page that came out of a PDF keeps its size, unless it is told otherwise', async ({
  app,
}) => {
  const file = { name: 'contract.pdf', mimeType: '', buffer: pdfOfThree().bytes };
  await app.page.evaluate(() => {
    localStorage.setItem('webpaint:page', '{"size":"a4"}');
  });
  await app.openFile(file);
  await expect(app.page.locator('.document-title')).toHaveText('contract');
  const [same, page] = [[200, 100], dialogOf(app).getByRole('combobox', { name: 'Page' })];
  await app.press('ControlOrMeta+s');
  await expect(page.getByRole('option', { selected: true })).toHaveText('As it was in the PDF');
  const as = await app.download(() => app.press('Enter'));
  expect(pageSizes(as.bytes)).toEqual([same, same, same]);
  await app.press('ControlOrMeta+s');
  await page.selectOption('Letter');
  const other = await app.download(() => app.press('Enter'));
  expect(pageSizes(other.bytes).sort()).toEqual([same, same, [792, 612]]);
  for (const stream of pdfOfThree().streams.slice(1)) {
    expect(other.bytes.includes(stream), 'the other pages').toBe(true);
  }
});

test('A picture can be saved at a width or a height that is typed', async ({ app }) => {
  await openHouse(app);
  const dialog = dialogOf(app);
  await app.press('ControlOrMeta+Shift+e');
  const wide = dialog.getByRole('textbox', { name: 'Width in pixels' });
  const high = dialog.getByRole('textbox', { name: 'Height in pixels' });
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await expect(wide).toHaveValue('200');
  await wide.fill('99999');
  await expect(dialog.getByRole('alert')).toContainText('Too large.');
  await expect(save).toBeDisabled();
  await wide.fill('');
  await expect(save).toBeDisabled();
  await wide.fill('150');
  await expect(high, 'the proportions are kept').toHaveValue('90');
  await high.fill('30');
  await expect(wide).toHaveValue('50');
  const { bytes } = await app.download(() => app.press('Enter'));
  expect(await decoded(app.page, bytes, 'image/png', [])).toMatchObject({ width: 50, height: 30 });
  await app.press('ControlOrMeta+Shift+e');
  await wide.fill('150');
  await dialog.getByRole('radio', { name: '200%' }).click();
  await expect(wide, 'a scale takes over again').toHaveValue('400');
});

test('Each kind says what becomes of clear parts, and does it', async ({ app, browserName }) => {
  test.slow();
  const { page } = app;
  const dialog = dialogOf(app);
  await openHouse(app);
  await app.press('ControlOrMeta+s');
  await pickKind(dialog, 'JPEG');
  await expect(dialog, 'nothing is clear in this one').not.toContainText(/clear/i);
  await app.press('Escape');

  /** Clear on the left, half clear in the middle, solid on the right. */
  const blocks = [
    { x: 80, y: 0, width: 80, height: 80, colour: 'rgb(0 0 255 / 0.4)' },
    { x: 160, y: 0, width: 80, height: 80, colour: '#0000ff' },
  ];
  const buffer = await picture(page, { width: 240, height: 80, paper: null, blocks });
  const openGlass = async () => {
    await app.openFile({ name: 'glass.png', mimeType: 'image/png', buffer });
    await expect(page.locator('.document-title')).toHaveText('glass');
  };
  await openGlass();
  await page.getByRole('button', { name: '#ff0000' }).click({ button: 'right' });
  const saveAs = (kind: keyof typeof KINDS, line: RegExp, isFilled: boolean) =>
    app.download(async () => {
      await app.press('ControlOrMeta+s');
      await pickKind(dialog, kind);
      const row = dialog.getByRole('radio', { name: KINDS[kind], exact: true });
      await expect(row).toHaveAccessibleDescription(line);
      const warning = dialog.getByText('The clear parts will be filled with Color 2 (#ff0000).');
      await expect(warning, kind).toHaveCount(isFilled ? 1 : 0);
      await app.press('Enter');
    });
  const points = [
    [40, 40],
    [120, 40],
    [200, 40],
  ] as const;

  const png = await saveAs('PNG', /Clear parts stay clear$/, false);
  const { pixels } = await decoded(page, png.bytes, 'image/png', points);
  expect(pixels.map((pixel) => pixel[3])).toEqual([0, 102, 255]);
  for (const kind of ['JPEG', 'BMP'] as const) {
    const { bytes } = await saveAs(kind, /Clear parts are filled with Color 2$/, true);
    const seen = await decoded(page, bytes, `image/${kind.toLowerCase()}`, points);
    for (const [i, value] of RED.entries()) {
      expect(Math.abs(seen.pixels[0]![i]! - value), kind).toBeLessThan(8);
    }
    expect(seen.pixels.map((pixel) => pixel[3])).toEqual([255, 255, 255]);
  }
  await saveAs('PDF', /Clear parts stay clear, and show white in most readers$/, false);

  await app.press('ControlOrMeta+s');
  await dialog.getByRole('button', { name: 'More kinds' }).click();
  const hasWebp = (await dialog.getByRole('radio', { name: 'WebP' }).count()) > 0;
  expect(hasWebp || browserName === 'webkit').toBe(true);
  await app.press('Escape');
  const kinds = ['AVIF', 'GIF', 'TIFF', 'ICO', ...(hasWebp ? (['WebP'] as const) : [])] as const;
  for (const kind of kinds) {
    const line = kind === 'GIF' ? /stay clear, with hard edges$/ : /Clear parts stay clear$/;
    const { bytes } = await saveAs(kind, line, false);
    await app.openFile({ name: `back.${kind}`, mimeType: '', buffer: bytes });
    await expect(page.locator('.document-title')).toHaveText('back');
    // The icon is a square of 128, with the picture across its middle.
    const { width, height } = await app.size();
    const alphas: number[] = [];
    for (const part of [1, 3, 5]) {
      alphas.push((await app.pixel(Math.floor((width * part) / 6), height / 2))![3]);
    }
    const [none, half, whole] = alphas as [number, number, number];
    expect([none, whole], kind).toEqual([0, 255]);
    expect(Math.abs(half - (kind === 'GIF' ? 0 : 102)), kind).toBeLessThan(4);
    await openGlass();
  }
});

test('After Remove background, saving, closing and asking leave the marked areas as they are', async ({
  app,
}) => {
  const { page } = app;
  const dialog = dialogOf(app);
  const areas = page.getByRole('group', { name: 'Closed-in areas' });
  const box = { y: 20, width: 60, height: 60, colour: '#ff0000' };
  const hole = { y: 30, width: 40, height: 40, colour: '#ffffff' };
  const buffer = await picture(page, {
    width: 200,
    height: 120,
    blocks: [
      { x: 20, ...box },
      { x: 30, ...hole },
      { x: 120, ...box },
      { x: 130, ...hole },
    ],
  });
  await app.openFile({ name: 'frames.png', mimeType: 'image/png', buffer });
  await expect(page.locator('.document-title')).toHaveText('frames');
  await page.getByRole('button', { name: '#0000ff' }).click({ button: 'right' });
  await app.menu('Image', 'Remove background');
  await expect(areas).toBeVisible();

  // Escape closes the window only.
  await app.press('ControlOrMeta+s');
  await expect(
    dialog.getByRole('radio', { name: KINDS.PNG, exact: true }),
  ).toHaveAccessibleDescription(/Clear parts stay clear$/);
  await app.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(areas).toBeVisible();

  /** Outside, in the red, and in an area that is marked. */
  const points = [
    [5, 5],
    [25, 25],
    [50, 50],
  ] as const;
  const png = await app.save('PNG');
  const kept = await decoded(page, png.bytes, 'image/png', points);
  expect(kept.pixels[0]![3]).toBe(0);
  expect(kept.pixels.slice(1), 'the marks are not in the file').toEqual([RED, WHITE]);
  await expect(areas).toBeVisible();
  await expect(message(app)).toBeVisible();
  const [bar, said] = [(await areas.boundingBox())!, (await message(app).boundingBox())!];
  expect(said.y + said.height <= bar.y || bar.y + bar.height <= said.y, 'one over the other').toBe(
    true,
  );

  await app.press('ControlOrMeta+s');
  await pickKind(dialog, 'JPEG');
  await expect(dialog.getByText('The clear parts will be filled with Color 2')).toBeVisible();
  const jpeg = await app.download(() => app.press('Enter'));
  const filled = await decoded(page, jpeg.bytes, 'image/jpeg', points);
  for (const [i, value] of [0, 0, 255, 255].entries()) {
    expect(Math.abs(filled.pixels[0]![i]! - value)).toBeLessThan(8);
  }

  await app.press('ControlOrMeta+s');
  await pickKind(dialog, 'PDF');
  await expect(dialog.getByRole('radio', { name: 'PDF' })).toHaveAccessibleDescription(
    /Clear parts stay clear, and show white in most readers$/,
  );
  await dialog.getByRole('combobox', { name: 'Page' }).selectOption('Letter');
  const pdf = await app.download(() => app.press('Enter'));
  expect(await pageSizes(pdf.bytes)).toEqual([[792, 612]]);

  // Still the same step, after three files.
  await areas.getByRole('button', { name: 'Clear them too' }).click();
  expect((await app.pixel(50, 50))![3]).toBe(0);
  expect(await app.undoDepth()).toBe(1);
  await app.press('ControlOrMeta+z');
  await app.menu('Image', 'Remove background');
  await expect(areas).toBeVisible();

  // Another picture: it asks first, and the marks go with the old one.
  const other = { name: 'house.png', mimeType: 'image/png', buffer };
  await app.openFile(other, 'Keep editing');
  await expect(areas).toBeVisible();
  await expect(page.locator('.document-title')).toHaveText('frames');
  await app.openFile(other, 'Discard');
  await expect(page.locator('.document-title')).toHaveText('house');
  await expect(areas).toHaveCount(0);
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
    await pickKind(dialog, 'PDF');
    await dialog.getByRole('combobox', { name: 'Page' }).selectOption('Letter');
    expect(await inside(), 'open, it scrolls down and not to the side').toBe(true);
    await expect(
      dialog.getByRole('button', { name: 'Save', exact: true }),
      'however long it is',
    ).toBeInViewport({ ratio: 1 });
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
