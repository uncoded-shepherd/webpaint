import { readFileSync } from 'node:fs';
import type { Bitmap } from '@app/engine';
import { fromImageData } from '@app/engine';
import { CodecError, type CodecErrorCode } from '../src/errors.ts';

// The patterns of fixtures/make.py, worked out again here.

export const WIDTH = 37;
export const HEIGHT = 23;
export const PALETTE = [
  [250, 10, 20],
  [0, 200, 40],
  [30, 60, 220],
  [255, 255, 255],
  [0, 0, 0],
] as const;

export const fixture = (name: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

type Straight = readonly [number, number, number, number?];

export function picture(pixel: (x: number, y: number) => Straight, width = WIDTH, height = HEIGHT) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = pixel(x, y);
      data.set([r, g, b, a], (y * width + x) * 4);
    }
  }
  return fromImageData({ width, height, data });
}

export const colour = (x: number, y: number): [number, number, number] => [
  (x * 7 + y * 3) & 255,
  (x * 2 + y * 11) & 255,
  (255 - x * 5 - y) & 255,
];
export const cell = (x: number, y: number): number =>
  (Math.floor(x / 3) + Math.floor(y / 2)) % PALETTE.length;
const level = (x: number, y: number): number => (x * 6 + y * 2) & 255;
const grey = (v: number, a = 255): Straight => [v, v, v, a];

export const rgb = picture(colour);
export const rgba = picture((x, y) => [...colour(x, y), (x * 7) & 255]);
export const gray = picture((x, y) => grey(level(x, y)));
export const grayAlpha = picture((x, y) => grey(level(x, y), (y * 11) & 255));
export const bilevel = picture((x, y) => grey(((x >> 2) + (y >> 1)) % 3 === 0 ? 0 : 255));
export const indexed = picture((x, y) => PALETTE[cell(x, y)]!);
export const cmyk = picture((x, y) => {
  const ink = (v: number): number => Math.round(((255 - v) * (255 - 20)) / 255);
  return [ink((x * 6) & 255), ink((y * 9) & 255), ink(40)];
});

/** A small seeded generator, so a failure repeats. */
export function random(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % limit;
  };
}

/** The largest difference between two pictures in any channel, or Infinity if the sizes differ. */
export function distance(a: Bitmap, b: Bitmap): number {
  if (a.width !== b.width || a.height !== b.height) return Infinity;
  const [left, right] = [new Uint8Array(a.words.buffer), new Uint8Array(b.words.buffer)];
  return left.reduce((most, value, i) => Math.max(most, Math.abs(value - right[i]!)), 0);
}

/** What the call failed with: a CodecErrorCode, or anything else as it is. */
export async function failure(run: () => unknown): Promise<CodecErrorCode | unknown> {
  try {
    await run();
    return 'no failure';
  } catch (error) {
    return error instanceof CodecError ? error.code : error;
  }
}

export async function bytesOf(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await blob.arrayBuffer());
}

export const joined = (...parts: readonly ArrayLike<number>[]): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(parts.flatMap((part) => Array.from(part)));
