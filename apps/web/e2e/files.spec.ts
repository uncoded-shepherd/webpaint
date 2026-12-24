import { readFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import type { AppPage, Kind } from './app.ts';
import { BLACK, KINDS, RED, WHITE } from './app.ts';
import { expect, test } from './fixtures.ts';
import { decoded, pdfOfThree, picture } from './pictures.ts';

const BLUE = [0, 0, 255, 255] as const;
const fixture = (name: string) =>
  readFile(new URL(`../../../packages/codecs/test/fixtures/${name}`, import.meta.url));

/** A screenshot, near enough: 200 by 120, white, with a red block and a blue one. */
const shot = {
  width: 200,
  height: 120,
  blocks: [
    { x: 20, y: 20, width: 40, height: 40, colour: 'rgb(255 0 0)' },
    { x: 120, y: 60, width: 40, height: 40, colour: 'rgb(0 0 255)' },
  ],
} as const;

/** The name of the document, in the app's own bar. */
const named = (app: AppPage) => app.page.locator('.document-title');

async function openShot(app: AppPage, name = 'Screenshot 1.png') {
  await app.openFile({
    name,
    mimeType: 'image/png',
    buffer: await picture(app.page, shot),
  });
  await expect.poll(() => app.size()).toEqual({ width: 200, height: 120 });
}

test('A screenshot is opened, drawn on, undone and downloaded as PNG', async ({ app }) => {
  await openShot(app);
  expect(await app.pixel(30, 30)).toEqual(RED);
  expect(await app.pixel(130, 70)).toEqual(BLUE);
  expect(await app.pixel(100, 10)).toEqual(WHITE);
  expect(await app.undoDepth()).toBe(0);
  await expect(named(app)).toHaveText('Screenshot 1');

  await app.press('p');
  await app.drag([
    { x: 5, y: 100 },
    { x: 60, y: 100 },
  ]);
  await app.drag([
    { x: 5, y: 110 },
    { x: 60, y: 110 },
  ]);
  await app.press('ControlOrMeta+z');
  expect(await app.pixel(30, 100)).toEqual(BLACK);
  expect(await app.pixel(30, 110)).toEqual(WHITE);

  const file = await app.save('PNG');
  expect(file.name).toBe('Screenshot 1.png');
  const saved = await decoded(app.page, file.bytes, 'image/png', [
    [30, 30],
    [130, 70],
    [30, 100],
    [30, 110],
  ]);
  expect(saved).toEqual({ width: 200, height: 120, pixels: [RED, BLUE, BLACK, WHITE] });
});

test('A project keeps the document, and opening it brings everything back', async ({ app }) => {
  await openShot(app, 'plan.png');
  const first = (hex: string) => app.page.getByRole('button', { name: `Color 1, ${hex}` });
  await app.page.getByRole('button', { name: '#0000ff' }).click();
  const file = await app.save('project');
  expect(file.name).toBe('plan.webpaint');
  expect(file.bytes.subarray(0, 2).toString()).toBe('PK');
  await app.press('x');
  await expect(first('#0000ff')).toBeHidden();
  await app.openFile({ name: file.name, mimeType: '', buffer: file.bytes });
  await expect(first('#0000ff')).toBeVisible();
  expect(await app.size()).toEqual({ width: 200, height: 120 });
  expect(await app.pixel(130, 70)).toEqual(BLUE);
  expect(await app.undoDepth()).toBe(0);
});

test('Saving settles what is half done and marks the picture as saved', async ({ app }) => {
  await openShot(app);
  await app.press('u');
  await app.drag([
    { x: 80, y: 10 },
    { x: 110, y: 30 },
  ]);
  await expect(app.page).toHaveTitle(/^• /);
  await app.save('project');
  await expect(app.page).not.toHaveTitle(/^• /);
  expect(await app.undoDepth(), 'the pending shape is in').toBe(1);
});

for (const [name, width, height] of [
  ['photo.jpg', 0, 0],
  ['lossless.webp', 0, 0],
  ['two-frames.gif', 0, 0],
  ['rgb.bmp', 0, 0],
  ['lzw.tiff', 0, 0],
  ['png.ico', 0, 0],
  ['rgba.png', 0, 0],
] as const) {
  test(`Opens ${name}`, async ({ app }) => {
    await app.openFile({ name, mimeType: '', buffer: await fixture(name) });
    await expect.poll(() => app.size()).not.toEqual({ width: 1280, height: 800 });
    const size = await app.size();
    if (width) expect(size).toEqual({ width, height });
    expect(await app.pixel(size.width - 1, size.height - 1)).not.toBeNull();
    await expect(app.page.getByRole('alert')).toBeEmpty();
  });
}

test('A file that is no picture is refused in plain words, and the work stays', async ({ app }) => {
  test.slow();
  await app.press('ControlOrMeta+0');
  await app.click({ x: 500, y: 300 });
  expect(await app.pixel(500, 300)).toEqual(BLACK);
  for (const [name, bytes, words] of [
    ['notes.txt', Buffer.from('Only words in here.'), /not an image .*Try PNG or JPEG\.$/],
    [
      'locked.pdf',
      await fixture('locked.pdf'),
      /This PDF is locked or protected\.\s*Print it to a new PDF, or save a copy without the protection, then open that\.$/,
    ],
    [
      'heavy.pdf',
      pdfOfPhotos(32),
      /This PDF page needs too much memory to open\.\s*Save it with smaller pictures, then open that\.$/,
    ],
    ['torn.png', (await fixture('rgb.png')).subarray(0, 60), 'That file could not be read'],
    ['huge.png', hugePng(), /10000 x 10000 image is too large to open\..*33\.5 megapixels\.$/],
  ] as const) {
    // It asks about the unsaved stroke first.
    await app.openFile({ name, mimeType: '', buffer: bytes }, 'Discard');
    const message = app.page.getByRole('alert');
    await expect(message, name).toContainText(words, { timeout: 60_000 });
    await expect(message).not.toContainText(/Error|undefined|\bat\b.*:\d/);
    await app.press('Escape');
    await expect(message).toBeHidden();
  }
  expect(await app.pixel(500, 300)).toEqual(BLACK);
});

/**
 * A Letter page with that many photos of 3 megapixels, each 12 MB unpacked. Larger ones
 * would be read at the size the page shows them, so take less.
 */
function pdfOfPhotos(count: number): Buffer {
  const photo = deflateSync(Buffer.alloc(2000 * 1500 * 3, 90));
  const names = Array.from({ length: count }, (_, i) => i);
  const drawing = names.map((i) => `q 80 0 0 60 ${i * 5} 0 cm /P${i} Do Q`).join(' ');
  const parts: (string | Buffer)[] = [
    '%PDF-1.4\n1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n',
    '2 0 obj\n<</Type/Pages/Kids[3 0 R]/Count 1>>\nendobj\n',
    `3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</XObject<<${names.map((i) => `/P${i} ${i + 5} 0 R`).join('')}>>>>>>\nendobj\n`,
    `4 0 obj\n<</Length ${drawing.length}>>\nstream\n${drawing}\nendstream\nendobj\n`,
  ];
  for (const i of names) {
    parts.push(
      `${i + 5} 0 obj\n<</Type/XObject/Subtype/Image/Width 2000/Height 1500/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/FlateDecode/Length ${photo.length}>>\nstream\n`,
      photo,
      '\nendstream\nendobj\n',
    );
  }
  parts.push('trailer\n<</Root 1 0 R>>\n%%EOF\n');
  return Buffer.concat(parts.map((part) => Buffer.from(part)));
}

/** Ten thousand by ten thousand, by its own word. */
function hugePng(): Buffer {
  const head = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).copy(head);
  head.write('IHDR', 12, 'latin1');
  head.writeUInt32BE(10_000, 16);
  head.writeUInt32BE(10_000, 20);
  head.set([8, 6, 0, 0, 0], 24);
  return head;
}

