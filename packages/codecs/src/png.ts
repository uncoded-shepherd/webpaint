import type { Bitmap } from '@app/engine';
import { fromImageData, toImageData } from '@app/engine';
import { Unzlib } from 'fflate';
import type { Bytes } from './bytes.ts';
import { ByteReader, ascii, deflate } from './bytes.ts';
import { DEFLATE_RATIO, asCodecError, requireSize, unreadable } from './limits.ts';

// PNG is read and written here rather than through a canvas. A canvas stores
// premultiplied pixels its own way and some browsers add noise when it is read
// back, so a document saved and reopened would slowly change. This does not.

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

export function crc32(parts: readonly Uint8Array[]): number {
  let c = 0xffffffff;
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) c = CRC_TABLE[(c ^ part[i]!) & 255]! ^ (c >>> 8);
  }
  return ~c >>> 0;
}

export interface PngHeader {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly colourType: number;
  readonly interlaced: boolean;
  /** The file names a color space other than sRGB, which only the browser can convert. */
  readonly needsColourConversion: boolean;
}

interface PngParts extends PngHeader {
  readonly palette: Uint8Array | null;
  readonly transparency: Uint8Array | null;
  readonly data: readonly Uint8Array[];
}

const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS: Readonly<Record<number, readonly number[]>> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

function readHeader(file: ByteReader): Omit<PngHeader, 'needsColourConversion'> {
  if (SIGNATURE.some((byte, i) => file.u8(i) !== byte) || file.tag(12) !== 'IHDR') {
    throw unreadable('This is not a PNG image.');
  }
  const [width, height] = [file.u32(16), file.u32(20)];
  requireSize(width, height);
  const [depth, colourType] = [file.u8(24), file.u8(25)];
  if (
    file.u32(8) !== 13 ||
    !DEPTHS[colourType]?.includes(depth) ||
    file.u8(26) !== 0 ||
    file.u8(27) !== 0 ||
    file.u8(28) > 1
  ) {
    throw unreadable('The PNG header is damaged.');
  }
  return { width, height, depth, colourType, interlaced: file.u8(28) === 1 };
}

/** Writers cut the data into pieces of a few thousand bytes. This many is a file made to hurt. */
const MAXIMUM_DATA_CHUNKS = 1 << 18;

function readParts(bytes: Uint8Array): PngParts {
  const file = new ByteReader(bytes, false);
  const header = readHeader(file);
  let palette: Uint8Array | null = null;
  let transparency: Uint8Array | null = null;
  let [tagged, srgb] = [false, false];
  const data: Uint8Array[] = [];
  for (let at = 8; ;) {
    const length = file.u32(at);
    const type = file.tag(at + 4);
    if (type === 'IEND') break;
    const body = file.slice(at + 8, length);
    const stored = file.u32(at + 8 + length);
    // An uppercase first letter marks a chunk the picture cannot do without.
    if (type.charCodeAt(0) < 97 && crc32([file.slice(at + 4, length + 4)]) !== stored) {
      throw unreadable('The PNG image is damaged.');
    }
    if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') transparency = body;
    else if (type === 'IDAT') {
      // Each piece kept costs memory of its own, however little is in it.
      if (length > 0 && data.push(body) > MAXIMUM_DATA_CHUNKS) {
        throw unreadable('The PNG image is in too many pieces.');
      }
    } else if (type === 'sRGB') srgb = true;
    else if (type === 'iCCP') tagged ||= String.fromCharCode(...body.subarray(0, 4)) !== 'sRGB';
    else if (type === 'gAMA') tagged ||= length !== 4 || file.u32(at + 8) !== 45455;
    else if (type === 'cICP') tagged ||= body[0] !== 1 || body[1] !== 13;
    at += length + 12;
  }
  if (header.colourType === 3 && (!palette || palette.length < 3)) {
    throw unreadable('The PNG image has no palette.');
  }
  // A true-color file may carry a palette too, as a hint for old screens.
  if (header.colourType !== 3) palette = null;
  return { ...header, palette, transparency, data, needsColourConversion: tagged && !srgb };
}

/** Size, layout and color space, with the chunks checked but no pixels decoded. */
export const readPngHeader = (bytes: Uint8Array): PngHeader => readParts(bytes);

interface Pass {
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
}
const WHOLE: readonly Pass[] = [{ x: 0, y: 0, dx: 1, dy: 1 }];
const ADAM7: readonly Pass[] = [
  { x: 0, y: 0, dx: 8, dy: 8 },
  { x: 4, y: 0, dx: 8, dy: 8 },
  { x: 0, y: 4, dx: 4, dy: 8 },
  { x: 2, y: 0, dx: 4, dy: 4 },
  { x: 0, y: 2, dx: 2, dy: 4 },
  { x: 1, y: 0, dx: 2, dy: 2 },
  { x: 0, y: 1, dx: 1, dy: 2 },
];

