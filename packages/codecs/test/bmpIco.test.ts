import { Bitmap, COLOUR_WHITE, rgba8 } from '@app/engine';
import { describe, expect, it } from 'vitest';
import { decodeBmp, encodeBmp } from '../src/bmp.ts';
import { decodeIco, encodeIco } from '../src/ico.ts';
import * as p from './patterns.ts';

const le = (...values: [number, 2 | 4][]) => {
  const out: number[] = [];
  for (const [value, size] of values)
    for (let i = 0; i < size; i++) out.push((value >> (8 * i)) & 255);
  return out;
};

/** A BMP with a palette of three: red, green, blue. */
function bmp(width: number, height: number, bits: number, compression: number, data: number[]) {
  const palette = [0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 0];
  const offset = 54 + palette.length;
  return p.joined(
    [0x42, 0x4d],
    le([offset + data.length, 4], [0, 4], [offset, 4], [40, 4], [width, 4], [height, 4]),
    le([1, 2], [bits, 2], [compression, 4], [data.length, 4], [0, 4], [0, 4], [3, 4], [0, 4]),
    palette,
    data,
  );
}
const [R, G, B] = [rgba8(255, 0, 0), rgba8(0, 255, 0), rgba8(0, 0, 255)];

describe('BMP', () => {
  it.each([
    ['rgb.bmp', p.rgb],
    ['gray.bmp', p.gray],
    ['indexed.bmp', p.indexed],
    ['bilevel.bmp', p.bilevel],
  ])('reads %s', (name, expected) => {
    expect(p.distance(decodeBmp(p.fixture(name)), expected)).toBe(0);
  });

  it('reads run-length pictures, bottom row first', () => {
    // Bottom: three red. Top: one green, then two pixels written out.
    const eight = decodeBmp(
      bmp(3, 2, 8, 1, [3, 0, 0, 0, 1, 1, 0, 2, 2, 0, 0, 1].slice(0, 6).concat([1, 2, 1, 2, 0, 1])),
    );
    expect([...eight.words]).toEqual([G, B, B, R, R, R]);
    const four = decodeBmp(bmp(4, 1, 4, 2, [4, 0x01, 0, 1]));
    expect([...four.words]).toEqual([R, G, R, G]);
  });

  it('reads top-down pictures and 16-bit colors', () => {
    const topDown = decodeBmp(bmp(1, -2, 8, 0, [0, 0, 0, 0, 2, 0, 0, 0]));
    expect([...topDown.words]).toEqual([R, B]);
    const sixteen = decodeBmp(bmp(2, 1, 16, 0, le([0x7c00, 2], [0x001f, 2])));
    expect([...sixteen.words]).toEqual([R, B]);
  });

  it('writes every pixel, with clear ones on the matte', () => {
    expect(decodeBmp(encodeBmp(p.rgb, COLOUR_WHITE)).equals(p.rgb)).toBe(true);
    const clear = new Bitmap(3, 1, 0);
    clear.setPixel(1, 0, R);
    const white = rgba8(255, 255, 255);
    expect([...decodeBmp(encodeBmp(clear, COLOUR_WHITE)).words]).toEqual([white, R, white]);
  });

  it('refuses sizes it cannot hold and data that is not there', async () => {
    const refuse = (file: Uint8Array) => p.failure(() => decodeBmp(file));
    expect(await refuse(bmp(20_001, 1, 8, 0, [0]))).toBe('tooLarge');
    expect(await refuse(bmp(1, 20_001, 8, 0, [0]))).toBe('tooLarge');
    expect(await refuse(bmp(-1, 1, 8, 0, [0]))).toBe('unreadable');
    expect(await refuse(bmp(1, -0x80000000, 8, 0, [0]))).toBe('tooLarge');
    expect(await refuse(bmp(5000, 5000, 8, 0, [0]))).toBe('unreadable');
  });
});

describe('ICO', () => {
  it.each(['png.ico', 'dib.ico'])('opens the largest picture in %s, with its mask', (name) => {
    const icon = decodeIco(p.fixture(name));
    expect([icon.width, icon.height]).toEqual([32, 32]);
    expect(icon.pixelAt(0, 0)).toBe(0);
    expect(icon.pixelAt(20, 20)).toBe(rgba8(10, 200, 90));
  });

  it('writes one picture at a legal size, inside a square', async () => {
    const wide = new Bitmap(64, 32, R);
    const icon = decodeIco(await encodeIco(wide));
    expect([icon.width, icon.height]).toEqual([64, 64]);
    expect(icon.pixelAt(32, 32)).toBe(R);
    expect(icon.pixelAt(32, 2)).toBe(0);
    const large = decodeIco(await encodeIco(new Bitmap(1000, 1000, G)));
    expect([large.width, large.height]).toEqual([256, 256]);
    expect(large.pixelAt(128, 128)).toBe(G);
  });

  it('keeps a picture of a legal size exactly', async () => {
    const icon = p.picture((x, y) => [x * 5, y * 5, 7, x * 5], 48, 48);
    expect(decodeIco(await encodeIco(icon)).equals(icon)).toBe(true);
  });

  it('refuses a list that points outside the file or at itself', async () => {
    const entry = (offset: number, size: number) =>
      p.joined(
        [0, 0, 1, 0, 1, 0, 16, 16, 0, 0, 1, 0, 32, 0],
        le([size, 4], [offset, 4]),
        [1, 2, 3],
      );
    expect(await p.failure(() => decodeIco(entry(5000, 100)))).toBe('unreadable');
    expect(await p.failure(() => decodeIco(entry(0, 25)))).toBe('unreadable');
  });
});
