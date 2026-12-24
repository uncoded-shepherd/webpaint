import { Bitmap, fromImageData, scaled, toImageData } from '@app/engine';
import { Unzlib } from 'fflate';
import type { PDFContext, PDFObject } from 'pdf-lib';
import { PDFArray, PDFBool, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef } from 'pdf-lib';
import type { Bytes } from './bytes.ts';
import { concatBytes, deflate } from './bytes.ts';
import { CodecError } from './errors.ts';
import { decodeNative, hasNativeCodecs } from './native.ts';
import type { PdfCompression } from './pdfCompression.ts';
import { BW_THRESHOLD, JPEG_QUALITY, isStraight } from './pdfCompression.ts';
import { isWebKit } from './pdfBudget.ts';
import { filterRow, filteredRows, unfilter } from './png.ts';

// Pictures written smaller: fewer dots per inch, JPEG, gray or one bit a pixel. The
// page that was edited is coded the way it was asked; the pictures on the other pages
// are read, coded the same way and put back where that makes them smaller.

const name = (text: string): PDFName => PDFName.of(text);

/** A picture coded for a PDF, before it is a stream. */
export interface CodedPicture {
  readonly width: number;
  readonly height: number;
  readonly filter: 'FlateDecode' | 'DCTDecode';
  readonly gray: boolean;
  readonly bits: 8 | 1;
  /** PNG row filters, as the lossless pages always had. */
  readonly predicted: boolean;
  readonly bytes: Bytes;
}

/** Dots per inch of a picture `pixels` wide, drawn `points` wide. */
export const dpiOf = (pixels: number, points: number): number => (72 * pixels) / points;

/** The picture at no more than `cap` dpi; the same bitmap when it is not above that. */
export function cappedAt(bitmap: Bitmap, dpi: number, cap: number | null): Bitmap {
  if (cap === null || dpi <= cap + 0.5) return bitmap;
  const factor = cap / dpi;
  const width = Math.max(1, Math.round(bitmap.width * factor));
  const height = Math.max(1, Math.round(bitmap.height * factor));
  return scaled(bitmap, { width, height }, 'smooth') ?? bitmap;
}

const grayOf = (r: number, g: number, b: number): number => (77 * r + 150 * g + 29 * b + 128) >> 8;

/** Rows of the straight colors, a strip at a time, so a big page is never copied whole. */
function* strips(
  bitmap: Bitmap,
): Generator<{ top: number; rows: number; data: Uint8ClampedArray<ArrayBuffer> }> {
  const { width, height } = bitmap;
  const rows = Math.max(1, Math.floor(262144 / width));
  for (let top = 0; top < height; top += rows) {
    const count = Math.min(rows, height - top);
    yield {
      top,
      rows: count,
      data: toImageData(bitmap, { x: 0, y: top, width, height: count }).data,
    };
  }
}

/** One gray byte a pixel, with PNG's best row filter in front of each row. */
function* grayRows(bitmap: Bitmap): Generator<Bytes> {
  const { width } = bitmap;
  let above = new Uint8Array(width);
  let row = new Uint8Array(width);
  const tries = [0, 1, 2, 4].map((filter) => ({ filter, bytes: new Uint8Array(width) }));
  for (const { rows, data } of strips(bitmap)) {
    const chunk = new Uint8Array(rows * (width + 1));
    for (let y = 0; y < rows; y++) {
      for (let x = 0, at = y * width * 4; x < width; x++, at += 4) {
        row[x] = grayOf(data[at]!, data[at + 1]!, data[at + 2]!);
      }
      let best = tries[0]!;
      let bestCost = Infinity;
      for (const attempt of tries) {
        const cost = filterRow(attempt.filter, row, above, attempt.bytes, 1, bestCost);
        if (cost < bestCost) [best, bestCost] = [attempt, cost];
      }
      chunk[y * (width + 1)] = best.filter;
      chunk.set(best.bytes, y * (width + 1) + 1);
      [row, above] = [above, row];
    }
    yield chunk;
  }
}

