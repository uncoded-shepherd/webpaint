import { inflateSync } from 'node:zlib';
import { Bitmap, rgba8 } from '@app/engine';
import { PDFDocument, PDFName, PDFRawStream, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import type { PdfSource } from '../src/pdf.ts';
import { measurePdf, writePdf } from '../src/pdf.ts';
import type { PdfCompression } from '../src/pdfCompression.ts';
import {
  FIT_LADDER,
  STRAIGHT,
  choiceKey,
  fitUnder,
  isStraight,
  looks,
  normalised,
  sizeInWords,
} from '../src/pdfCompression.ts';
import { leastDpi } from '../src/pdfShrink.ts';

const name = (text: string) => PDFName.of(text);

describe('the ladder "Fit under a size" walks', () => {
  it('starts as the file is, and no step looks better than the one before in any way', () => {
    expect(FIT_LADDER[0]).toEqual(STRAIGHT);
    for (let i = 1; i < FIT_LADDER.length; i++) {
      const [before, after] = [FIT_LADDER[i - 1]!, FIT_LADDER[i]!];
      expect(looks.dpi(after), `step ${i}`).toBeLessThanOrEqual(looks.dpi(before));
      expect(looks.colour(after), `step ${i}`).toBeLessThanOrEqual(looks.colour(before));
      const [was, is] = [looks.pictures(before), looks.pictures(after)];
      if (was !== null && is !== null) expect(is, `step ${i}`).toBeLessThanOrEqual(was);
      expect(choiceKey(after)).not.toBe(choiceKey(before));
    }
  });

  it('brings the resolution down first, then the JPEG step, then the color', () => {
    const firstOf = (test: (choice: PdfCompression) => boolean) => FIT_LADDER.findIndex(test);
    const lowerDpi = firstOf((c) => c.dpi !== null);
    const lowerJpeg = firstOf((c) => c.pictures !== 'lossless' && c.pictures !== 'best');
    const lessColour = firstOf((c) => c.colour !== 'colour');
    expect(lowerDpi).toBeGreaterThan(0);
    expect(lowerDpi).toBeLessThan(lowerJpeg);
    expect(lowerJpeg).toBeLessThan(lessColour);
  });
});

describe('fitting under a size', () => {
  const sizes = [900, 700, 640, 500, 300, 200];
  const measured = (list: number[]) => {
    const asked: number[] = [];
    const measure = async (choice: number) => {
      asked.push(choice);
      return list[choice]!;
    };
    return { asked, measure };
  };
  const ladder = sizes.map((_, i) => i);

  it('takes the first step at or under the target, and tries no further', async () => {
    const { asked, measure } = measured(sizes);
    const fit = await fitUnder(640, ladder, measure);
    expect(fit.found).toEqual({ choice: 2, size: 640 });
    expect(asked).toEqual([0, 1, 2]);
  });

  it('is never above the target when it says it found one', async () => {
    for (let target = 150; target <= 950; target += 7) {
      const fit = await fitUnder(target, ladder, measured(sizes).measure);
      if (fit.found) expect(fit.found.size).toBeLessThanOrEqual(target);
      else expect(Math.min(...sizes)).toBeGreaterThan(target);
    }
  });

  it('says so when nothing gets under, with the smallest there is', async () => {
    const fit = await fitUnder(100, ladder, measured(sizes).measure);
    expect(fit.found).toBeNull();
    expect(fit.smallest).toEqual({ choice: 5, size: 200 });
  });

  it('does not skip a step whose size is out of order', async () => {
    // A JPEG of line art can be larger than the lossless page.
    const bumpy = [500, 800, 400, 450, 100];
    const { asked, measure } = measured(bumpy);
    const fit = await fitUnder(420, [0, 1, 2, 3, 4], measure);
    expect(fit.found).toEqual({ choice: 2, size: 400 });
    expect(asked).toEqual([0, 1, 2]);
    const none = await fitUnder(50, [0, 1, 2, 3, 4], measured(bumpy).measure);
    expect(none.smallest).toEqual({ choice: 4, size: 100 });
  });

  it('has to have something to try', async () => {
    await expect(fitUnder(1, [], async () => 0)).rejects.toThrow(RangeError);
  });
});

describe('choices', () => {
  it('a cap at or above the sharpest picture is no cap, and black and white has no JPEG step', () => {
    expect(normalised({ pictures: 'good', dpi: 200, colour: 'colour' }, 144)).toEqual({
      pictures: 'good',
      dpi: null,
      colour: 'colour',
    });
    expect(normalised({ pictures: 'good', dpi: 100, colour: 'bw' }, 144)).toEqual({
      pictures: 'lossless',
      dpi: 100,
      colour: 'bw',
    });
    expect(isStraight(normalised({ ...STRAIGHT, dpi: 150 }, 144))).toBe(true);
  });

  it('sizes in words never show less than the file is', () => {
    expect(sizeInWords(999)).toBe('999 bytes');
    expect(sizeInWords(1_400)).toBe('1 KB');
    expect(sizeInWords(1_000_001)).toBe('1.1 MB');
    expect(sizeInWords(8_400_000)).toBe('8.4 MB');
    expect(sizeInWords(12_000_001)).toBe('13 MB');
  });

  it('the dpi of a picture on a page is never thought higher than it is', () => {
    expect(leastDpi({ width: 2550, height: 3300 }, { width: 612, height: 792 })).toBe(300);
    // A banner could be drawn along the long side of the page too: the fewer of the two.
    expect(leastDpi({ width: 1275, height: 200 }, { width: 612, height: 792 })).toBeCloseTo(
      115.9,
      1,
    );
    // Turned on its side, it can be drawn along the long side.
    expect(leastDpi({ width: 3300, height: 2550 }, { width: 612, height: 792 })).toBe(300);
  });
});

// ---- Real files, in Node: the lossless choices need no canvas. ----

async function form(pages: number): Promise<Uint8Array> {
  const document = await PDFDocument.create({ updateMetadata: false });
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) {
    const page = document.addPage([612, 792]);
    page.drawText(`Form page ${i}`, { x: 72, y: 700, size: 24, font });
  }
  return document.save({ useObjectStreams: false });
}
const source = (data: Uint8Array, pageIndex: number, pageCount: number): PdfSource => ({
  data,
  pageIndex,
  pageCount,
  pageSize: { width: 612, height: 792 },
  renderScale: 2,
});
/** A filled-in page: lines of writing and a signature in blue ink, on white. */
function filled(): Bitmap {
  const page = new Bitmap(1224, 1584, rgba8(255, 255, 255));
  for (let line = 0; line < 20; line++) {
    page.fill(
      { x: 144, y: 200 + line * 50, width: 700 - (line % 5) * 60, height: 4 },
      rgba8(30, 30, 30),
    );
  }
  // A shaded field, as forms have: pale, and never quite even.
  let seed = 7;
  for (let y = 1100; y < 1300; y++) {
    for (let x = 144; x < 1080; x++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      const v = 228 + ((seed >>> 16) % 20);
      page.fill({ x, y, width: 1, height: 1 }, rgba8(v, v, v));
    }
  }
  for (let x = 0; x < 300; x++) {
    const y = 1400 + Math.round(20 * Math.sin(x / 15));
    page.fill({ x: 700 + x, y, width: 3, height: 4 }, rgba8(10, 30, 160));
  }
  return page;
}
const pictures = (document: PDFDocument): PDFRawStream[] =>
  document.context
    .enumerateIndirectObjects()
    .map(([, object]) => object)
    .filter(
      (object): object is PDFRawStream =>
        object instanceof PDFRawStream && object.dict.get(name('Subtype')) === name('Image'),
    );
