import type { Bitmap, PaintColour } from '@app/engine';
import { fromImageData } from '@app/engine';
import type { Bytes } from './bytes.ts';
import { ByteReader } from './bytes.ts';
import { flattened } from './flatten.ts';
import { requireSize, unreadable, unsupported } from './limits.ts';

interface DibHeader {
  readonly headerSize: number;
  readonly width: number;
  readonly height: number;
  readonly topDown: boolean;
  readonly bits: number;
  readonly compression: number;
  readonly coloursUsed: number;
}

const RGB = 0;
const RLE8 = 1;
const RLE4 = 2;
const BITFIELDS = 3;
const ALPHABITFIELDS = 6;

function readDibHeader(file: ByteReader, at: number): DibHeader {
  const headerSize = file.u32(at);
  if (headerSize === 12) {
    const [width, height, bits] = [file.u16(at + 4), file.u16(at + 6), file.u16(at + 10)];
    return { headerSize, width, height, topDown: false, bits, compression: RGB, coloursUsed: 0 };
  }
  if (headerSize < 40 || headerSize > 1024) throw unreadable('The BMP header is damaged.');
  const height = file.i32(at + 8);
  return {
    headerSize,
    width: file.i32(at + 4),
    height: Math.abs(height),
    topDown: height < 0,
    bits: file.u16(at + 14),
    compression: file.u32(at + 16),
    coloursUsed: file.u32(at + 32),
  };
}

/** Turns the bits under a mask into 0-255. */
function field(mask: number): (value: number) => number {
  if (mask === 0) return () => 0;
  const shift = 31 - Math.clz32(mask & -mask);
  const max = mask >>> shift;
  return (value) => (((value & mask) >>> shift) * 255) / max;
}

/**
 * The picture inside a BMP, and inside most entries of an ICO. An icon's header
 * claims twice the height, because a one-bit mask follows the pixels.
 */
export function decodeDib(
  file: ByteReader,
  at: number,
  options: { readonly pixelsAt?: number; readonly icon?: boolean } = {},
): Bitmap {
  const { icon = false } = options;
  const dib = readDibHeader(file, at);
  const { width, bits, compression, headerSize, topDown } = dib;
  const height = icon ? Math.floor(dib.height / 2) : dib.height;
  requireSize(width, height);
  if (![1, 4, 8, 16, 24, 32].includes(bits)) throw unreadable('The BMP header is damaged.');
  if (![RGB, RLE8, RLE4, BITFIELDS, ALPHABITFIELDS].includes(compression)) {
    throw unsupported('This kind of compressed BMP image cannot be opened.');
  }
  if ((compression === RLE8 && bits !== 8) || (compression === RLE4 && bits !== 4)) {
    throw unreadable('The BMP header is damaged.');
  }

  let next = at + headerSize;
  const packed = bits === 16 || bits === 32;
  let masks =
    bits === 16 ? [0x7c00, 0x3e0, 0x1f, 0] : [0xff0000, 0xff00, 0xff, icon ? 0xff000000 : 0];
  if (packed && (compression === BITFIELDS || compression === ALPHABITFIELDS)) {
    // Later headers hold the masks themselves; the plain one is followed by them.
    const inHeader = headerSize >= 52;
    const from = inHeader ? at + 40 : next;
    const hasAlpha = inHeader ? headerSize >= 56 : compression === ALPHABITFIELDS;
    masks = [0, 1, 2, 3].map((i) => (i < 3 || hasAlpha ? file.u32(from + i * 4) : 0));
    if (!inHeader) next += hasAlpha ? 16 : 12;
  }

  const entry = headerSize === 12 ? 3 : 4;
  const colours = bits <= 8 ? Math.min(dib.coloursUsed || 1 << bits, 1 << bits) : 0;
  const table = file.slice(next, colours * entry);
  const pixelsAt = options.pixelsAt ?? next + colours * entry;

  const out = (): Uint8ClampedArray => new Uint8ClampedArray(width * height * 4);
  const putIndex = (rgba: Uint8ClampedArray, to: number, index: number): void => {
    // An index past the table is black, as everything else that reads BMP shows it.
    const from = index * entry;
    if (index < colours) {
      rgba[to] = table[from + 2]!;
      rgba[to + 1] = table[from + 1]!;
      rgba[to + 2] = table[from]!;
    }
    rgba[to + 3] = 255;
  };
  const lineOf = (row: number): number => (topDown ? row : height - 1 - row);

  if (compression === RLE8 || compression === RLE4) {
    const rgba = out();
    // Skipped pixels take the first color.
    for (let to = 0; to < rgba.length; to += 4) putIndex(rgba, to, 0);
    decodeRle(file, pixelsAt, width, height, compression === RLE4, (x, row, index) => {
      putIndex(rgba, (lineOf(row) * width + x) * 4, index);
    });
    return fromImageData({ width, height, data: rgba });
  }

  const stride = Math.ceil((width * bits) / 32) * 4;
  // Checked in full before there is a canvas to fill.
  const pixels = file.slice(pixelsAt, stride * height);
  const rgba = out();
  const [red, green, blue, alpha] = masks.map(field) as [
    ReturnType<typeof field>,
    ReturnType<typeof field>,
    ReturnType<typeof field>,
    ReturnType<typeof field>,
  ];
  const alphaMask = masks[3]!;
  let sawAlpha = false;
  const view = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  for (let row = 0; row < height; row++) {
    const start = row * stride;
    let to = lineOf(row) * width * 4;
    for (let x = 0; x < width; x++, to += 4) {
      if (bits <= 8) {
        const bit = x * bits;
        const index = (pixels[start + (bit >> 3)]! >> (8 - bits - (bit & 7))) & ((1 << bits) - 1);
        putIndex(rgba, to, index);
      } else if (bits === 24) {
        const from = start + x * 3;
        rgba[to] = pixels[from + 2]!;
        rgba[to + 1] = pixels[from + 1]!;
        rgba[to + 2] = pixels[from]!;
        rgba[to + 3] = 255;
      } else {
        const value =
          bits === 16 ? view.getUint16(start + x * 2, true) : view.getUint32(start + x * 4, true);
        rgba[to] = red(value);
        rgba[to + 1] = green(value);
        rgba[to + 2] = blue(value);
        const a = alphaMask ? alpha(value) : 255;
        rgba[to + 3] = a;
        sawAlpha ||= a > 0;
      }
    }
  }
  // A 32-bit file whose alpha is zero everywhere never meant to be invisible.
  if (packed && alphaMask && !sawAlpha) {
    for (let to = 3; to < rgba.length; to += 4) rgba[to] = 255;
  }
  if (icon && !(bits === 32 && sawAlpha)) {
    const maskStride = Math.ceil(width / 32) * 4;
    const mask = file.slice(pixelsAt + stride * height, maskStride * height);
    for (let row = 0; row < height; row++) {
      for (let x = 0; x < width; x++) {
        if ((mask[row * maskStride + (x >> 3)]! >> (7 - (x & 7))) & 1) {
          rgba[(lineOf(row) * width + x) * 4 + 3] = 0;
        }
      }
    }
  }
  return fromImageData({ width, height, data: rgba });
}

