import type { Page } from '@playwright/test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { PdfCompression } from '../src/pdfCompression.ts';
import { FIT_LADDER, STRAIGHT, choiceKey, normalised } from '../src/pdfCompression.ts';
import { b64, expect, test } from './support.ts';

// Real files written smaller in real browsers: a form, a three-page scan and a photo.
// Each size the panel would show is the size of the file written, every file opens
// again, its pages keep their size in points, and what was written on the form can
// still be read. The sizes and times are written beside the pictures, one table a file.

const OUT = `${process.cwd()}/test-results/pdfsize`;

/** Every choice of the panel worth a number, and every step of "Fit under a size". */
const CHOICES: readonly PdfCompression[] = [
  STRAIGHT,
  { pictures: 'best', dpi: null, colour: 'colour' },
  { pictures: 'good', dpi: null, colour: 'colour' },
  { pictures: 'small', dpi: null, colour: 'colour' },
  { pictures: 'smallest', dpi: null, colour: 'colour' },
  { pictures: 'lossless', dpi: 100, colour: 'colour' },
  { pictures: 'good', dpi: 200, colour: 'colour' },
  { pictures: 'good', dpi: 150, colour: 'colour' },
  { pictures: 'good', dpi: 100, colour: 'colour' },
  { pictures: 'lossless', dpi: null, colour: 'gray' },
  { pictures: 'good', dpi: null, colour: 'gray' },
  { pictures: 'lossless', dpi: null, colour: 'bw' },
  ...FIT_LADDER,
];

/** A JPEG made in the browser: a page of a scan at 300 dpi, or a photo. */
const jpegOf = (page: Page, kind: 'scan' | 'photo', seed: number): Promise<string> =>
  page.evaluate(
    async ([kind, seed]) => {
      const [width, height] = kind === 'scan' ? [2550, 3300] : [2400, 1800];
      const canvas = new OffscreenCanvas(width, height);
      const c = canvas.getContext('2d')!;
      let s = seed;
      const random = () => ((s = (s * 1103515245 + 12345) >>> 0) >>> 8) / 16777216;
      if (kind === 'scan') {
        c.fillStyle = '#f3f0e8';
        c.fillRect(0, 0, width, height);
        c.fillStyle = '#222';
        c.font = 'bold 72px serif';
        c.fillText(`Application, page ${seed}`, 300, 400);
        c.font = '38px serif';
        for (let line = 0; line < 60; line++) {
          const words = Array.from(
            { length: 9 },
            (_, i) => 'lorem ipsum dolor sit amet'.split(' ')[(i + line) % 5],
          );
          c.fillText(words.join(' '), 300, 560 + line * 44);
        }
      } else {
        for (let i = 0; i < 14; i++) {
          const g = c.createRadialGradient(
            random() * width,
            random() * height,
            10,
            random() * width,
            random() * height,
            300 + random() * 900,
          );
          g.addColorStop(0, `hsl(${random() * 360} 70% ${30 + random() * 40}%)`);
          g.addColorStop(1, `hsl(${random() * 360} 60% ${20 + random() * 50}% / 0.2)`);
          c.fillStyle = g;
          c.fillRect(0, 0, width, height);
        }
      }
      // Grain, as a scanner and a camera both give.
      const image = c.getImageData(0, 0, width, height);
      for (let i = 0; i < image.data.length; i += 4) {
        const n = (random() - 0.5) * (kind === 'scan' ? 14 : 22);
        for (let k = i; k < i + 3; k++) image.data[k] = image.data[k]! + n;
      }
      c.putImageData(image, 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return window.harness.base64(bytes);
    },
    [kind, seed] as const,
  );

async function formPdf(): Promise<Uint8Array> {
  const document = await PDFDocument.create({ updateMetadata: false });
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= 2; n++) {
    const page = document.addPage([612, 792]);
    page.drawText(`Request form, page ${n}`, { x: 72, y: 720, size: 20, font });
    for (let row = 0; row < 12; row++) {
      const y = 660 - row * 44;
      page.drawText(['Name', 'Address', 'City', 'Phone', 'Date'][row % 5]!, {
        x: 72,
        y: y + 6,
        size: 10,
        font,
      });
      page.drawRectangle({
        x: 160,
        y,
        width: 380,
        height: 24,
        color: rgb(0.93, 0.95, 0.98),
        borderColor: rgb(0.5, 0.5, 0.5),
        borderWidth: 0.75,
      });
    }
    page.drawText('Signature', { x: 72, y: 96, size: 10, font });
    page.drawLine({ start: { x: 160, y: 92 }, end: { x: 540, y: 92 }, thickness: 0.75 });
  }
  return document.save({ useObjectStreams: false });
}