/** One bit a pixel, 1 for white, as DeviceGray reads it. */
function* bwRows(bitmap: Bitmap): Generator<Bytes> {
  const { width } = bitmap;
  const rowBytes = Math.ceil(width / 8);
  for (const { rows, data } of strips(bitmap)) {
    const chunk = new Uint8Array(rows * rowBytes);
    for (let y = 0; y < rows; y++) {
      for (let x = 0, at = y * width * 4; x < width; x++, at += 4) {
        if (grayOf(data[at]!, data[at + 1]!, data[at + 2]!) >= BW_THRESHOLD) {
          chunk[y * rowBytes + (x >> 3)]! |= 0x80 >> (x & 7);
        }
      }
    }
    yield chunk;
  }
}

/** The browser's own JPEG coder, on the straight colors: clear parts go in the soft mask. */
async function jpegOf(bitmap: Bitmap, quality: number, gray: boolean): Promise<Bytes> {
  if (!hasNativeCodecs()) {
    throw new CodecError(
      'unsupported',
      'This browser cannot write JPEG, so the PDF stays as it is.',
    );
  }
  const { width, height } = bitmap;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  if (!context) throw new CodecError('unsupported', 'This browser has no canvas to draw on.');
  for (const { top, rows, data } of strips(bitmap)) {
    for (let at = 0; at < data.length; at += 4) {
      if (gray)
        data[at] = data[at + 1] = data[at + 2] = grayOf(data[at]!, data[at + 1]!, data[at + 2]!);
      data[at + 3] = 255;
    }
    context.putImageData(new ImageData(data, width, rows), 0, top);
  }
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  if (blob.type !== 'image/jpeg') {
    throw new CodecError(
      'unsupported',
      'This browser cannot write JPEG, so the PDF stays as it is.',
    );
  }
  return new Uint8Array(await blob.arrayBuffer());
}

/** Code a picture the way asked. `isGray`: it is gray already, and stays one channel. */
export async function codePicture(
  bitmap: Bitmap,
  { pictures, colour }: PdfCompression,
  isGray = false,
): Promise<CodedPicture> {
  const { width, height } = bitmap;
  if (colour === 'bw') {
    const bytes = concatBytes(await deflate(bwRows(bitmap)));
    return { width, height, filter: 'FlateDecode', gray: true, bits: 1, predicted: false, bytes };
  }
  const gray = isGray || colour === 'gray';
  if (pictures === 'lossless') {
    const bytes = concatBytes(await deflate(gray ? grayRows(bitmap) : filteredRows(bitmap, 3)));
    return { width, height, filter: 'FlateDecode', gray, bits: 8, predicted: true, bytes };
  }
  const bytes = await jpegOf(bitmap, JPEG_QUALITY[pictures], gray);
  // A JPEG of gray pixels is still three channels from the browser; it says RGB.
  return { width, height, filter: 'DCTDecode', gray: false, bits: 8, predicted: false, bytes };
}

/** The entries of an image dictionary that say how its bytes are coded. */
export function codingEntries(context: PDFContext, coded: CodedPicture): PDFDict {
  const { width, height, filter, gray, bits, predicted } = coded;
  const dict = context.obj({
    Type: 'XObject',
    Subtype: 'Image',
    Width: width,
    Height: height,
    BitsPerComponent: bits,
    ColorSpace: gray ? 'DeviceGray' : 'DeviceRGB',
    Filter: filter,
  });
  if (predicted) {
    dict.set(
      name('DecodeParms'),
      context.obj({ Predictor: 15, Colors: gray ? 1 : 3, BitsPerComponent: 8, Columns: width }),
    );
  }
  return dict;
}

/** What the reader will show of a coded picture, for the preview beside the original. */
export async function shownOf(coded: CodedPicture, source: Bitmap): Promise<Bitmap> {
  if (coded.filter === 'DCTDecode') {
    return decodeNative(new Blob([coded.bytes], { type: 'image/jpeg' }));
  }
  if (!coded.gray) return source;
  const { width, height } = source;
  const out = new Uint8ClampedArray(width * height * 4);
  for (const { top, data } of strips(source)) {
    for (let at = 0; at < data.length; at += 4) {
      let g = grayOf(data[at]!, data[at + 1]!, data[at + 2]!);
      if (coded.bits === 1) g = g >= BW_THRESHOLD ? 255 : 0;
      const to = top * width * 4 + at;
      out[to] = out[to + 1] = out[to + 2] = g;
      out[to + 3] = data[at + 3]!;
    }
  }
  return fromImageData({ width, height, data: out });
}