function decodeRle(
  file: ByteReader,
  at: number,
  width: number,
  height: number,
  nibbles: boolean,
  put: (x: number, row: number, index: number) => void,
): void {
  let [x, row] = [0, 0];
  const paint = (index: number): void => {
    if (x < width && row < height) put(x, row, index);
    x++;
  };
  while (row < height) {
    const count = file.u8(at);
    const value = file.u8(at + 1);
    at += 2;
    if (count > 0) {
      for (let i = 0; i < count; i++) paint(!nibbles ? value : i % 2 ? value & 15 : value >> 4);
    } else if (value === 0) {
      x = 0;
      row++;
    } else if (value === 1) return;
    else if (value === 2) {
      x += file.u8(at);
      row += file.u8(at + 1);
      at += 2;
    } else {
      const bytes = nibbles ? Math.ceil(value / 2) : value;
      const run = file.slice(at, bytes);
      for (let i = 0; i < value; i++) {
        paint(!nibbles ? run[i]! : i % 2 ? run[i >> 1]! & 15 : run[i >> 1]! >> 4);
      }
      at += bytes + (bytes % 2);
    }
  }
}

export function decodeBmp(bytes: Uint8Array): Bitmap {
  const file = new ByteReader(bytes, true);
  if (file.u16(0) !== 0x4d42) throw unreadable('This is not a BMP image.');
  return decodeDib(file, 14, { pixelsAt: file.u32(10) });
}

/** 24-bit, no compression: the one kind of BMP that everything opens. */
export function encodeBmp(bitmap: Bitmap, matte: PaintColour): Bytes {
  const flat = flattened(bitmap, matte);
  const { width, height, data } = flat;
  const stride = Math.ceil((width * 3) / 4) * 4;
  const out = new Uint8Array(54 + stride * height);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0x4d42, true);
  view.setUint32(2, out.length, true);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  view.setUint32(34, stride * height, true);
  // 72 dots per inch, one point per pixel.
  view.setInt32(38, 2835, true);
  view.setInt32(42, 2835, true);
  for (let y = 0; y < height; y++) {
    let to = 54 + (height - 1 - y) * stride;
    let from = y * width * 4;
    for (let x = 0; x < width; x++, from += 4, to += 3) {
      out[to] = data[from + 2]!;
      out[to + 1] = data[from + 1]!;
      out[to + 2] = data[from]!;
    }
  }
  return out;
}
