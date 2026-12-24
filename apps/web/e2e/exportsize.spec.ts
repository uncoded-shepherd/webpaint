import type { Locator, Page } from '@playwright/test';
import type { AppPage } from './app.ts';
import { pickKind } from './app.ts';
import { expect, test } from './fixtures.ts';
import { pageSizes } from './pictures.ts';

// A filled-in form made smaller before it is saved: the size shown is the size saved.

const dialogOf = (app: AppPage) => app.page.getByRole('dialog', { name: 'Save' });
const result = (dialog: Locator) => dialog.locator('.size-result');
const SHOTS = 'test-results/exportsize';

/** A two-page application: a scanned page with a form drawn over it, and a plain one. */
async function application(page: Page): Promise<Buffer> {
  const scan = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(2550, 3300);
    const c = canvas.getContext('2d')!;
    c.fillStyle = '#f4f1e9';
    c.fillRect(0, 0, 2550, 3300);
    c.fillStyle = '#333';
    c.font = '40px serif';
    for (let line = 0; line < 50; line++)
      c.fillText('Terms of the application, line '.repeat(3), 200, 300 + line * 48);
    const image = c.getImageData(0, 0, 2550, 3300);
    let s = 3;
    for (let i = 0; i < image.data.length; i += 4) {
      s = (s * 1103515245 + 12345) >>> 0;
      const n = ((s >>> 24) - 128) / 12;
      for (let k = i; k < i + 3; k++) image.data[k] = image.data[k]! + n;
    }
    c.putImageData(image, 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  return pdfOf(Buffer.from(scan));
}

/** A PDF written out by hand: a scanned page with a form over it, then a plain page. */
function pdfOf(jpeg: Buffer): Buffer {
  const form = [
    'q 612 0 0 792 0 0 cm /Scan Do Q',
    'BT /F1 11 Tf 72 150 Td (Name) Tj ET',
    '1 w 120 144 300 22 re S',
    'BT /F1 11 Tf 72 90 Td (Signature) Tj ET',
    '140 86 m 480 86 l S',
  ].join('\n');
  const plain = 'BT /F1 18 Tf 72 700 Td (Page two) Tj ET';
  const font = '/Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >>';
  const objects: (string | Buffer)[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R /Resources << ${font} /XObject << /Scan 7 0 R >> >> >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R /Resources << ${font} >> >>`,
    `<< /Length ${form.length} >>\nstream\n${form}\nendstream`,
    `<< /Length ${plain.length} >>\nstream\n${plain}\nendstream`,
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width 2550 /Height 3300 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
        'latin1',
      ),
      jpeg,
      Buffer.from('\nendstream', 'latin1'),
    ]),
  ];
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let length = parts[0]!.length;
  const offsets = objects.map((body, i) => {
    const at = length;
    const whole = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`, 'latin1'),
      typeof body === 'string' ? Buffer.from(body, 'latin1') : body,
      Buffer.from('\nendobj\n', 'latin1'),
    ]);
    parts.push(whole);
    length += whole.length;
    return at;
  });
  let tail = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) tail += `${String(at).padStart(10, '0')} 00000 n \n`;
  tail += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`;
  return Buffer.concat([...parts, Buffer.from(tail, 'latin1')]);
}

/** Open it, type a name in the box and sign on the line, as a person would. */
async function fillIn(app: AppPage): Promise<void> {
  await app.openFile({
    name: 'application.pdf',
    mimeType: '',
    buffer: await application(app.page),
  });
  await expect(app.page.locator('.document-title')).toHaveText('application');
  await app.press('ControlOrMeta+0');
  await app.press('t');
  await app.click({ x: 250, y: 1270 });
  await app.page.keyboard.type('Jane Q. Example');
  await app.press('ControlOrMeta+Enter');
  await app.press('p');
  const signature = Array.from({ length: 24 }, (_, i) => ({
    x: 300 + i * 25,
    y: 1385 - Math.round(30 * Math.sin(i / 2)),
  }));
  await app.drag(signature);
}

async function openPanel(app: AppPage): Promise<Locator> {
  await app.press('ControlOrMeta+s');
  const dialog = dialogOf(app);
  await pickKind(dialog, 'PDF');
  await dialog.getByRole('button', { name: /^Export size/ }).click();
  await expect(dialog.locator('.size-straight')).toHaveText(/As it is: [\d.]+ (MB|KB)/, {
    timeout: 60_000,
  });
  return dialog;
}

/** What the panel says the file comes to, to the byte, once it has worked it out. */
async function shownBytes(dialog: Locator): Promise<number> {
  await expect(result(dialog)).toHaveAttribute('data-bytes', /^\d+$/, { timeout: 90_000 });
  return Number(await result(dialog).getAttribute('data-bytes'));
}

/** A whole PDF: its start, its end, and a table of its parts where its end says. */
function isPdf(bytes: Buffer): boolean {
  const text = bytes.toString('latin1');
  const end = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(text.slice(-64));
  if (!text.startsWith('%PDF-') || !end) return false;
  const table = text.slice(Number(end[1]), Number(end[1]) + 40);
  return table.startsWith('xref') || /^\d+ \d+ obj/.test(table);
}
/** It opens again in the app, which reads PDFs with pdf.js, and has both pages. */
async function opensAgain(app: AppPage, bytes: Buffer): Promise<void> {
  await app.openFile({ name: 'smaller.pdf', mimeType: '', buffer: bytes });
  await expect(app.page.locator('.document-title')).toHaveText('smaller');
  await expect(app.page.getByRole('group', { name: 'Pages' })).toContainText('Page 1 of 2');
}

test('Each picture choice says what the PDF comes to, and that is what is saved', async ({
  app,
}) => {
  test.setTimeout(400_000);
  await fillIn(app);
  const dialog = await openPanel(app);
  const straight = await shownBytes(dialog);
  const pictures = dialog.getByRole('group', { name: 'Pictures' });
  const sizes: Record<string, number> = {};
  for (const name of ['Best', 'Good', 'Small', 'Smallest'] as const) {
    await pictures.getByRole('radio', { name: new RegExp(`^${name}\\b`) }).check();
    await expect(dialog.locator('.fold-line')).toContainText(`${name} pictures`);
    sizes[name] = await shownBytes(dialog);
  }
  expect(sizes['Smallest']).toBeLessThan(straight);
  expect(sizes['Smallest']).toBeLessThanOrEqual(sizes['Best']!);
  // The preview shows the chosen one beside the page as it is now.
  const preview = dialog.getByRole('group', { name: 'Preview at 100%' });
  await expect(preview.locator('canvas')).toHaveCount(2);
  const saved = await app.download(() =>
    dialog.getByRole('button', { name: 'Save', exact: true }).click(),
  );
  expect(saved.name).toBe('application.pdf');
  expect(isPdf(saved.bytes)).toBe(true);
  expect(saved.bytes.length).toBe(sizes['Smallest']);
  await opensAgain(app, saved.bytes);
  expect(pageSizes(saved.bytes)).toEqual([
    [612, 792],
    [612, 792],
  ]);
});

test('Fit under 1 MB picks a choice under it, and the file saved is under it too', async ({
  app,
}) => {
  test.setTimeout(400_000);
  await fillIn(app);
  const dialog = await openPanel(app);
  expect(await shownBytes(dialog), 'it has to be made smaller').toBeGreaterThan(1_000_000);
  const fit = dialog.getByRole('group', { name: 'Fit under a size' });
  await fit.getByRole('button', { name: '1 MB', exact: true }).click();
  await expect(fit.getByRole('status')).toHaveText(/^Chose .+: [\d.]+ (KB|MB)\.$/, {
    timeout: 240_000,
  });
  const shown = await shownBytes(dialog);
  expect(shown).toBeLessThanOrEqual(1_000_000);
  const saved = await app.download(() =>
    dialog.getByRole('button', { name: 'Save', exact: true }).click(),
  );
  expect(isPdf(saved.bytes)).toBe(true);
  expect(saved.bytes.length).toBe(shown);
  expect(pageSizes(saved.bytes)).toHaveLength(2);
  await opensAgain(app, saved.bytes);
});

test('A size it cannot get under is said plainly, with the smallest it can', async ({ app }) => {
  test.setTimeout(400_000);
  await fillIn(app);
  const dialog = await openPanel(app);
  const fit = dialog.getByRole('group', { name: 'Fit under a size' });
  await fit.getByRole('textbox', { name: 'Size in MB' }).fill('0.001');
  await fit.getByRole('textbox', { name: 'Size in MB' }).press('Enter');
  await expect(dialog, 'Enter there does not save').toBeVisible();
  await expect(fit.getByRole('status')).toHaveText(
    /^It cannot get under 1 KB\. The smallest is [\d.]+ KB, with .+\.$/,
    { timeout: 240_000 },
  );
});

test('A JPEG says its real size at the quality chosen', async ({ app }) => {
  await app.newPicture();
  await app.press('ControlOrMeta+s');
  const dialog = dialogOf(app);
  await pickKind(dialog, 'JPEG');
  await dialog.getByRole('button', { name: 'Options' }).click();
  const size = dialog.locator('.size-number').first();
  await expect(size).toHaveText(/ · [\d.]+ (bytes|KB)/, { timeout: 30_000 });
  const shown = (await size.textContent()) ?? '';
  const saved = await app.download(() =>
    dialog.getByRole('button', { name: 'Save', exact: true }).click(),
  );
  expect(saved.bytes.subarray(0, 2).toString('hex')).toBe('ffd8');
  const kilobytes = Math.max(1, Math.round(saved.bytes.length / 1000));
  expect(shown).toBe(
    saved.bytes.length < 1000 ? ` · ${saved.bytes.length} bytes` : ` · ${kilobytes} KB`,
  );
});

test('Make a PDF smaller is in Help', async ({ app }) => {
  await app.menu('Help', 'Make a PDF smaller');
  const help = app.page.getByRole('dialog', { name: 'Make a PDF smaller' });
  await expect(help).toContainText('Fit under a size');
});

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`At 1280 in ${colorScheme}`, () => {
    test.use({ viewport: { width: 1280, height: 900 }, colorScheme });
    test('the panel', async ({ app, browserName }) => {
      test.setTimeout(300_000);
      await fillIn(app);
      const dialog = await openPanel(app);
      await dialog
        .getByRole('group', { name: 'Pictures' })
        .getByRole('radio', { name: /^Good\b/ })
        .check();
      await shownBytes(dialog);
      await expect(dialog.locator('.size-choice .size-number', { hasText: 'Working' })).toHaveCount(
        0,
        {
          timeout: 120_000,
        },
      );
      await dialog.screenshot({ path: `${SHOTS}/${browserName}-1280-${colorScheme}.png` });
      await dialog.getByRole('group', { name: 'Preview at 100%' }).scrollIntoViewIfNeeded();
      await dialog.screenshot({ path: `${SHOTS}/${browserName}-1280-${colorScheme}-preview.png` });
    });
  });
}

test.describe('On a phone', () => {
  test.use({ viewport: { width: 390, height: 700 }, hasTouch: true });
  test('the panel fits, with rows large enough for a finger, and saves', async ({
    app,
    browserName,
  }) => {
    test.setTimeout(300_000);
    await fillIn(app);
    const dialog = await openPanel(app);
    const sideways = await dialog.evaluate((box) => box.scrollWidth > box.clientWidth);
    expect(sideways, 'nothing to scroll to the side').toBe(false);
    const rows = await dialog
      .locator('.size-choice')
      .evaluateAll((all) => all.map((row) => row.getBoundingClientRect().height));
    expect(Math.min(...rows)).toBeGreaterThanOrEqual(44);
    for (const button of await dialog
      .getByRole('group', { name: 'Fit under a size' })
      .getByRole('button')
      .all()) {
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await expect(dialog.locator('.size-choice .size-number', { hasText: 'Working' })).toHaveCount(
      0,
      {
        timeout: 120_000,
      },
    );
    await dialog.screenshot({ path: `${SHOTS}/${browserName}-390.png` });
    await dialog
      .getByRole('group', { name: 'Color' })
      .getByRole('radio', { name: /^Black and white\b/ })
      .tap();
    const shown = await shownBytes(dialog);
    await dialog.screenshot({ path: `${SHOTS}/${browserName}-390-bw.png` });
    await dialog.getByRole('group', { name: 'Preview at 100%' }).scrollIntoViewIfNeeded();
    await expect(dialog.locator('.size-result')).toHaveAttribute('data-bytes', /^\d+$/);
    await dialog.screenshot({ path: `${SHOTS}/${browserName}-390-preview.png` });
    const saved = await app.download(() =>
      dialog.getByRole('button', { name: 'Save', exact: true }).tap(),
    );
    expect(isPdf(saved.bytes)).toBe(true);
    expect(saved.bytes.length).toBe(shown);
  });
});

// Together with the canvas handles: a page made larger, then made smaller to save.

const RESIZE = {
  right: 'Resize canvas: right edge',
  bottom: 'Resize canvas: bottom edge',
  corner: 'Resize canvas: bottom right corner',
} as const;
const handleOf = (app: AppPage, which: keyof typeof RESIZE) =>
  app.page.getByRole('button', { name: RESIZE[which], exact: true });
const sizeShown = (app: AppPage) => app.page.getByTestId('canvas-size');
const TOGETHER = 'test-results/together';

/** The corner, by the keyboard: 72 px wider and taller, which is 36 points, half an inch. */
async function growByKeys(app: AppPage): Promise<void> {
  await handleOf(app, 'corner').focus();
  for (let i = 0; i < 7; i++) {
    await app.press('Shift+ArrowRight');
    await app.press('Shift+ArrowDown');
  }
  for (let i = 0; i < 2; i++) {
    await app.press('ArrowRight');
    await app.press('ArrowDown');
  }
  await expect(sizeShown(app)).toHaveText('1296 × 1656 px');
  await app.press('Enter');
  expect(await app.size()).toEqual({ width: 1296, height: 1656 });
}

/** Where the keyboard is: which part of the page, and what it is called. */
const whereFocus = (app: AppPage) =>
  app.page.evaluate(() => {
    const at = document.activeElement;
    const legend = at?.closest('fieldset')?.querySelector('legend')?.textContent;
    return {
      key: (legend ?? at?.getAttribute('aria-label') ?? at?.textContent ?? '').trim(),
      tag: at?.tagName ?? '',
      isHandle: at?.hasAttribute('data-canvas-handle') ?? false,
      isInDialog: at?.closest('dialog[open]') !== null && at?.closest('dialog[open]') !== undefined,
      isCanvas: at?.classList.contains('canvas') ?? false,
    };
  });

test('A signed page made larger by the handles saves at the size the panel says, on the page the dialog says', async ({
  app,
}) => {
  test.setTimeout(400_000);
  await fillIn(app);
  expect(await app.size()).toEqual({ width: 1224, height: 1584 });
  await growByKeys(app);
  const dialog = await openPanel(app);
  // The page grows with the picture, at 2 px a point, and the dialog says so.
  await expect(dialog.locator('.page-options .hint')).toHaveText('9 × 11.5 in (229 × 292 mm)');
  await dialog
    .getByRole('group', { name: 'Pictures' })
    .getByRole('radio', { name: /^Good\b/ })
    .check();
  await expect(dialog.locator('.fold-line')).toContainText('Good pictures');
  const shown = await shownBytes(dialog);
  const saved = await app.download(() =>
    dialog.getByRole('button', { name: 'Save', exact: true }).click(),
  );
  expect(isPdf(saved.bytes)).toBe(true);
  expect(saved.bytes.length, 'the size shown is the size saved').toBe(shown);
  const sizes = pageSizes(saved.bytes).sort((a, b) => a[0]! - b[0]!);
  expect(sizes, 'the edited page is larger, the other is as it was').toEqual([
    [612, 792],
    [648, 828],
  ]);
  await opensAgain(app, saved.bytes);
});

test('While the Save dialog is open the handles are out of reach, and after it they work', async ({
  app,
}) => {
  test.setTimeout(400_000);
  await fillIn(app);
  const steps = await app.undoDepth();
  const corner = handleOf(app, 'corner');
  await expect(corner).toBeVisible();
  const box = (await corner.boundingBox())!;
  // A size begun by the keyboard and not applied is let go of when the dialog takes the keyboard.
  await corner.focus();
  await app.press('Shift+ArrowRight');
  await expect(sizeShown(app)).toHaveText('1234 × 1584 px');
  const dialog = await openPanel(app);
  await expect(sizeShown(app)).toHaveText('1224 × 1584 px');
  await shownBytes(dialog);
  await expect(dialog.locator('.size-choice .size-number', { hasText: 'Working' })).toHaveCount(0, {
    timeout: 120_000,
  });
  await expect(handleOf(app, 'corner')).toHaveCount(1);
  for (let i = 0; i < 60; i++) {
    await app.press('Tab');
    const at = await whereFocus(app);
    expect(at.isHandle, `Tab ${i + 1} is not on a handle`).toBe(false);
    if (at.tag !== 'BODY')
      expect(at.isInDialog, `Tab ${i + 1} (${at.key}) is in the dialog`).toBe(true);
  }
  // The arrows in the dialog change its choices, never the canvas.
  await dialog
    .getByRole('group', { name: 'Resolution' })
    .getByRole('radio', { checked: true })
    .focus();
  await app.press('ArrowDown');
  await expect(sizeShown(app)).toHaveText('1224 × 1584 px');
  // A press where the corner shows behind the dialog does not take hold of it.
  await app.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await app.page.mouse.down();
  await app.page.mouse.move(box.x + 100, box.y + 100, { steps: 4 });
  await app.page.mouse.up();
  if (await dialog.isVisible()) await app.press('Escape');
  await expect(dialog).toBeHidden();
  expect(await app.size()).toEqual({ width: 1224, height: 1584 });
  expect(await app.undoDepth()).toBe(steps);
  // The keyboard is back on the canvas, and the handles come next.
  expect((await whereFocus(app)).isCanvas, 'the canvas has the keyboard').toBe(true);
  await app.press('Tab');
  await expect(handleOf(app, 'right')).toBeFocused();
  await app.press('ArrowRight');
  await app.press('Enter');
  expect(await app.size()).toEqual({ width: 1225, height: 1584 });
  expect(await app.undoDepth()).toBe(steps + 1);
});

test('Tab takes the canvas, the three handles, then the rest; in Save, the export size in the order it is seen', async ({
  app,
}) => {
  test.setTimeout(400_000);
  await fillIn(app);
  await app.canvas.focus();
  const ahead: string[] = [];
  for (let i = 0; i < 4; i++) {
    await app.press('Tab');
    ahead.push((await whereFocus(app)).key);
  }
  expect(ahead.slice(0, 3)).toEqual([RESIZE.right, RESIZE.bottom, RESIZE.corner]);
  expect(ahead[3], 'after the handles the keyboard goes on').not.toMatch(/^Resize canvas/);
  for (const which of ['corner', 'bottom', 'right'] as const) {
    await app.press('Shift+Tab');
    await expect(handleOf(app, which)).toBeFocused();
  }
  await app.press('Shift+Tab');
  expect((await whereFocus(app)).isCanvas, 'Shift+Tab goes back to the canvas').toBe(true);

  const dialog = await openPanel(app);
  await shownBytes(dialog);
  await expect(dialog.locator('.size-choice .size-number', { hasText: 'Working' })).toHaveCount(0, {
    timeout: 120_000,
  });
  // From the name of the file to Save, once. Past Save each browser goes its own way.
  await dialog.getByRole('textbox', { name: 'File name' }).focus();
  const round: string[] = [(await whereFocus(app)).key];
  for (let i = 0; i < 60 && round.at(-1) !== 'Save'; i++) {
    await app.press('Tab');
    const at = await whereFocus(app);
    expect(at.isInDialog, `Tab ${i + 1} (${at.key}) stays in the dialog`).toBe(true);
    round.push(at.key);
  }
  const first = (start: string) => round.findIndex((key) => key.startsWith(start));
  const order = [
    'File name',
    'Kind',
    'Export size',
    'Pictures',
    'Resolution',
    'Color',
    'Fit under a size',
    'Preview at 100%',
    'Options',
    'Cancel',
    'Save',
  ].map((start) => [start, first(start)] as const);
  for (const [start, at] of order) {
    expect(at, `Tab reaches ${start}: ${round.join(' | ')}`).toBeGreaterThanOrEqual(0);
  }
  const indexes = order.map(([, at]) => at);
  expect(indexes, `in the order seen: ${round.join(' | ')}`).toEqual(
    [...indexes].sort((a, b) => a - b),
  );
});

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [1280, 390] as const) {
    test.describe(`Both at ${width} in ${colorScheme}`, () => {
      const isPhone = width === 390;
      test.use({
        viewport: { width, height: isPhone ? 780 : 900 },
        colorScheme,
        ...(isPhone ? { hasTouch: true } : {}),
      });
      test('the handles on a PDF page, then its Export size', async ({ app, browserName }) => {
        test.setTimeout(300_000);
        const shot = (name: string) =>
          `${TOGETHER}/${browserName}-${width}-${colorScheme}-${name}.png`;
        await fillIn(app);
        // The whole page in the window, and a step smaller, so that the corner shows.
        await app.press('ControlOrMeta+9');
        await app.press('ControlOrMeta+-');
        await app.frame();
        await expect(handleOf(app, 'corner')).toBeInViewport();
        await app.page.screenshot({ path: shot('1-handles') });
        await growByKeys(app);
        await app.frame();
        await app.page.screenshot({ path: shot('2-larger') });
        const dialog = await openPanel(app);
        await shownBytes(dialog);
        await expect(
          dialog.locator('.size-choice .size-number', { hasText: 'Working' }),
        ).toHaveCount(0, { timeout: 120_000 });
        await dialog.screenshot({ path: shot('3-export-size') });
        await dialog.locator('.page-options').scrollIntoViewIfNeeded();
        await app.page.screenshot({ path: shot('4-page') });
      });
    });
  }
}