async function picturePdf(jpegs: readonly string[], size: [number, number]): Promise<Uint8Array> {
  const document = await PDFDocument.create({ updateMetadata: false });
  for (const jpeg of jpegs) {
    const image = await document.embedJpg(Buffer.from(jpeg, 'base64'));
    const page = document.addPage(size);
    const width = size[0];
    const height = Math.min(size[1], (width * image.height) / image.width);
    page.drawImage(image, { x: 0, y: size[1] - height, width, height });
  }
  return document.save({ useObjectStreams: false });
}

/** Where the typed name and the signature go, in the pixels of a page opened at 144 dpi. */
const TYPED = { x: 330, y: 1000, width: 460, height: 60 };
const SIGNED = { x: 340, y: 1330, width: 460, height: 150 };

interface Row {
  readonly key: string;
  readonly size: number;
  readonly written: number;
  readonly ms: number;
  readonly pageSizes: readonly { width: number; height: number }[];
  readonly pageCount: number;
  readonly typed: { kept: number; blotted: number };
  readonly signed: { kept: number; blotted: number };
  readonly crop: string;
  readonly file: string;
}

/** Open page 1, write a name and sign it, then write the file each way and open it again. */
function measureAll(page: Page, data: string, choices: readonly PdfCompression[]) {
  return page.evaluate(
    async ([data, choices, typed, signed]) => {
      const h = window.harness;
      const { engine, client } = h;
      const { bitmap, source } = await client.openPdf([h.bytes(data), 0]);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const c = canvas.getContext('2d')!;
      const plain = engine.toImageData(bitmap);
      c.putImageData(new ImageData(plain.data, plain.width, plain.height), 0, 0);
      c.fillStyle = '#111';
      c.font = '26px sans-serif';
      c.fillText('Jane Q. Example, 12/24/2026', typed.x + 6, typed.y + 40);
      c.strokeStyle = 'rgb(20 40 170)';
      c.lineWidth = 3;
      c.beginPath();
      c.moveTo(signed.x + 10, signed.y + 110);
      c.bezierCurveTo(
        signed.x + 80,
        signed.y - 20,
        signed.x + 120,
        signed.y + 160,
        signed.x + 200,
        signed.y + 60,
      );
      c.bezierCurveTo(
        signed.x + 260,
        signed.y,
        signed.x + 300,
        signed.y + 140,
        signed.x + 440,
        signed.y + 40,
      );
      c.stroke();
      const filled = engine.fromImageData(c.getImageData(0, 0, bitmap.width, bitmap.height));
      const darkAt = (b: typeof filled, r: typeof typed) => {
        const dark: boolean[] = [];
        for (let y = r.y; y < r.y + r.height; y++)
          for (let x = r.x; x < r.x + r.width; x++) {
            const p = b.pixelAt(x, y)!;
            dark.push((p & 255) + ((p >>> 8) & 255) + ((p >>> 16) & 255) < 384);
          }
        return dark;
      };
      /** How much of the ink is still there, and how much of the paper turned to ink. */
      const ink = (b: typeof filled, r: typeof typed) => {
        const was = darkAt(filled, r);
        const is = darkAt(b, r);
        const inked = was.filter(Boolean).length;
        const kept = was.filter((dark, i) => dark && is[i]).length;
        const blotted = was.filter((dark, i) => !dark && is[i]).length;
        return { kept: kept / inked, blotted: blotted / (was.length - inked) };
      };
      const pngOf = async (b: typeof filled) => {
        const out = new OffscreenCanvas(b.width, b.height);
        const plain = engine.toImageData(b);
        out.getContext('2d')!.putImageData(new ImageData(plain.data, b.width, b.height), 0, 0);
        return h.base64(
          new Uint8Array(await (await out.convertToBlob({ type: 'image/png' })).arrayBuffer()),
        );
      };
      const rows = [];
      let highest = Infinity;
      const done = new Set<string>();
      for (const asked of choices) {
        const choice = h.codecs.normalised(asked, highest);
        const key = h.codecs.choiceKey(choice);
        if (done.has(key)) continue;
        done.add(key);
        const started = performance.now();
        const measured = await client.measurePdf([filled, source, undefined, choice, false]);
        const ms = performance.now() - started;
        if (Number.isFinite(highest) === false) highest = measured.highestDpi;
        const written = await client.writePdf([filled, source, undefined, choice]);
        const again = await client.openPdf([written, 0]);
        const crop = h.engine.cropped(again.bitmap, {
          x: signed.x - 20,
          y: typed.y - 20,
          width: signed.width + 40,
          height: signed.y + signed.height - typed.y + 40,
        })!;
        const sizes = [];
        for (let i = 0; i < again.source.pageCount; i++) {
          sizes.push(
            i === 0 ? again.source.pageSize : (await client.openPdf([written, i])).source.pageSize,
          );
        }
        rows.push({
          key,
          size: measured.size,
          written: written.length,
          ms,
          pageSizes: sizes,
          pageCount: again.source.pageCount,
          typed: ink(again.bitmap, typed),
          signed: ink(again.bitmap, signed),
          crop: await pngOf(crop),
          file: h.base64(written),
        });
      }
      const original = await Promise.all(
        Array.from({ length: source.pageCount }, async (_, i) =>
          i === 0 ? source.pageSize : (await client.openPdf([source.data, i])).source.pageSize,
        ),
      );
      return { rows, original };
    },
    [data, choices, TYPED, SIGNED] as const,
  );
}

