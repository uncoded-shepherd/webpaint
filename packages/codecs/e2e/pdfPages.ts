import { inflateSync } from 'node:zlib';
import { PDFArray, PDFDocument, PDFName, PDFRawStream, PDFRef } from 'pdf-lib';

/**
 * PDFs for the app's tests of documents of pages, made and read with pdf-lib and not
 * with the app's own code, so the two check each other. Kept with the codecs, whose
 * dependency pdf-lib is.
 */

export interface PageOf {
  /** In points. */
  readonly width: number;
  readonly height: number;
  /** The color the page is filled with, each of 0 to 1. */
  readonly rgb: readonly [number, number, number];
}

/** A file with the pages, each filled with its color and marked with its number. */
export async function pdfOf(pages: readonly PageOf[]): Promise<{
  readonly bytes: Buffer;
  /** What each page draws with, as it is in the file. */
  readonly contents: readonly string[];
}> {
  const document = await PDFDocument.create({ updateMetadata: false });
  const { context } = document;
  const contents = pages.map(({ width, height, rgb }, index) => {
    const text = `% page-${index + 1}\nq ${rgb.join(' ')} rg 0 0 ${width} ${height} re f Q\n`;
    const page = document.addPage([width, height]);
    page.node.set(PDFName.of('Contents'), context.register(context.stream(text)));
    return text;
  });
  const bytes = await document.save({ useObjectStreams: false });
  return { bytes: Buffer.from(bytes), contents };
}

export interface PageRead {
  readonly width: number;
  readonly height: number;
  /** A quarter turn is 90. */
  readonly rotation: number;
  /** What the page draws with, every stream of it one after the other, unpacked. */
  readonly contents: string;
  /** What the page draws with, as it is in the file. */
  readonly raw: string;
}

/** Every page of a file, in order. */
export async function pagesOf(bytes: Uint8Array): Promise<readonly PageRead[]> {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  return document.getPages().map((page) => {
    const value = page.node.get(PDFName.of('Contents'));
    const streams =
      value instanceof PDFArray
        ? value.asArray()
        : value instanceof PDFRef || value !== undefined
          ? [value]
          : [];
    const raw: string[] = [];
    const contents: string[] = [];
    for (const item of streams) {
      const stream = item instanceof PDFRef ? document.context.lookup(item) : item;
      if (!(stream instanceof PDFRawStream)) continue;
      const data = Buffer.from(stream.contents);
      raw.push(data.toString('latin1'));
      const isPacked = stream.dict.get(PDFName.of('Filter')) === PDFName.of('FlateDecode');
      contents.push((isPacked ? inflateSync(data) : data).toString('latin1'));
    }
    const { width, height } = page.getSize();
    return {
      width,
      height,
      rotation: page.getRotation().angle,
      contents: contents.join('\n'),
      raw: raw.join('\n'),
    };
  });
}
