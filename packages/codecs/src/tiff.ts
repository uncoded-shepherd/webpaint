import { Bitmap, fromImageData, toImageData } from '@app/engine';
import { unzlibSync } from 'fflate';
import type { Bytes } from './bytes.ts';
import { ByteReader, concatBytes, deflate } from './bytes.ts';
import { decodeFax } from './fax.ts';
import { DEFLATE_RATIO, requireSize, unreadable, unsupported } from './limits.ts';
import { decodeLzw, decodePackBits } from './lzw.ts';

const TAG = {
  width: 256,
  height: 257,
  bits: 258,
  compression: 259,
  photometric: 262,
  fillOrder: 266,
  offsets: 273,
  samples: 277,
  rowsPerStrip: 278,
  byteCounts: 279,
  planar: 284,
  faxOptions: 292,
  predictor: 317,
  palette: 320,
  tileWidth: 322,
  tileHeight: 323,
  tileOffsets: 324,
  tileByteCounts: 325,
  extraSamples: 338,
  sampleFormat: 339,
} as const;

/** The most one compressed byte can turn into, by compression number. */
const RATIO: Readonly<Record<number, number>> = {
  1: 1,
  5: 2800,
  8: DEFLATE_RATIO,
  32773: 64,
  32946: DEFLATE_RATIO,
};
/** The longest list in a directory. Far more strips or tiles than any real picture has. */
const MAXIMUM_VALUES = 1 << 20;
const TYPE_SIZE: Readonly<Record<number, number>> = { 1: 1, 3: 2, 4: 4 };

type Tags = (tag: number, fallback?: readonly number[]) => readonly number[];

/**
 * The first directory only. Later pages, and directories inside directories, are
 * never followed, so a file whose directories loop or nest cannot trap the reader.
 */
function readDirectory(file: ByteReader): Tags {
  const at = file.u32(4);
  const count = file.u16(at);
  const entries = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const entry = at + 2 + i * 12;
    entries.set(file.u16(entry), entry);
  }
  return (tag, fallback) => {
    const entry = entries.get(tag);
    if (entry === undefined) {
      if (fallback) return fallback;
      throw unreadable('The TIFF image is damaged.');
    }
    const type = file.u16(entry + 2);
    const length = file.u32(entry + 4);
    const size = TYPE_SIZE[type];
    if (!size || length === 0 || length > MAXIMUM_VALUES)
      throw unreadable('The TIFF image is damaged.');
    const from = length * size <= 4 ? entry + 8 : file.u32(entry + 8);
    // Checked against the file before the list is built.
    file.slice(from, length * size);
    const read = size === 1 ? 'u8' : size === 2 ? 'u16' : 'u32';
    return Array.from({ length }, (_, i) => file[read](from + i * size));
  };
}

/** One rectangle of the picture as it is stored: a strip, or a tile. */
interface Block {
  readonly x: number;
  readonly y: number;
  readonly plane: number;
  readonly bytes: Uint8Array;
}