for (const sample of ['form', 'scan', 'photo'] as const) {
  test(`a ${sample} written smaller is the size measured, opens again, and can still be read`, async ({
    codecs,
    browserName,
  }) => {
    test.setTimeout(900_000);
    const data =
      sample === 'form'
        ? await formPdf()
        : sample === 'scan'
          ? await picturePdf(
              [
                await jpegOf(codecs, 'scan', 1),
                await jpegOf(codecs, 'scan', 2),
                await jpegOf(codecs, 'scan', 3),
              ],
              [612, 792],
            )
          : await picturePdf([await jpegOf(codecs, 'photo', 4)], [612, 792]);
    const { rows, original }: { rows: Row[]; original: unknown[] } = await measureAll(
      codecs,
      b64(data),
      CHOICES,
    );
    mkdirSync(OUT, { recursive: true });
    const table = [`${browserName}\t${sample}\tsource\t${data.length}\t0`];
    for (const row of rows) {
      table.push(`${browserName}\t${sample}\t${row.key}\t${row.size}\t${Math.round(row.ms)}`);
      // The number shown is the file's, to the byte.
      expect(row.written, row.key).toBe(row.size);
      expect(row.pageCount, row.key).toBe(original.length);
      expect(row.pageSizes, row.key).toEqual(original);
      // In a PDF library too, and in points.
      const document = await PDFDocument.load(Buffer.from(row.file, 'base64'), {
        updateMetadata: false,
      });
      expect(
        document.getPages().map((p) => ({ width: p.getWidth(), height: p.getHeight() })),
        row.key,
      ).toEqual(original);
      // The name and the signature are all there in every choice: neither faded nor smeared.
      expect(row.typed.kept, `${row.key} typed`).toBeGreaterThan(0.6);
      expect(row.typed.blotted, `${row.key} typed`).toBeLessThan(0.12);
      expect(row.signed.kept, `${row.key} signed`).toBeGreaterThan(0.6);
      expect(row.signed.blotted, `${row.key} signed`).toBeLessThan(0.12);
      writeFileSync(
        `${OUT}/${browserName}-${sample}-${row.key.replaceAll('/', '_')}.png`,
        Buffer.from(row.crop, 'base64'),
      );
    }
    writeFileSync(`${OUT}/${browserName}-${sample}.tsv`, `${table.join('\n')}\n`);
    // The smaller choices are smaller where the file has pictures to make smaller.
    const sizeOf = (key: string) => rows.find((row) => row.key === key)?.size ?? NaN;
    expect(sizeOf('smallest/keep/colour')).toBeLessThan(sizeOf('best/keep/colour'));
    if (sample !== 'form') {
      expect(sizeOf('good/100/colour')).toBeLessThan(sizeOf('good/keep/colour'));
    }
  });
}