const MAGIC: Readonly<Record<Kind, readonly [extension: string, start: string, type: string]>> = {
  PNG: ['png', '89504e47', 'image/png'],
  JPEG: ['jpg', 'ffd8ff', 'image/jpeg'],
  WebP: ['webp', '52494646', 'image/webp'],
  AVIF: ['avif', '000000', 'image/avif'],
  GIF: ['gif', '47494638', 'image/gif'],
  TIFF: ['tiff', '', 'image/tiff'],
  BMP: ['bmp', '424d', 'image/bmp'],
  ICO: ['ico', '00000100', 'image/x-icon'],
  PDF: ['pdf', '25504446', 'application/pdf'],
  project: ['webpaint', '504b0304', 'application/x-webpaint+zip'],
};

test('Every format on offer is what it says, and opens again', async ({ app, browserName }) => {
  test.slow();
  await openShot(app, 'all.png');
  await app.press('ControlOrMeta+s');
  const dialog = app.page.getByRole('dialog', { name: 'Save' });
  await dialog.getByRole('button', { name: 'More kinds' }).click();
  const kinds = dialog.getByRole('group', { name: 'Kind' }).getByRole('radio');
  await expect.poll(() => kinds.count()).toBeGreaterThan(5);
  const names = await kinds.evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')));
  const offered = (Object.keys(KINDS) as Kind[]).filter((kind) => names.includes(KINDS[kind]));
  expect(offered.length, 'every one of them is known here').toBe(names.length);
  await app.press('Escape');
  for (const needed of ['PNG', 'JPEG', 'GIF', 'TIFF', 'BMP', 'ICO', 'PDF', 'project'] as const) {
    expect(offered, browserName).toContain(needed);
  }
  // The type a file is given in the page: the browser's own dialog goes by it.
  await app.page.evaluate(() => {
    const make = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      document.body.dataset['type'] = blob.type;
      return make(blob);
    };
  });
  for (const format of offered) {
    const [extension, start, type] = MAGIC[format];
    const file = await app.save(format);
    expect(file.name).toBe(`all.${extension}`);
    expect(await app.page.locator('body').getAttribute('data-type'), format).toBe(type);
    expect(file.bytes.toString('hex').startsWith(start), format).toBe(true);
    // AVIF is written by us, but not every browser can read it.
    if (format === 'AVIF' && browserName !== 'chromium') continue;
    await app.openFile({ name: `again.${extension}`, mimeType: '', buffer: file.bytes });
    await expect(named(app), format).toHaveText('again');
    await expect(app.page.getByRole('alert')).toBeEmpty();
    const { width, height } = await app.size();
    if (format === 'ICO') expect(width).toBe(height);
    const [red, , , alpha] = (await app.pixel(Math.round(width * 0.2), Math.round(height * 0.35)))!;
    expect(alpha, format).toBe(255);
    expect(red, format).toBeGreaterThan(200);
    await openShot(app, 'all.png');
    await expect(named(app)).toHaveText('all');
  }
});