// ---- The pictures on the other pages ----

export interface ShrinkCount {
  /** The sharpest picture in the file, dpi as drawn over its page at most. */
  highestDpi: number;
  /** Pictures that were coded again and put back. */
  recoded: number;
  /** Pictures that would have changed, but are of a kind this does not read. */
  leftAsIs: number;
}

/** Too small to be worth reading again. */
const SMALL_PICTURE_BYTES = 4096;

export function inherited(context: PDFContext, dict: PDFDict, key: string): PDFObject | undefined {
  let node: PDFDict | undefined = dict;
  for (let depth = 0; node && depth < 64; depth++) {
    const value = node.get(name(key));
    if (value !== undefined) return value;
    const parent: PDFObject | undefined = context.lookup(node.get(name('Parent')));
    node = parent instanceof PDFDict ? parent : undefined;
  }
  return undefined;
}

const numberOf = (context: PDFContext, value: PDFObject | undefined): number | null => {
  const found = context.lookup(value);
  return found instanceof PDFNumber ? found.asNumber() : null;
};

function pageSize(context: PDFContext, page: PDFDict): { width: number; height: number } {
  const box = context.lookup(inherited(context, page, 'MediaBox'));
  if (box instanceof PDFArray && box.size() === 4) {
    const [x0, y0, x1, y1] = [0, 1, 2, 3].map((i) => numberOf(context, box.get(i)) ?? 0);
    const width = Math.abs(x1! - x0!);
    const height = Math.abs(y1! - y0!);
    if (width >= 1 && height >= 1) return { width, height };
  }
  return { width: 612, height: 792 };
}

/**
 * The fewest dots per inch the picture can have on its page: drawn over all of it,
 * either way round. Drawn smaller, it has more, so a cap from this never goes under.
 */
export function leastDpi(
  pixels: { width: number; height: number },
  page: { width: number; height: number },
): number {
  const upright = Math.max(dpiOf(pixels.width, page.width), dpiOf(pixels.height, page.height));
  const turned = Math.max(dpiOf(pixels.width, page.height), dpiOf(pixels.height, page.width));
  return Math.min(upright, turned);
}

interface Readable {
  readonly width: number;
  readonly height: number;
  readonly gray: boolean;
  readonly kind: 'jpeg' | 'flate';
  readonly predicted: boolean;
}

/** Whether this picture is one that can be read and written back exactly as it shows. */
function readable(context: PDFContext, dict: PDFDict): Readable | null {
  const width = numberOf(context, dict.get(name('Width')));
  const height = numberOf(context, dict.get(name('Height')));
  if (!width || !height || !Number.isInteger(width) || !Number.isInteger(height)) return null;
  const mask = context.lookup(dict.get(name('ImageMask')));
  if (mask instanceof PDFBool && mask.asBoolean()) return null;
  // A color key or a decode range would mean other colors once written again.
  if (dict.get(name('Decode')) || context.lookup(dict.get(name('Mask'))) instanceof PDFArray) {
    return null;
  }
  const smask = context.lookup(dict.get(name('SMask')));
  if (smask instanceof PDFRawStream && smask.dict.get(name('Matte'))) return null;
  if (numberOf(context, dict.get(name('BitsPerComponent'))) !== 8) return null;

  let filter = context.lookup(dict.get(name('Filter')));
  if (filter instanceof PDFArray && filter.size() === 1) filter = context.lookup(filter.get(0));
  const kind =
    filter === name('DCTDecode') ? 'jpeg' : filter === name('FlateDecode') ? 'flate' : null;
  if (!kind) return null;

  const channels = colourChannels(context, dict.get(name('ColorSpace')));
  if (channels === null) return null;
  let predicted = false;
  if (kind === 'flate') {
    const parms = context.lookup(dict.get(name('DecodeParms')));
    if (parms instanceof PDFDict) {
      const predictor = numberOf(context, parms.get(name('Predictor'))) ?? 1;
      const colors = numberOf(context, parms.get(name('Colors'))) ?? 1;
      const bits = numberOf(context, parms.get(name('BitsPerComponent'))) ?? 8;
      const columns = numberOf(context, parms.get(name('Columns'))) ?? 1;
      if (predictor >= 10 && predictor <= 15) {
        if (colors !== channels || bits !== 8 || columns !== width) return null;
        predicted = true;
      } else if (predictor !== 1) return null;
    } else if (parms) return null;
  } else if (dict.get(name('DecodeParms'))) return null;
  return { width, height, gray: channels === 1, kind, predicted };
}