test('fit under 1 MB on a scan chooses a step under it, and the file is that size', async ({
  codecs,
}) => {
  test.setTimeout(600_000);
  const data = await picturePdf(
    [
      await jpegOf(codecs, 'scan', 1),
      await jpegOf(codecs, 'scan', 2),
      await jpegOf(codecs, 'scan', 3),
    ],
    [612, 792],
  );
  const result = await codecs.evaluate(
    async ([data, ladder]) => {
      const h = window.harness;
      const { bitmap, source } = await h.client.openPdf([h.bytes(data), 0]);
      const fit = await h.codecs.fitUnder(
        1_000_000,
        ladder,
        async (choice) => (await h.client.measurePdf([bitmap, source, undefined, choice])).size,
      );
      const chosen = fit.found?.choice ?? fit.smallest.choice;
      const written = await h.client.writePdf([bitmap, source, undefined, chosen]);
      return { fit, written: written.length, source: data.length };
    },
    [b64(data), FIT_LADDER] as const,
  );
  expect(result.source).toBeGreaterThan(1_000_000);
  expect(result.fit.found).not.toBeNull();
  expect(result.fit.found!.size).toBeLessThanOrEqual(1_000_000);
  expect(result.written).toBe(result.fit.found!.size);
  expect(choiceKey(normalised(result.fit.found!.choice, 300))).not.toBe(choiceKey(STRAIGHT));
});

test('it says when it cannot get under a size, and the smallest it can', async ({ codecs }) => {
  const data = await picturePdf([await jpegOf(codecs, 'photo', 9)], [612, 792]);
  const fit = await codecs.evaluate(
    async ([data, ladder]) => {
      const h = window.harness;
      const { bitmap, source } = await h.client.openPdf([h.bytes(data), 0]);
      return h.codecs.fitUnder(
        100,
        ladder,
        async (choice) => (await h.client.measurePdf([bitmap, source, undefined, choice])).size,
      );
    },
    [b64(data), FIT_LADDER] as const,
  );
  expect(fit.found).toBeNull();
  expect(fit.smallest.size).toBeGreaterThan(100);
});

test('the preview is the page as a reader shows it, at the size it is written', async ({
  codecs,
}) => {
  const shown = await codecs.evaluate(async () => {
    const h = window.harness;
    const page = new h.engine.Bitmap(1224, 1584, h.engine.rgba8(250, 200, 120));
    const look = async (choice: PdfCompression) => {
      const { preview } = await h.client.measurePdf([page, undefined, undefined, choice, true]);
      return { width: preview!.width, height: preview!.height, pixel: preview!.pixelAt(10, 10)! };
    };
    return {
      straight: await look({ pictures: 'lossless', dpi: null, colour: 'colour' }),
      gray: await look({ pictures: 'good', dpi: 100, colour: 'gray' }),
      bw: await look({ pictures: 'lossless', dpi: null, colour: 'bw' }),
    };
  });
  expect(shown.straight).toMatchObject({ width: 1224, height: 1584 });
  expect(shown.gray).toMatchObject({ width: 850, height: 1100 });
  const [r, g, b] = [
    shown.gray.pixel & 255,
    (shown.gray.pixel >>> 8) & 255,
    (shown.gray.pixel >>> 16) & 255,
  ];
  expect(Math.abs(r - g) + Math.abs(g - b)).toBeLessThan(6);
  expect(shown.bw.pixel >>> 0).toBe(0xffffffff);
});

test('progress comes page by page from the worker', async ({ codecs }) => {
  const data = await picturePdf(
    [
      await jpegOf(codecs, 'photo', 5),
      await jpegOf(codecs, 'photo', 6),
      await jpegOf(codecs, 'photo', 7),
    ],
    [612, 792],
  );
  const seen = await codecs.evaluate(async (data) => {
    const h = window.harness;
    const { bitmap, source } = await h.client.openPdf([h.bytes(data), 1]);
    const steps: number[][] = [];
    await h.client.measurePdf(
      [bitmap, source, undefined, { pictures: 'good', dpi: 150, colour: 'colour' }],
      { onProgress: (done, total) => steps.push([done, total]) },
    );
    return steps;
  }, b64(data));
  expect(seen).toEqual([
    [1, 3],
    [2, 3],
    [3, 3],
  ]);
});