test('Scale enlarges by whole pixels; JPEG puts Color 2 under what is clear', async ({ app }) => {
  await openShot(app, 'icon.png');
  const big = await app.save('PNG', '200%');
  expect(
    await decoded(app.page, big.bytes, 'image/png', [
      [39, 60],
      [40, 60],
      [119, 60],
      [120, 60],
    ]),
  ).toEqual({ width: 400, height: 240, pixels: [WHITE, RED, RED, WHITE] });

  await app.press('ControlOrMeta+a');
  await app.menu('Edit', 'Make transparent');
  expect(await app.pixel(30, 30)).toEqual([0, 0, 0, 0]);
  await app.press('x');
  const flat = await app.save('JPEG');
  const { pixels } = await decoded(app.page, flat.bytes, 'image/jpeg', [[30, 30]]);
  expect(pixels[0]![0], 'black, the new Color 2').toBeLessThan(6);
});

test('A PDF: two taps turn one page, and what is drawn while it turns is kept', async ({ app }) => {
  // A large page takes its time.
  await app.page.evaluate(() => {
    const post = Worker.prototype.postMessage as (...args: unknown[]) => void;
    Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
      const { call } = args[0] as { call?: string };
      if (call !== 'openPdf') {
        post.apply(this, args);
        return;
      }
      document.body.dataset['opening'] = String(Number(document.body.dataset['opening'] ?? 0) + 1);
      setTimeout(() => {
        post.apply(this, args);
      }, 800);
    };
  });
  await app.openFile({
    name: 'contract.pdf',
    mimeType: 'application/pdf',
    buffer: pdfOfThree().bytes,
  });
  const pages = app.page.getByRole('group', { name: 'Pages' });
  await expect(pages).toContainText('Page 1 of 3');
  await app.press('p');
  await app.page.getByRole('button', { name: 'Next page' }).dblclick();
  await expect(app.page.locator('body')).toHaveAttribute('data-opening', '2');
  await app.move({ x: 200, y: 150 });
  await app.page.mouse.down();
  await app.move({ x: 250, y: 150 });
  await app.page.waitForTimeout(1500);
  await expect(pages, 'the stroke is not cut short').toContainText('Page 1 of 3');
  await app.move({ x: 300, y: 150 });
  await app.page.mouse.up();
  await expect(pages).toContainText('Page 2 of 3');
  expect((await app.pixel(250, 150))![1], 'nothing on the new page').toBeGreaterThan(200);
  await app.page.waitForTimeout(1200);
  await expect(pages, 'and it stays').toContainText('Page 2 of 3');
  await app.page.getByRole('button', { name: 'Previous page' }).click();
  await expect(pages).toContainText('Page 1 of 3');
  expect((await app.pixel(290, 150))![0], 'the line is on the page').toBeLessThan(60);
});