export function unfilter(filter: number, row: Uint8Array, above: Uint8Array, step: number): void {
  const n = row.length;
  switch (filter) {
    case 0:
      return;
    case 1:
      for (let i = step; i < n; i++) row[i]! += row[i - step]!;
      return;
    case 2:
      for (let i = 0; i < n; i++) row[i]! += above[i]!;
      return;
    case 3:
      for (let i = 0; i < n; i++) row[i]! += ((i < step ? 0 : row[i - step]!) + above[i]!) >> 1;
      return;
    case 4:
      for (let i = 0; i < n; i++) {
        row[i]! += i < step ? above[i]! : paeth(row[i - step]!, above[i]!, above[i - step]!);
      }
      return;
    default:
      throw unreadable('The PNG image is damaged.');
  }
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Puts one row of file samples into the picture as straight RGBA. */
function rowWriter(png: PngParts, out: Uint8ClampedArray) {
  const { depth, colourType, palette, transparency, width } = png;
  const channels = CHANNELS[colourType]!;
  const step = depth === 16 ? 2 : 1;
  const max = (1 << Math.min(depth, 8)) - 1;
  const grey = colourType === 0 || colourType === 4;
  // tRNS names one color, at the file's own depth, that is fully clear.
  const clear =
    transparency && (colourType === 0 || colourType === 2) && transparency.length >= channels * 2
      ? Array.from(
          { length: channels },
          (_, i) => (transparency[i * 2]! << 8) | transparency[i * 2 + 1]!,
        )
      : null;

  return (row: Uint8Array, y: number, pass: Pass): void => {
    for (let x = pass.x, i = 0; x < width; x += pass.dx, i++) {
      const to = (y * width + x) * 4;
      if (depth < 8) {
        const sample = (row[(i * depth) >> 3]! >> (8 - depth - ((i * depth) & 7))) & max;
        if (palette) putPalette(sample, to);
        else {
          out[to] = out[to + 1] = out[to + 2] = (sample * 255) / max;
          out[to + 3] = clear && clear[0] === sample ? 0 : 255;
        }
        continue;
      }
      const from = i * channels * step;
      if (colourType === 3) {
        putPalette(row[from]!, to);
        continue;
      }
      out[to] = row[from]!;
      out[to + 1] = row[from + (grey ? 0 : step)]!;
      out[to + 2] = row[from + (grey ? 0 : 2 * step)]!;
      out[to + 3] = channels % 2 === 0 ? row[from + (channels - 1) * step]! : 255;
      if (clear) {
        const matches = clear.every((value, c) => {
          const at = from + c * step;
          return value === (step === 2 ? (row[at]! << 8) | row[at + 1]! : row[at]!);
        });
        if (matches) out[to + 3] = 0;
      }
    }
  };

  function putPalette(index: number, to: number): void {
    const at = index * 3;
    if (at + 2 >= palette!.length) throw unreadable('The PNG image is damaged.');
    out[to] = palette![at]!;
    out[to + 1] = palette![at + 1]!;
    out[to + 2] = palette![at + 2]!;
    out[to + 3] = transparency?.[index] ?? 255;
  }
}

/** Every pixel exactly as stored; 16-bit samples keep their high byte. */
export function decodePng(bytes: Uint8Array): Bitmap {
  try {
    return decode(readParts(bytes));
  } catch (error) {
    throw asCodecError(error, 'The PNG image is damaged.');
  }
}

function decode(png: PngParts): Bitmap {
  const { width, height } = png;
  const bitsPerPixel = CHANNELS[png.colourType]! * png.depth;
  const step = Math.max(1, bitsPerPixel >> 3);
  const passes = (png.interlaced ? ADAM7 : WHOLE)
    .map((pass) => {
      const columns = Math.max(0, Math.ceil((width - pass.x) / pass.dx));
      return { pass, columns, rowBytes: Math.ceil((columns * bitsPerPixel) / 8) };
    })
    .filter(({ pass, columns }) => columns > 0 && pass.y < height);
  const rowsIn = (pass: Pass): number => Math.ceil((height - pass.y) / pass.dy);
  const expected = passes.reduce((n, p) => n + rowsIn(p.pass) * (p.rowBytes + 1), 0);
  const packed = png.data.reduce((n, chunk) => n + chunk.length, 0);
  // A few bytes cannot hold this many pixels: refuse before making room for them.
  if (packed * DEFLATE_RATIO < expected) throw unreadable('The PNG image is incomplete.');

  const out = new Uint8ClampedArray(width * height * 4);
  const write = rowWriter(png, out);
  let index = 0;
  let current = passes[0]!;
  let y = current.pass.y;
  let row = new Uint8Array(current.rowBytes);
  let above = new Uint8Array(current.rowBytes);
  let filter = -1;
  let filled = 0;
  let done = false;

  const take = (chunk: Uint8Array): void => {
    let at = 0;
    while (at < chunk.length && !done) {
      if (filter < 0) {
        filter = chunk[at++]!;
        filled = 0;
      }
      const count = Math.min(current.rowBytes - filled, chunk.length - at);
      row.set(chunk.subarray(at, at + count), filled);
      filled += count;
      at += count;
      if (filled < current.rowBytes) return;
      unfilter(filter, row, above, step);
      write(row, y, current.pass);
      filter = -1;
      [row, above] = [above, row];
      y += current.pass.dy;
      if (y < height) continue;
      const next = passes[++index];
      if (!next) {
        done = true;
        return;
      }
      current = next;
      y = current.pass.y;
      row = new Uint8Array(current.rowBytes);
      above = new Uint8Array(current.rowBytes);
    }
  };

  const inflater = new Unzlib(take);
  for (const chunk of png.data) {
    // Small pieces, so that a bomb unpacks at most about 16 MB past the end.
    for (let at = 0; at < chunk.length && !done; at += 16384) {
      inflater.push(chunk.subarray(at, at + 16384));
    }
  }
  if (!done) throw unreadable('The PNG image is incomplete.');
  return fromImageData({ width, height, data: out });
}

/** The PNG filter that leaves the smallest numbers, row by row. Also what PDF calls predictor 15. */
export function* filteredRows(bitmap: Bitmap, channels: 3 | 4): Generator<Bytes> {
  const { width, height } = bitmap;
  const rowBytes = width * channels;
  const rowsPerChunk = Math.max(1, Math.floor(262144 / (rowBytes + 1)));
  let above = new Uint8Array(rowBytes);
  let row = new Uint8Array(rowBytes);
  const tries = [0, 1, 2, 4].map((filter) => ({ filter, bytes: new Uint8Array(rowBytes) }));

  for (let top = 0; top < height; top += rowsPerChunk) {
    const rows = Math.min(rowsPerChunk, height - top);
    const image = toImageData(bitmap, { x: 0, y: top, width, height: rows }).data;
    const chunk = new Uint8Array(rows * (rowBytes + 1));
    for (let y = 0; y < rows; y++) {
      const start = y * width * 4;
      if (channels === 4) row.set(image.subarray(start, start + rowBytes));
      else {
        for (let i = 0, from = start; i < rowBytes; i += 3, from += 4) {
          row[i] = image[from]!;
          row[i + 1] = image[from + 1]!;
          row[i + 2] = image[from + 2]!;
        }
      }
      let best = tries[0]!;
      let bestCost = Infinity;
      for (const attempt of tries) {
        const cost = filterRow(attempt.filter, row, above, attempt.bytes, channels, bestCost);
        if (cost < bestCost) [best, bestCost] = [attempt, cost];
      }
      const to = y * (rowBytes + 1);
      chunk[to] = best.filter;
      chunk.set(best.bytes, to + 1);
      [row, above] = [above, row];
    }
    yield chunk;
  }
}

/** Filters a row and returns how far from zero it is, giving up once it is worse than `limit`. */
export function filterRow(
  filter: number,
  row: Uint8Array,
  above: Uint8Array,
  out: Uint8Array,
  step: number,
  limit: number,
): number {
  let cost = 0;
  const n = row.length;
  for (let start = 0; start < n && cost < limit; start += 1024) {
    const end = Math.min(n, start + 1024);
    for (let i = start; i < end; i++) {
      const left = i < step ? 0 : row[i - step]!;
      const up = above[i]!;
      const guess =
        filter === 0
          ? 0
          : filter === 1
            ? left
            : filter === 2
              ? up
              : paeth(left, up, i < step ? 0 : above[i - step]!);
      const value = (row[i]! - guess) & 255;
      out[i] = value;
      cost += value < 128 ? value : 256 - value;
    }
  }
  return cost;
}

function chunk(type: string, parts: readonly Bytes[]): Bytes[] {
  const name = ascii(type);
  const head = new Uint8Array(4);
  new DataView(head.buffer).setUint32(
    0,
    parts.reduce((n, part) => n + part.length, 0),
  );
  const tail = new Uint8Array(4);
  new DataView(tail.buffer).setUint32(0, crc32([name, ...parts]));
  return [head, name, ...parts, tail];
}

/** Lossless. An opaque picture is written without an alpha channel. */
export async function encodePng(bitmap: Bitmap): Promise<Bytes[]> {
  const channels = bitmap.isOpaque(bitmap.bounds) ? 3 : 4;
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, bitmap.width);
  view.setUint32(4, bitmap.height);
  header[8] = 8;
  header[9] = channels === 3 ? 2 : 6;
  return [
    Uint8Array.from(SIGNATURE),
    ...chunk('IHDR', [header]),
    ...chunk('sRGB', [new Uint8Array(1)]),
    ...chunk('IDAT', await deflate(filteredRows(bitmap, channels))),
    ...chunk('IEND', []),
  ];
}