/** 3 for RGB, 1 for gray, `null` for anything that would need converting. */
function colourChannels(context: PDFContext, space: PDFObject | undefined): 1 | 3 | null {
  const found = context.lookup(space);
  if (found === name('DeviceRGB') || found === name('CalRGB')) return 3;
  if (found === name('DeviceGray') || found === name('CalGray')) return 1;
  if (found instanceof PDFArray && found.size() === 2) {
    const kind = context.lookup(found.get(0));
    if (kind === name('CalRGB')) return 3;
    if (kind === name('CalGray')) return 1;
    const profile = context.lookup(found.get(1));
    if (kind === name('ICCBased') && profile instanceof PDFRawStream) {
      const n = numberOf(context, profile.dict.get(name('N')));
      return n === 3 ? 3 : n === 1 ? 1 : null;
    }
  }
  return null;
}

/** Inflate, but never past what the picture can need: a bomb ends here. */
function inflateCapped(data: Uint8Array, cap: number): Uint8Array | null {
  const parts: Uint8Array[] = [];
  let total = 0;
  let isOver = false;
  const inflater = new Unzlib((chunk) => {
    total += chunk.length;
    if (total > cap) isOver = true;
    else parts.push(chunk);
  });
  try {
    for (let at = 0; at < data.length && !isOver; at += 65536) {
      inflater.push(data.subarray(at, at + 65536), at + 65536 >= data.length);
    }
  } catch {
    return null;
  }
  return isOver ? null : concatBytes(parts);
}

async function readPicture(stream: PDFRawStream, how: Readable): Promise<Bitmap | null> {
  const { width, height, gray, kind, predicted } = how;
  if (kind === 'jpeg') {
    try {
      const bitmap = await decodeNative(
        new Blob([stream.contents as Bytes], { type: 'image/jpeg' }),
      );
      return bitmap.width === width && bitmap.height === height ? bitmap : null;
    } catch {
      return null;
    }
  }
  const channels = gray ? 1 : 3;
  const rowBytes = width * channels;
  const expected = height * (rowBytes + (predicted ? 1 : 0));
  const raw = inflateCapped(stream.contents, expected);
  if (!raw || raw.length < expected) return null;
  const out = new Uint8ClampedArray(width * height * 4);
  let above: Uint8Array = new Uint8Array(rowBytes);
  for (let y = 0; y < height; y++) {
    let row: Uint8Array;
    if (predicted) {
      const start = y * (rowBytes + 1);
      const filter = raw[start]!;
      row = raw.slice(start + 1, start + 1 + rowBytes);
      if (filter > 4) return null;
      unfilter(filter, row, above, channels);
      above = row;
    } else row = raw.subarray(y * rowBytes, (y + 1) * rowBytes);
    for (let x = 0, to = y * width * 4; x < width; x++, to += 4) {
      const from = x * channels;
      out[to] = row[from]!;
      out[to + 1] = row[from + (gray ? 0 : 1)]!;
      out[to + 2] = row[from + (gray ? 0 : 2)]!;
      out[to + 3] = 255;
    }
  }
  return fromImageData({ width, height, data: out });
}

/** Kept from the old dictionary: what it is drawn with, not how its bytes are coded. */
const KEPT_ENTRIES = [
  'SMask',
  'Mask',
  'Interpolate',
  'Intent',
  'OC',
  'StructParent',
  'Metadata',
  'Name',
];

/** Pictures a phone browser can make a canvas for; above this they are left as they are. */
const mostRecodedPixels = (): number =>
  isWebKit(navigator.userAgent) ? 4096 * 4096 : Bitmap.maximumPixelCount;

