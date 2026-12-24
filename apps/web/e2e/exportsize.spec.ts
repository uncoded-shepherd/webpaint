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
