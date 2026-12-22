import { Bitmap, rgba8 } from '@app/engine';
import { describe, expect, it } from 'vitest';
import { decodeFax } from '../src/fax.ts';
import { decodeTiff, encodeTiff } from '../src/tiff.ts';
import * as p from './patterns.ts';

type Entry = [tag: number, type: 3 | 4, values: number[]];

/** A TIFF by hand, big-endian, with one directory and the pixels behind it. */
function tiff(entries: Entry[], pixels: ArrayLike<number>, next = 0) {
  const u16 = (v: number) => [(v >> 8) & 255, v & 255];
  const u32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, ...u16(v)];
  const directory = 8 + pixels.length;
  const out = [0x4d, 0x4d, 0, 42, ...u32(directory), ...Array.from(pixels), ...u16(entries.length)];
  let extra = directory + 2 + entries.length * 12 + 4;
  const tail: number[] = [];
  for (const [tag, type, values] of entries) {
    const data = values.flatMap(type === 3 ? u16 : u32);
    out.push(...u16(tag), ...u16(type), ...u32(values.length));
    if (data.length <= 4) out.push(...data, ...[0, 0, 0, 0].slice(data.length));
    else {
      out.push(...u32(extra));
      for (const byte of data) tail.push(byte);
      extra += data.length;
    }
  }
  return p.joined(out, u32(next), tail);
}
const gray = (width: number, height: number, bytes: number, more: Entry[] = []): Entry[] => [
  [256, 4, [width]],
  [257, 4, [height]],
  [258, 3, [8]],
  [259, 3, [1]],
  [262, 3, [1]],
  [273, 4, [8]],
  [277, 3, [1]],
  [278, 4, [height]],
  [279, 4, [bytes]],
  ...more,
];

describe('TIFF written by other programs', () => {
  it.each([
    ['raw.tiff', p.rgb],
    ['lzw.tiff', p.rgb],
    ['lzw-predictor.tiff', p.rgb],
    ['deflate-alpha.tiff', p.rgba],
    ['packbits.tiff', p.rgb],
    ['gray.tiff', p.gray],
    ['gray16.tiff', p.gray],
    ['bilevel.tiff', p.bilevel],
    ['fax-group3.tiff', p.bilevel],
    ['fax-group4.tiff', p.bilevel],
    ['fax-rle.tiff', p.bilevel],
  ])('%s', (name, expected) => {
    expect(p.distance(decodeTiff(p.fixture(name)), expected)).toBe(0);
  });

  it('cmyk.tiff, as near as inks can be', () => {
    expect(p.distance(decodeTiff(p.fixture('cmyk.tiff')), p.cmyk)).toBeLessThanOrEqual(1);
  });

  it('says plainly that it cannot read JPEG inside TIFF', async () => {
    expect(await p.failure(() => decodeTiff(p.fixture('jpeg.tiff')))).toBe('unsupported');
  });

  it('reads a palette, which is 16-bit and one color channel after the other', () => {
    // Two pixels of four bits: entries 1 and 2.
    const channel = (one: number, two: number) =>
      Array.from({ length: 16 }, (_, i) => (i === 1 ? one * 257 : i === 2 ? two * 257 : 0));
    const entries = gray(2, 1, 1, [
      [320, 3, [...channel(250, 3), ...channel(20, 200), ...channel(9, 90)]],
    ]).map((entry): Entry => {
      if (entry[0] === 258) return [258, 3, [4]];
      return entry[0] === 262 ? [262, 3, [3]] : entry;
    });
    const picture = decodeTiff(tiff(entries, [0x12]));
    expect([...picture.words]).toEqual([rgba8(250, 20, 9), rgba8(3, 200, 90)]);
  });

  it('reads tiles, cut off at the edges', () => {
    // 20 x 18 in tiles of 16 x 16: four tiles, each filled with its own number.
    const tiles = [1, 2, 3, 4].flatMap((n) => new Array<number>(256).fill(n * 50));
    const file = tiff(
      [
        [256, 4, [20]],
        [257, 4, [18]],
        [258, 3, [8]],
        [259, 3, [1]],
        [262, 3, [1]],
        [277, 3, [1]],
        [322, 4, [16]],
        [323, 4, [16]],
        [324, 4, [8, 264, 520, 776]],
        [325, 4, [256, 256, 256, 256]],
      ],
      tiles,
    );
    const level = (x: number, y: number) => 50 * (1 + (x > 15 ? 1 : 0) + (y > 15 ? 2 : 0));
    const expected = p.picture((x, y) => [level(x, y), level(x, y), level(x, y)], 20, 18);
    expect(decodeTiff(file).equals(expected)).toBe(true);
  });
});

