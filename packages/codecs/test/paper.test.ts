import { inflateSync } from 'node:zlib';
import { Bitmap, rgba8 } from '@app/engine';
import type { PDFNumber } from 'pdf-lib';
import { PDFArray, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import type { PdfPaper } from '../src/paper.ts';
import { layOnPaper } from '../src/paper.ts';
import { writePdf } from '../src/pdf.ts';

const LETTER: PdfPaper = { width: 612, height: 792, margin: 0, fits: true, pixelsPerPoint: 2 };
const name = (text: string) => PDFName.of(text);

/** The boxes, the drawing and the picture of a page, read out of the file. */
async function readPage(data: Uint8Array, index = 0) {
  const document = await PDFDocument.load(data, { updateMetadata: false });
  const page = document.getPage(index);
  const { width, height } = page.getMediaBox();
  const found = page.node.lookup(name('Contents'));
  const contents = (found instanceof PDFArray ? found.lookup(0) : found) as PDFRawStream;
  const image = document.context
    .enumerateIndirectObjects()
    .map(([, object]) => object)
    .find(
      (object): object is PDFRawStream =>
        object instanceof PDFRawStream && object.dict.has(name('SMask')),
    );
  const mask = image?.dict.lookup(name('SMask')) as PDFRawStream | undefined;
  return {
    media: [width, height],
    crop: Object.values(page.getCropBox()),
    drawing: Buffer.from(contents.getContents()).toString('latin1'),
    image: image && [
      (image.dict.get(name('Width')) as PDFNumber).asNumber(),
      (image.dict.get(name('Height')) as PDFNumber).asNumber(),
    ],
    alpha: mask && [...inflateSync(mask.getContents())],
  };
}

describe('a picture on paper', () => {
  it('fits whole, in proportion and in the middle', () => {
    expect(layOnPaper({ width: 1000, height: 500 }, { ...LETTER, margin: 36 })).toEqual({
      part: { x: 0, y: 0, width: 1000, height: 500 },
      box: { x: 36, y: 261, width: 540, height: 270 },
    });
    expect(layOnPaper({ width: 10, height: 1000 }, LETTER).box).toEqual({
      x: 302.04,
      y: 0,
      width: 7.92,
      height: 792,
    });
  });

  it('at its own size it is not scaled, and loses only the edges that do not fit', () => {
    const own = { ...LETTER, fits: false };
    expect(layOnPaper({ width: 200, height: 100 }, own)).toEqual({
      part: { x: 0, y: 0, width: 200, height: 100 },
      box: { x: 256, y: 371, width: 100, height: 50 },
    });
    expect(layOnPaper({ width: 1424, height: 100 }, { ...own, margin: 6 })).toEqual({
      part: { x: 112, y: 0, width: 1200, height: 100 },
      box: { x: 6, y: 371, width: 600, height: 50 },
    });
  });

  it('writes the sheet as the page, and every pixel of the picture', async () => {
    const pixels = new Bitmap(300, 200, rgba8(9, 9, 9, 128));
    const a4 = { ...LETTER, width: 595.2756, height: 841.8898 };
    const page = await readPage(await writePdf(pixels, undefined, a4));
    expect(page.media).toEqual([595.2756, 841.8898]);
    expect(page.crop).toEqual([0, 0, 595.2756, 841.8898]);
    expect(page.image).toEqual([300, 200]);
    expect(page.drawing).toBe('q 595.2756 0 0 396.8504 0 222.5197 cm /Art Do Q\n');
  });

  it('what is cut off is not in the file', async () => {
    const pixels = new Bitmap(20, 2, rgba8(9, 9, 9, 128));
    const tiny = { ...LETTER, width: 4, height: 4, fits: false };
    const page = await readPage(await writePdf(pixels, undefined, tiny));
    expect(page.image).toEqual([8, 2]);
  });

  it('clear parts stay clear', async () => {
    const pixels = new Bitmap(3, 1, rgba8(9, 9, 9));
    pixels.setPixel(0, 0, rgba8(0, 0, 0, 0));
    pixels.setPixel(1, 0, rgba8(50, 0, 0, 100));
    expect((await readPage(await writePdf(pixels))).alpha).toEqual([0, 100, 255]);
  });

  it('changes only the page that is put back into a PDF', async () => {
    const document = await PDFDocument.create();
    for (const side of [100, 200, 300]) document.addPage([side, side]).drawText(String(side));
    const data = await document.save({ useObjectStreams: false });
    const source = {
      data,
      pageIndex: 1,
      pageCount: 3,
      pageSize: { width: 200, height: 200 },
      renderScale: 2,
    };
    const written = await writePdf(new Bitmap(400, 400), source, LETTER);
    expect((await readPage(written, 1)).media).toEqual([612, 792]);
    for (const other of [0, 2]) {
      expect(await readPage(written, other)).toEqual(await readPage(data, other));
    }
  });
});