test('A PDF: sign page 2, and pages 1 and 3 come out as they were', async ({ app }) => {
  const pdf = pdfOfThree();
  await app.openFile({ name: 'contract.pdf', mimeType: 'application/pdf', buffer: pdf.bytes });
  const pages = app.page.getByRole('group', { name: 'Pages' });
  await expect(pages).toContainText('Page 1 of 3');
  // 200 by 100 points at 144 dpi.
  expect(await app.size()).toEqual({ width: 400, height: 200 });
  expect(await app.pixel(60, 100)).toEqual(RED);

  await app.page.getByRole('button', { name: 'Next page' }).click();
  await expect(pages).toContainText('Page 2 of 3');
  expect(await app.pixel(60, 100)).toEqual([0, 255, 0, 255]);
  await app.press('p');
  await app.drag([
    { x: 200, y: 150 },
    { x: 300, y: 150 },
  ]);
  expect(await app.undoDepth()).toBe(1);
  await app.page.getByRole('button', { name: 'Next page' }).click();
  await expect(pages).toContainText('Page 3 of 3');
  expect(await app.undoDepth(), 'each page has a history of its own').toBe(0);
  await app.page.getByRole('button', { name: 'Previous page' }).click();
  await expect(pages).toContainText('Page 2 of 3');
  expect(await app.undoDepth(), 'and keeps it').toBe(1);
  expect((await app.pixel(250, 150))![0], 'the line is on the page').toBeLessThan(60);

  const saved = await app.save();
  expect(saved.name).toBe('contract.pdf');
  expect(saved.bytes.includes(pdf.streams[0]!), 'page 1').toBe(true);
  expect(saved.bytes.includes(pdf.streams[2]!), 'page 3').toBe(true);
  await app.openFile({ name: 'again.pdf', mimeType: '', buffer: saved.bytes });
  await expect(named(app)).toHaveText('again');
  expect(await app.size()).toEqual({ width: 400, height: 200 });
  await expect(pages).toContainText('Page 1 of 3');
});

test('Work left behind by a crash is offered back, to one page only', async ({ app, context }) => {
  await openShot(app, 'lost.png');
  await app.press('p');
  await app.drag([
    { x: 5, y: 100 },
    { x: 60, y: 100 },
  ]);
  await keepNow(app);
  await app.page.close();

  const second = await context.newPage();
  const { AppPage: Page } = await import('./app.ts');
  const again = new Page(second);
  await again.open();
  const offer = second.getByRole('dialog', { name: 'Restore your last picture?' });
  await expect(offer).toContainText('lost');
  await offer.getByRole('button', { name: 'Restore' }).click();
  await expect.poll(() => again.size()).toEqual({ width: 200, height: 120 });
  expect(await again.pixel(30, 100)).toEqual(BLACK);
  expect(await again.pixel(30, 30)).toEqual(RED);
  await expect(second, 'still not saved').toHaveTitle(/^• /);

  // Another tab must not take it while this one is open.
  const third = new Page(await context.newPage());
  await third.open();
  await third.page.waitForTimeout(600);
  await expect(third.page.getByRole('dialog')).toHaveCount(0);
  await third.page.close();

  expect(await drafts(again), 'the copy is now the copy of this page').toBe(1);
});

/** The copy is made every few seconds, and at once when the page is put away. */
const keepNow = async (app: AppPage) => {
  await app.page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => drafts(app)).toBe(1);
};
const drafts = (app: AppPage) =>
  app.page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const open = indexedDB.open('webpaint:store');
        open.onsuccess = () => {
          const table = open.result.transaction('recovery').objectStore('recovery').count();
          table.onsuccess = () => {
            open.result.close();
            resolve(table.result);
          };
        };
      }),
  );