const load = (data: Uint8Array) => PDFDocument.load(data, { updateMetadata: false });
const numberAt = (stream: PDFRawStream, key: string) => Number(String(stream.dict.get(name(key))));

describe('writing a PDF smaller', () => {
  it('as it is, it is the file a save wrote before there was a choice, byte for byte', async () => {
    const data = await form(3);
    const before = await writePdf(filled(), source(data, 1, 3));
    const measured = await measurePdf(filled(), source(data, 1, 3), undefined, STRAIGHT);
    expect(measured.size).toBe(before.length);
    expect(await writePdf(filled(), source(data, 1, 3), undefined, STRAIGHT)).toEqual(before);
    expect(measured.highestDpi).toBe(144);
  });

  it('the size measured is the size written, for each lossless choice', async () => {
    const data = await form(2);
    for (const choice of [
      { pictures: 'lossless', dpi: 100, colour: 'colour' },
      { pictures: 'lossless', dpi: null, colour: 'gray' },
      { pictures: 'lossless', dpi: 150, colour: 'bw' },
      { pictures: 'lossless', dpi: 100, colour: 'bw' },
    ] as const) {
      const written = await writePdf(filled(), source(data, 0, 2), undefined, choice);
      const measured = await measurePdf(filled(), source(data, 0, 2), undefined, choice);
      expect(measured.size, choiceKey(choice)).toBe(written.length);
      const document = await load(written);
      expect(document.getPages().map((p) => [p.getWidth(), p.getHeight()])).toEqual([
        [612, 792],
        [612, 792],
      ]);
    }
  });

  it('black and white is one bit a pixel, and keeps the signature in blue ink black', async () => {
    const written = await writePdf(filled(), undefined, undefined, {
      pictures: 'lossless',
      dpi: null,
      colour: 'bw',
    });
    const [image] = pictures(await load(written));
    expect(numberAt(image!, 'BitsPerComponent')).toBe(1);
    expect(String(image!.dict.get(name('ColorSpace')))).toBe('/DeviceGray');
    const rows = inflateSync(image!.getContents());
    const rowBytes = Math.ceil(1224 / 8);
    const isBlack = (x: number, y: number) =>
      ((rows[y * rowBytes + (x >> 3)]! >> (7 - (x & 7))) & 1) === 0;
    // The signature at x 700-1000 near y 1400, and the white beside it.
    let ink = 0;
    for (let x = 700; x < 1000; x++) for (let y = 1375; y < 1430; y++) if (isBlack(x, y)) ink++;
    expect(ink).toBeGreaterThan(900);
    expect(isBlack(100, 100)).toBe(false);
  });

  it('a lower resolution makes the picture smaller, and the page as large as it was', async () => {
    const data = await form(1);
    const written = await writePdf(filled(), source(data, 0, 1), undefined, {
      pictures: 'lossless',
      dpi: 100,
      colour: 'colour',
    });
    const document = await load(written);
    const [image] = pictures(document);
    expect([numberAt(image!, 'Width'), numberAt(image!, 'Height')]).toEqual([850, 1100]);
    expect([document.getPage(0).getWidth(), document.getPage(0).getHeight()]).toEqual([612, 792]);
  });

  it('the pictures of the other pages are made smaller too, and the file says how many', async () => {
    // Page 2 is signed first, then page 1 is open: page 2 is a picture by now.
    const once = await writePdf(filled(), source(await form(3), 1, 3));
    const straight = await measurePdf(filled(), source(once, 0, 3), undefined, STRAIGHT);
    const gray = { pictures: 'lossless', dpi: 100, colour: 'bw' } as const;
    const measured = await measurePdf(filled(), source(once, 0, 3), undefined, gray, false);
    expect(measured.recoded).toBe(1);
    expect(measured.leftAsIs).toBe(0);
    expect(measured.size).toBeLessThan(straight.size);
    const document = await load(await writePdf(filled(), source(once, 0, 3), undefined, gray));
    const all = pictures(document);
    expect(all.map((p) => numberAt(p, 'BitsPerComponent'))).toEqual([1, 1]);
    expect(document.getPageCount()).toBe(3);
  });

  it('progress is told page by page, and the whole file is counted', async () => {
    const seen: [number, number][] = [];
    await writePdf(
      filled(),
      source(await form(4), 2, 4),
      undefined,
      { pictures: 'lossless', dpi: 100, colour: 'gray' },
      (done, total) => seen.push([done, total]),
    );
    expect(seen).toEqual([
      [1, 4],
      [2, 4],
      [3, 4],
      [4, 4],
    ]);
  });

  it('a picture of a kind it does not read is left as it is, and counted', async () => {
    const data = await form(2);
    const document = await load(data);
    // A picture with a palette, which this does not write back.
    const { deflateSync } = await import('node:zlib');
    const { randomBytes } = await import('node:crypto');
    const raw = PDFRawStream.of(
      document.context.obj({
        Type: 'XObject',
        Subtype: 'Image',
        Width: 200,
        Height: 200,
        BitsPerComponent: 8,
        ColorSpace: ['Indexed', 'DeviceRGB', 255, document.context.obj('x'.repeat(768))],
        Filter: 'FlateDecode',
      }),
      deflateSync(randomBytes(40000)),
    );
    const ref = document.context.register(raw);
    document.getPage(1).node.setXObject(name('Pal'), ref);
    const changed = await document.save({ useObjectStreams: false });
    const measured = await measurePdf(filled(), source(changed, 0, 2), undefined, {
      pictures: 'lossless',
      dpi: 100,
      colour: 'gray',
    });
    expect(measured.leftAsIs).toBe(1);
    expect(measured.recoded).toBe(0);
  });

  it('a picture whose bytes unpack to more than it can hold is not unpacked, and stays', async () => {
    const data = await form(2);
    const document = await load(data);
    const { deflateSync } = await import('node:zlib');
    // 100 x 100 RGB is 30,000 bytes; this unpacks to 30 MB.
    const bomb = PDFRawStream.of(
      document.context.obj({
        Type: 'XObject',
        Subtype: 'Image',
        Width: 100,
        Height: 100,
        BitsPerComponent: 8,
        ColorSpace: 'DeviceRGB',
        Filter: 'FlateDecode',
      }),
      deflateSync(Buffer.alloc(30_000_000, 7), { level: 9 }),
    );
    // Over the size that is worth reading again.
    expect(bomb.contents.length).toBeGreaterThan(4096);
    document.getPage(1).node.setXObject(name('Bomb'), document.context.register(bomb));
    const measured = await measurePdf(
      filled(),
      source(await document.save({ useObjectStreams: false }), 0, 2),
      undefined,
      { pictures: 'lossless', dpi: null, colour: 'gray' },
    );
    expect(measured.leftAsIs).toBe(1);
  });

  it('a JPEG choice needs the browser, and says so in Node', async () => {
    await expect(
      writePdf(filled(), undefined, undefined, { pictures: 'good', dpi: null, colour: 'colour' }),
    ).rejects.toMatchObject({ code: 'unsupported' });
  });
});