/** The first page of a TIFF: gray, palette, RGB or CMYK, 1 to 16 bits, in strips or tiles. */
export function decodeTiff(bytes: Uint8Array): Bitmap {
  const little = bytes[0] === 0x49;
  const file = new ByteReader(bytes, little);
  const mark = file.u16(2);
  if ((!little && bytes[0] !== 0x4d) || bytes[1] !== bytes[0] || (mark !== 42 && mark !== 43)) {
    throw unreadable('This is not a TIFF image.');
  }
  if (mark === 43) throw unsupported('BigTIFF images cannot be opened.');

  const tags = readDirectory(file);
  const one = (tag: number, fallback?: number): number =>
    tags(tag, fallback === undefined ? undefined : [fallback])[0]!;

  const [width, height] = [one(TAG.width), one(TAG.height)];
  requireSize(width, height);

  const compression = one(TAG.compression, 1);
  const fax = compression === 2 || compression === 3 || compression === 4;
  if (!fax && !RATIO[compression]) {
    throw unsupported(
      compression === 6 || compression === 7
        ? 'TIFF images with JPEG compression cannot be opened. Convert it to PNG first.'
        : 'This TIFF image uses a compression that cannot be opened. Convert it to PNG first.',
    );
  }
  const samples = one(TAG.samples, 1);
  const depths = tags(TAG.bits, [1]);
  const depth = depths[0]!;
  const photometric = one(TAG.photometric, samples >= 3 ? 2 : 0);
  const inks = photometric === 5 ? 4 : photometric === 2 ? 3 : 1;
  if (
    samples < inks ||
    samples > 8 ||
    ![0, 1, 2, 3, 5].includes(photometric) ||
    ![1, 2, 4, 8, 16].includes(depth) ||
    depths.some((other) => other !== depth) ||
    tags(TAG.sampleFormat, [1]).some((format) => format !== 1) ||
    (fax && (samples !== 1 || depth !== 1))
  ) {
    throw unsupported('This kind of TIFF image cannot be opened. Convert it to PNG first.');
  }
  const planar = one(TAG.planar, 1) === 2 && samples > 1;
  const predictor = one(TAG.predictor, 1);
  if (predictor > 2 || (predictor === 2 && depth < 8)) {
    throw unsupported('This kind of TIFF image cannot be opened. Convert it to PNG first.');
  }

  const tiled = tags(TAG.tileOffsets, []).length > 0;
  const blockWidth = tiled ? one(TAG.tileWidth) : width;
  const blockHeight = tiled
    ? one(TAG.tileHeight)
    : Math.min(height, one(TAG.rowsPerStrip, height) || height);
  requireSize(blockWidth, blockHeight);
  const across = Math.ceil(width / blockWidth);
  const down = Math.ceil(height / blockHeight);
  // Tiles stick out past the edges. Past this, a small file is asking for endless work.
  if (across * blockWidth * down * blockHeight > 2 * Bitmap.maximumPixelCount) {
    throw unreadable('The TIFF image is damaged.');
  }
  const planes = planar ? samples : 1;
  const blocks = across * down * planes;
  const offsets = tags(tiled ? TAG.tileOffsets : TAG.offsets);
  const perRow = planar ? 1 : samples;
  const rowBytes = Math.ceil((blockWidth * perRow * depth) / 8);
  const counts = tags(
    tiled ? TAG.tileByteCounts : TAG.byteCounts,
    // Some old writers leave this out when there is a single uncompressed strip.
    blocks === 1 ? [Math.min(rowBytes * blockHeight, bytes.length - offsets[0]!)] : undefined,
  );
  if (offsets.length < blocks || counts.length < blocks) {
    throw unreadable('The TIFF image is incomplete.');
  }
  // Blocks may not share their bytes: thousands of them pointing at one large area
  // would read it again and again.
  if (counts.slice(0, blocks).reduce((n, count) => n + count, 0) > 2 * bytes.length) {
    throw unreadable('The TIFF image is damaged.');
  }
  const reversed = one(TAG.fillOrder, 1) === 2;

  const block = (index: number): Block => {
    const plane = Math.floor(index / (across * down));
    const place = index % (across * down);
    const x = (place % across) * blockWidth;
    const y = Math.floor(place / across) * blockHeight;
    // The last strip is only as tall as what is left; a tile is always whole.
    const rows = tiled ? blockHeight : Math.min(blockHeight, height - y);
    let packed = file.slice(offsets[index]!, counts[index]!);
    if (reversed) packed = packed.map(reverseBits);
    const wanted = rowBytes * rows;
    if (fax) {
      const twoDimensional = compression === 3 && (one(TAG.faxOptions, 0) & 1) === 1;
      const data = decodeFax(packed, blockWidth, rows, { compression, twoDimensional });
      return { x, y, plane, bytes: data };
    }
    if (packed.length * RATIO[compression]! < wanted) {
      throw unreadable('The TIFF image is incomplete.');
    }
    let data = packed;
    if (compression !== 1) {
      const out = new Uint8Array(wanted);
      const got =
        compression === 5
          ? decodeLzw(packed, out)
          : compression === 32773
            ? decodePackBits(packed, out)
            : inflated(packed, out);
      if (got < wanted) throw unreadable('The TIFF image is incomplete.');
      data = out;
    }
    if (predictor === 2) data = undoPredictor(data, rows);
    return { x, y, plane, bytes: data };
  };

  const undoPredictor = (data: Uint8Array, rows: number): Uint8Array => {
    const out = compression === 1 ? data.slice() : data;
    for (let row = 0; row < rows; row++) {
      const start = row * rowBytes;
      if (depth === 8) {
        for (let i = start + perRow; i < start + rowBytes; i++) out[i]! += out[i - perRow]!;
        continue;
      }
      const [high, low] = little ? [1, 0] : [0, 1];
      for (let i = start + perRow * 2; i + 1 < start + rowBytes; i += 2) {
        const before = i - perRow * 2;
        const sum =
          ((out[i + high]! + out[before + high]!) << 8) + out[i + low]! + out[before + low]!;
        out[i + high] = sum >> 8;
        out[i + low] = sum;
      }
    }
    return out;
  };

  // Every sample is brought to 8 bits first, then colors are worked out per pixel.
  const extra = tags(TAG.extraSamples, [])[0] ?? 0;
  const hasAlpha = samples > inks && (extra === 1 || extra === 2);
  const wantedSamples = inks + (hasAlpha ? 1 : 0);
  const palette = photometric === 3 ? tags(TAG.palette) : null;
  if (palette && (depth > 8 || palette.length < 3 << depth)) {
    throw unreadable('The TIFF image has no palette.');
  }
  // Refuse a hopeless file before making room for the picture.
  const first = block(0);
  const rgba = new Uint8ClampedArray(width * height * 4);
  if (!hasAlpha) for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  // CMYK needs all four inks at once; the fourth waits in its own plane.
  const key = photometric === 5 ? new Uint8Array(width * height) : null;
  const max = (1 << Math.min(depth, 8)) - 1;

  for (let index = 0; index < blocks; index++) {
    const { x, y, plane, bytes: data } = index === 0 ? first : block(index);
    const rows = Math.min(blockHeight, height - y);
    const columns = Math.min(blockWidth, width - x);
    for (let s = 0; s < perRow; s++) {
      const sample = planar ? plane : s;
      if (sample >= wantedSamples) continue;
      const channel = sample < inks ? sample : 3;
      const isAlpha = sample === inks;
      for (let row = 0; row < rows; row++) {
        let to = (y + row) * width + x;
        for (let column = 0; column < columns; column++, to++) {
          const bit = (column * perRow + s) * depth;
          const from = row * rowBytes + (bit >> 3);
          const value =
            depth === 8
              ? data[from]!
              : depth === 16
                ? data[from + (little ? 1 : 0)]!
                : (data[from]! >> (8 - depth - (bit & 7))) & max;
          if (isAlpha || inks === 3) {
            rgba[to * 4 + channel] = depth < 8 ? (value * 255) / max : value;
          } else if (palette) {
            const size = 1 << depth;
            // Palette numbers are 16-bit.
            rgba[to * 4] = palette[value]! >> 8;
            rgba[to * 4 + 1] = palette[value + size]! >> 8;
            rgba[to * 4 + 2] = palette[value + 2 * size]! >> 8;
          } else if (key) {
            if (sample === 3) key[to] = value;
            else rgba[to * 4 + sample] = value;
          } else {
            const level = depth < 8 ? (value * 255) / max : value;
            const grey = photometric === 0 ? 255 - level : level;
            rgba[to * 4] = rgba[to * 4 + 1] = rgba[to * 4 + 2] = grey;
          }
        }
      }
    }
  }
  if (key) {
    for (let i = 0; i < key.length; i++) {
      const light = 255 - key[i]!;
      for (let c = 0; c < 3; c++) {
        rgba[i * 4 + c] = Math.round(((255 - rgba[i * 4 + c]!) * light) / 255);
      }
    }
  }
  if (hasAlpha && extra === 1) {
    // Already premultiplied, which is how the engine keeps pixels. A color brighter
    // than its own alpha is not a real one.
    for (let i = 0; i < rgba.length; i += 4) {
      const a = rgba[i + 3]!;
      for (let c = 0; c < 3; c++) rgba[i + c] = Math.min(a, rgba[i + c]!);
    }
    return Bitmap.fromBuffer(width, height, rgba.buffer);
  }
  return fromImageData({ width, height, data: rgba });
}