test('Print puts the picture alone on the page', async ({ app }) => {
  const { page } = app;
  await openShot(app);
  await page.evaluate(() => {
    window.print = () => undefined;
  });
  await app.press('ControlOrMeta+p');
  await page.emulateMedia({ media: 'print' });
  const sheet = page.locator('.print-sheet');
  await expect(sheet).toBeVisible();
  expect(
    await sheet.evaluate((canvas) => {
      const { width, height } = canvas as HTMLCanvasElement;
      const { data } = (canvas as HTMLCanvasElement).getContext('2d')!.getImageData(30, 30, 1, 1);
      return { width, height, pixel: [...data] };
    }),
  ).toEqual({ width: 200, height: 120, pixel: RED });
  await expect(page.getByRole('main')).toBeHidden();
  await page.emulateMedia({ media: 'screen' });
  await expect(sheet).toBeHidden();
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect(sheet).toHaveCount(0);
});

test('Share hands the browser one PNG, and is not there where it cannot', async ({ page, app }) => {
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  const share = page.getByRole('menuitem', { name: /^Share/ });
  const can = await page.evaluate(() => 'canShare' in navigator);
  await expect(share).toHaveCount(can ? 1 : 0);
  await page.addInitScript(() => {
    const shared: string[] = [];
    Object.assign(window, { shared });
    Object.defineProperty(Navigator.prototype, 'canShare', {
      configurable: true,
      value: () => true,
    });
    Object.defineProperty(Navigator.prototype, 'share', {
      configurable: true,
      value: ({ files }: { files: File[] }) => {
        shared.push(...files.map((file) => `${file.name} ${file.type} ${file.size > 100}`));
        return Promise.resolve();
      },
    });
  });
  await app.open();
  await app.menu('File', 'Share…');
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { shared: string[] }).shared))
    .toEqual(['Untitled.png image/png true']);
});

test('A captured screen becomes the picture', async ({ page, app }) => {
  await page.addInitScript(() => {
    const getDisplayMedia = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext('2d')!;
      const draw = () => {
        ctx.fillStyle = 'rgb(255 0 0)';
        ctx.fillRect(0, 0, 320, 180);
      };
      draw();
      setInterval(draw, 50);
      const stream = canvas.captureStream();
      Object.assign(window, { stream });
      return Promise.resolve(stream);
    };
    // On the prototype: Safari makes a new `navigator.mediaDevices` when it likes,
    // and what was put on the old one is gone.
    Object.defineProperty(MediaDevices.prototype, 'getDisplayMedia', { value: getDisplayMedia });
  });
  await app.open();
  await app.menu('File', 'Capture screen…');
  await expect.poll(() => app.size()).toEqual({ width: 320, height: 180 });
  const [red, green] = (await app.pixel(100, 100))!;
  expect(red).toBeGreaterThan(200);
  expect(green).toBeLessThan(60);
  expect(
    await page.evaluate(() =>
      (window as unknown as { stream: MediaStream }).stream.getTracks().map((t) => t.readyState),
    ),
    'and the browser stops capturing',
  ).toEqual(['ended']);
});

for (const how of ['drop', 'paste'] as const) {
  test(`A picture that comes by ${how} and one the browser cannot name`, async ({ app }) => {
    const bytes = (await fixture('lzw.tiff')).toString('base64');
    await app.page.evaluate(
      ({ bytes, how }) => {
        const raw = Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0));
        const data = new DataTransfer();
        // Without a type, as the systems hand over a file they do not know.
        data.items.add(new File([raw], 'scan.tiff'));
        const event =
          how === 'drop'
            ? new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true })
            : new ClipboardEvent('paste', { bubbles: true, cancelable: true });
        if (how === 'paste') Object.defineProperty(event, 'clipboardData', { value: data });
        document.querySelector('.canvas')!.dispatchEvent(event);
      },
      { bytes, how },
    );
    if (how === 'drop') {
      // Not a picture to lay on this one: a file to open.
      await expect(named(app)).toHaveText('scan');
    } else {
      await expect(app.page.getByTestId('region')).toHaveText(/ × /);
    }
    await expect(app.page.getByRole('alert')).toBeEmpty();
  });
}

test('Work that is not wanted back is forgotten', async ({ app, context }) => {
  await app.click({ x: 500, y: 300 });
  await keepNow(app);
  await app.page.close();
  const { AppPage: Page } = await import('./app.ts');
  const again = new Page(await context.newPage());
  await again.open();
  const offer = again.page.getByRole('dialog', { name: 'Restore your last picture?' });
  await offer.getByRole('button', { name: /Discard|Delete|No/ }).click();
  await expect.poll(() => drafts(again)).toBe(0);
});