/**
 * Every picture on every page but the skipped ones, coded again the way asked and put
 * back where it comes out smaller, or where a change of color was asked for. One picture
 * is in memory at a time. Without a compression it only counts the dpi.
 */
export async function shrinkPictures(
  context: PDFContext,
  pages: readonly PDFDict[],
  skip: ReadonlySet<PDFObject>,
  compression: PdfCompression | undefined,
  report: (done: number) => Promise<void> | void,
): Promise<ShrinkCount> {
  const count: ShrinkCount = { highestDpi: 0, recoded: 0, leftAsIs: 0 };
  const seen = new Set<PDFObject>(skip);
  const changes = compression && !isStraight(compression);
  for (const [index, page] of pages.entries()) {
    const size = pageSize(context, page);
    const pictures: PDFRef[] = [];
    collect(context, context.lookup(inherited(context, page, 'Resources')), pictures, seen, 0);
    for (const ref of pictures) {
      const stream = context.lookup(ref);
      if (!(stream instanceof PDFRawStream)) continue;
      const how = readable(context, stream.dict);
      const width = numberOf(context, stream.dict.get(name('Width'))) ?? 0;
      const height = numberOf(context, stream.dict.get(name('Height'))) ?? 0;
      const dpi = leastDpi({ width, height }, size);
      if (how) count.highestDpi = Math.max(count.highestDpi, dpi);
      if (!changes || stream.contents.length < SMALL_PICTURE_BYTES) continue;
      const recolours =
        compression.colour === 'bw' || (compression.colour === 'gray' && !how?.gray);
      const lowers = compression.dpi !== null && dpi > compression.dpi + 0.5;
      // A JPEG stays a JPEG of its own quality unless it gets smaller in some way.
      const recodes = compression.pictures !== 'lossless' || how?.kind === 'flate';
      if (!recolours && !lowers && !recodes) continue;
      if (!how || width * height > mostRecodedPixels()) {
        count.leftAsIs++;
        continue;
      }
      const read = await readPicture(stream, how);
      if (!read) {
        count.leftAsIs++;
        continue;
      }
      const smaller = cappedAt(read, dpi, compression.dpi);
      // A JPEG asked to stay lossless is not made into a far larger lossless picture.
      const asked: PdfCompression =
        how.kind === 'jpeg' && compression.pictures === 'lossless' && compression.colour !== 'bw'
          ? { ...compression, pictures: 'best' }
          : compression;
      const coded = await codePicture(smaller, asked, how.gray);
      if (coded.bytes.length >= stream.contents.length && !recolours) continue;
      const dict = codingEntries(context, coded);
      if (!coded.gray && !how.gray && compression.colour === 'colour') {
        // Its own color space, which may carry a profile, still describes these values.
        const space = stream.dict.get(name('ColorSpace'));
        if (space) dict.set(name('ColorSpace'), space);
      }
      for (const key of KEPT_ENTRIES) {
        const value = stream.dict.get(name(key));
        if (value !== undefined) dict.set(name(key), value);
      }
      context.assign(ref, PDFRawStream.of(dict, coded.bytes));
      count.recoded++;
    }
    await report(index + 1);
  }
  return count;
}

/** The pictures a page draws, in its forms too, each once. */
function collect(
  context: PDFContext,
  resources: PDFObject | undefined,
  into: PDFRef[],
  seen: Set<PDFObject>,
  depth: number,
): void {
  if (!(resources instanceof PDFDict) || depth > 16) return;
  const objects = context.lookup(resources.get(name('XObject')));
  if (!(objects instanceof PDFDict)) return;
  for (const value of objects.values()) {
    if (!(value instanceof PDFRef) || seen.has(value)) continue;
    seen.add(value);
    const stream = context.lookup(value);
    if (!(stream instanceof PDFRawStream)) continue;
    const kind = stream.dict.get(name('Subtype'));
    if (kind === name('Image')) into.push(value);
    else if (kind === name('Form')) {
      collect(context, context.lookup(stream.dict.get(name('Resources'))), into, seen, depth + 1);
    }
  }
}
