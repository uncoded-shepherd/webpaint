import { deflateSync, inflateSync } from 'node:zlib';
import { Bitmap, rgba8 } from '@app/engine';
import { describe, expect, it } from 'vitest';
import { concatBytes } from '../src/bytes.ts';
import { crc32, decodePng, encodePng, readPngHeader } from '../src/png.ts';
import * as p from './patterns.ts';

const encoded = async (bitmap: Bitmap) => concatBytes(await encodePng(bitmap));

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10];
const u32 = (v: number) => [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
function chunk(kind: string, data: ArrayLike<number>) {
  const body = p.joined(Buffer.from(kind), data);
  return p.joined(u32(data.length), body, u32(crc32([body])));
}
const header = (w: number, h: number, depth: number, type: number, interlace = 0) =>
  chunk('IHDR', [...u32(w), ...u32(h), depth, type, 0, 0, interlace]);
const png = (...chunks: Uint8Array[]) => p.joined(SIGNATURE, ...chunks, chunk('IEND', []));

describe('PNG written by other programs', () => {
  it.each([
    ['rgb.png', p.rgb],
    ['rgba.png', p.rgba],
    ['gray.png', p.gray],
    ['gray-alpha.png', p.grayAlpha],
    ['gray16.png', p.gray],
    ['bilevel.png', p.bilevel],
    ['indexed4.png', p.indexed],
    ['indexed8.png', p.indexed],
    [
      'indexed-clear.png',
      p.picture((x, y) => {
        const i = p.cell(x, y);
        return [...p.PALETTE[i]!, [0, 128][i] ?? 255];
      }),
    ],
    [
      'rgb-key.png',
      p.picture((x, y) => {
        const c = p.colour(x, y);
        return [...c, String(c) === String(p.colour(4, 5)) ? 0 : 255];
      }),
    ],
  ])('%s', (name, expected) => {
    expect(p.distance(decodePng(p.fixture(name)), expected)).toBe(0);
  });

  it('reads all seven passes of an interlaced picture', () => {
    const passes = [
      [0, 0, 8, 8],
      [4, 0, 8, 8],
      [0, 4, 4, 8],
      [2, 0, 4, 4],
      [0, 2, 2, 4],
      [1, 0, 2, 2],
      [0, 1, 1, 2],
    ] as const;
    const rows: number[] = [];
    for (const [x0, y0, dx, dy] of passes) {
      for (let y = y0; y < p.HEIGHT; y += dy) {
        rows.push(0);
        for (let x = x0; x < p.WIDTH; x += dx) rows.push(...p.colour(x, y));
      }
    }
    const file = png(
      header(p.WIDTH, p.HEIGHT, 8, 2, 1),
      chunk('IDAT', deflateSync(Uint8Array.from(rows))),
    );
    expect(p.distance(decodePng(file), p.rgb)).toBe(0);
  });

  it('knows which files need the color conversion of a browser', () => {
    const picture = chunk('IDAT', deflateSync(Uint8Array.of(0, 1, 2, 3)));
    const profile = (name: string) => chunk('iCCP', [...Buffer.from(name), 0, 0, 1, 2]);
    const asks = (...chunks: Uint8Array[]) =>
      readPngHeader(png(header(1, 1, 8, 2), ...chunks, picture)).needsColourConversion;
    expect(asks()).toBe(false);
    expect(asks(chunk('gAMA', u32(45455)))).toBe(false);
    expect(asks(profile('Display P3'))).toBe(true);
    expect(asks(chunk('gAMA', u32(100000)))).toBe(true);
  });
});

describe('PNG written here', () => {
  it('keeps every pixel, see-through ones too', async () => {
    for (const picture of [
      p.rgb,
      p.rgba,
      p.gray,
      p.bilevel,
      new Bitmap(1, 1),
      new Bitmap(3, 200),
    ]) {
      expect(decodePng(await encoded(picture)).equals(picture)).toBe(true);
    }
  });

  it('leaves alpha out when there is none', async () => {
    expect((await encoded(p.rgb))[25]).toBe(2);
    expect((await encoded(p.rgba))[25]).toBe(6);
  });

  it('is a stream any inflater reads whole', async () => {
    const file = await encoded(p.rgb);
    const idat: number[] = [];
    for (let at = 8; at < file.length;) {
      const length = Buffer.from(file).readUInt32BE(at);
      if (Buffer.from(file).toString('latin1', at + 4, at + 8) === 'IDAT')
        idat.push(...file.subarray(at + 8, at + 8 + length));
      at += 12 + length;
    }
    expect(inflateSync(Uint8Array.from(idat)).length).toBe((p.WIDTH * 3 + 1) * p.HEIGHT);
  });
});

describe('hostile PNG', () => {
  it('refuses a huge size from the header', async () => {
    const file = png(header(20_001, 1, 8, 2), chunk('IDAT', [1, 2, 3]));
    expect(await p.failure(() => decodePng(file))).toBe('tooLarge');
    const many = png(header(20_000, 20_000, 8, 2), chunk('IDAT', [1, 2, 3]));
    expect(await p.failure(() => decodePng(many))).toBe('tooLarge');
  });

  it('refuses a legal size the data could never fill, before taking the memory', async () => {
    const file = png(header(8192, 4096, 8, 6), chunk('IDAT', deflateSync(new Uint8Array(100))));
    const before = process.memoryUsage().arrayBuffers;
    expect(await p.failure(() => decodePng(file))).toBe('unreadable');
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(20_000_000);
  });

  it('stops unpacking when the picture is full', () => {
    // 200 MB of zeros behind a picture of one pixel, damaged half way: reading on
    // would end in an error.
    const bomb = deflateSync(Buffer.alloc(200_000_000));
    bomb.fill(0xff, bomb.length >> 1);
    const picture = decodePng(png(header(1, 1, 8, 2), chunk('IDAT', bomb)));
    expect(picture.pixelAt(0, 0)).toBe(rgba8(0, 0, 0));
  });

  it('refuses data cut into more pieces than any writer makes, and skips empty ones', async () => {
    const row = deflateSync(Uint8Array.of(0, 9, 9, 9));
    const empty = chunk('IDAT', []);
    const times = (piece: Uint8Array, count: number) => {
      const all = new Uint8Array(piece.length * count);
      for (let i = 0; i < count; i++) all.set(piece, i * piece.length);
      return all;
    };
    const padded = png(header(1, 1, 8, 2), times(empty, 300_000), chunk('IDAT', row));
    expect(decodePng(padded).pixelAt(0, 0)).toBe(rgba8(9, 9, 9));
    const one = chunk('IDAT', [0]);
    const split = png(header(1, 1, 8, 2), chunk('IDAT', row), times(one, 300_000));
    expect(await p.failure(() => decodePng(split))).toBe('unreadable');
  });

  it('refuses a damaged checksum, a palette index out of range and a missing palette', async () => {
    const damaged = p.fixture('rgb.png').slice();
    damaged[60]! ^= 1;
    expect(await p.failure(() => decodePng(damaged))).toBe('unreadable');
    const data = chunk('IDAT', deflateSync(Uint8Array.of(0, 9)));
    expect(await p.failure(() => decodePng(png(header(1, 1, 8, 3), data)))).toBe('unreadable');
  });
});