function reverseBits(value: number): number {
  let out = 0;
  for (let i = 0; i < 8; i++) out |= ((value >> i) & 1) << (7 - i);
  return out;
}

/** Lossless: RGB or RGBA, zlib strips with the horizontal predictor. */
export async function encodeTiff(bitmap: Bitmap): Promise<Bytes> {
  const { width, height } = bitmap;
  const samples = bitmap.isOpaque(bitmap.bounds) ? 3 : 4;
  const rowBytes = width * samples;
  const rowsPerStrip = Math.max(1, Math.floor(1048576 / rowBytes));
  const strips: Bytes[] = [];
  for (let y = 0; y < height; y += rowsPerStrip) {
    const rows = Math.min(rowsPerStrip, height - y);
    const image = toImageData(bitmap, { x: 0, y, width, height: rows }).data;
    const raw = new Uint8Array(rowBytes * rows);
    for (let row = 0; row < rows; row++) {
      for (let x = 0; x < width; x++) {
        const from = (row * width + x) * 4;
        const to = row * rowBytes + x * samples;
        for (let c = 0; c < samples; c++) {
          raw[to + c] = image[from + c]! - (x === 0 ? 0 : image[from + c - 4]!);
        }
      }
    }
    strips.push(concatBytes(await deflate([raw])));
  }

  const SHORT = 3;
  const LONG = 4;
  const RATIONAL = 5;
  // Written in tag order, as the format asks.
  const entries: [tag: number, type: number, values: readonly number[]][] = [
    [TAG.width, LONG, [width]],
    [TAG.height, LONG, [height]],
    [TAG.bits, SHORT, Array<number>(samples).fill(8)],
    [TAG.compression, SHORT, [8]],
    [TAG.photometric, SHORT, [2]],
    [TAG.offsets, LONG, strips.map(() => 0)],
    [TAG.samples, SHORT, [samples]],
    [TAG.rowsPerStrip, LONG, [rowsPerStrip]],
    [TAG.byteCounts, LONG, strips.map((strip) => strip.length)],
    [282, RATIONAL, [72, 1]],
    [283, RATIONAL, [72, 1]],
    [TAG.planar, SHORT, [1]],
    [296, SHORT, [2]],
    [TAG.predictor, SHORT, [2]],
  ];
  // 2 is straight alpha.
  if (samples === 4) entries.push([TAG.extraSamples, SHORT, [2]]);

  const sizeOf = (type: number, values: readonly number[]): number =>
    values.length * (type === SHORT ? 2 : 4);
  const directoryEnd = 8 + 2 + entries.length * 12 + 4;
  const extra = entries.reduce((n, [, type, values]) => {
    const size = sizeOf(type, values);
    return n + (size > 4 ? size : 0);
  }, 0);
  let offset = directoryEnd + extra;
  entries[5] = [
    TAG.offsets,
    LONG,
    strips.map((strip) => {
      const at = offset;
      offset += strip.length;
      return at;
    }),
  ];

  const head = new Uint8Array(directoryEnd + extra);
  const view = new DataView(head.buffer);
  head.set([0x49, 0x49, 42, 0]);
  view.setUint32(4, 8, true);
  view.setUint16(8, entries.length, true);
  let spill = directoryEnd;
  for (const [i, [tag, type, values]] of entries.entries()) {
    const at = 10 + i * 12;
    const size = sizeOf(type, values);
    view.setUint16(at, tag, true);
    view.setUint16(at + 2, type, true);
    view.setUint32(at + 4, type === RATIONAL ? values.length / 2 : values.length, true);
    let to = at + 8;
    if (size > 4) {
      view.setUint32(to, spill, true);
      to = spill;
      spill += size;
    }
    for (const value of values) {
      if (type === SHORT) view.setUint16(to, value, true);
      else view.setUint32(to, value, true);
      to += type === SHORT ? 2 : 4;
    }
  }
  return concatBytes([head, ...strips]);
}

function inflated(packed: Uint8Array, out: Uint8Array): number {
  try {
    return unzlibSync(packed, { out }).length;
  } catch (error) {
    throw unreadable('The TIFF image is damaged.', error);
  }
}