describe('TIFF written here', () => {
  it('is lossless', async () => {
    for (const picture of [p.rgb, p.rgba, new Bitmap(1, 1), new Bitmap(2, 3000)]) {
      expect(decodeTiff(await encodeTiff(picture)).equals(picture)).toBe(true);
    }
  });
});

describe('hostile TIFF', () => {
  const refuse = (file: Uint8Array) => p.failure(() => decodeTiff(file));

  it('opens the first picture and never follows the chain, however it loops', () => {
    const picture = decodeTiff(tiff(gray(2, 1, 2), [10, 20], 10));
    expect(picture.width).toBe(2);
  });

  it('refuses sizes it cannot hold and data that is not there', async () => {
    expect(await refuse(tiff(gray(20_001, 1, 2), [1, 2]))).toBe('tooLarge');
    expect(await refuse(tiff(gray(20_000, 20_000, 2), [1, 2]))).toBe('tooLarge');
    expect(await refuse(tiff(gray(5000, 5000, 2), [1, 2]))).toBe('unreadable');
    expect(await refuse(tiff(gray(2, 1, 5000), [1, 2]))).toBe('unreadable');
  });

  it('refuses a directory outside the file and lists that never end', async () => {
    expect(await refuse(p.joined([0x4d, 0x4d, 0, 42, 0xff, 0xff, 0xff, 0]))).toBe('unreadable');
    const endless = tiff(gray(2, 1, 2), [1, 2]);
    // StripOffsets now claims four billion values.
    endless.set([0xff, 0xff, 0xff, 0xff], 10 + 2 + 5 * 12 + 4);
    expect(await refuse(endless)).toBe('unreadable');
  });

  it('refuses a list of a million values, even one that is really there', async () => {
    const long = (count: number) =>
      tiff(
        gray(2, 1, 2).map((entry): Entry =>
          entry[0] === 258 ? [258, 3, new Array<number>(count).fill(8)] : entry,
        ),
        [1, 2],
      );
    expect(await refuse(long(4))).toBe('no failure');
    expect(await refuse(long((1 << 20) + 1))).toBe('unreadable');
  });

  it('refuses a fax row of runs that go nowhere', async () => {
    // A white run of nothing, then a black run of nothing, a million times, and only
    // then the eight white dots of the row.
    const bits = `${'00110101' + '0000110111'}`.repeat(1_000_000) + '10011';
    const data = new Uint8Array(Math.ceil(bits.length / 8) + 2);
    for (let i = 0; i < bits.length; i++) if (bits[i] === '1') data[i >> 3]! |= 128 >> (i & 7);
    const options = { compression: 2, twoDimensional: false } as const;
    expect(await p.failure(() => decodeFax(data, 8, 1, options))).toBe('unreadable');
    const honest = Uint8Array.of(0b10011000, 0, 0);
    expect(await p.failure(() => decodeFax(honest, 8, 1, options))).toBe('no failure');
  });

  it('refuses thousands of strips that all read the same bytes', async () => {
    const strips = 4000;
    const pixels = new Array<number>(8000).fill(1);
    const entries = gray(2000, strips, 0).map((entry): Entry => {
      if (entry[0] === 273) return [273, 4, new Array<number>(strips).fill(8)];
      if (entry[0] === 279) return [279, 4, new Array<number>(strips).fill(8000)];
      return entry[0] === 278 ? [278, 4, [1]] : entry;
    });
    expect(await refuse(tiff(entries, pixels))).toBe('unreadable');
  });
});
