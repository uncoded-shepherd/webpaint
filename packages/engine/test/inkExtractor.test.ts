import { describe, expect, it } from 'vitest';
import type { PixelRect, Rgba8 } from '../src/index.ts';
import {
  BLACK,
  Bitmap,
  CLEAR,
  alphaOf,
  colourToPixel,
  extractInk,
  paintColour,
  pixelRect,
  rgba8,
} from '../src/index.ts';
import { despeckle, luminance, percentile } from '../src/image/inkExtractor.ts';
import { countWhere } from './helpers.ts';

const gray = (level: number): Rgba8 => rgba8(level, level, level);
const every = (bitmap: Bitmap, test: (pixel: Rgba8) => boolean): boolean =>
  bitmap.words.every((p) => test(p));

/** A stroke on paper with noise in it, and light falling off to the right. */
function photographed(gradient = 0): { picture: Bitmap; stroke: PixelRect } {
  const [width, height, paper, ink] = [120, 60, 236, 58];
  const picture = new Bitmap(width, height);
  const stroke = pixelRect(30, 26, 60, 8);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const falloff = Math.trunc((gradient * x) / (width - 1));
      const noise = ((x * 13 + y * 7) % 9) - 4;
      const isInk = x >= 30 && x < 90 && y >= 26 && y < 34;
      picture.setPixel(
        x,
        y,
        gray(isInk ? Math.max(0, ink - Math.trunc(falloff / 3)) : paper - falloff + noise),
      );
    }
  }
  return { picture, stroke };
}

function inkOf(picture: Bitmap, colour: Rgba8 = BLACK, softness?: number): Bitmap {
  const found = extractInk(picture, colour, softness);
  if (!found.ok) throw new Error(found.reason);
  return found.ink;
}

describe('Ink extraction', () => {
  it('Paper becomes transparent and ink becomes opaque', () => {
    const { picture, stroke } = photographed();
    const before = picture.clone();
    const ink = inkOf(picture);
    expect([ink.width, ink.height]).toEqual([stroke.width, stroke.height]);
    expect(every(ink, (p) => alphaOf(p) > 200)).toBe(true);
    expect(picture.equals(before)).toBe(true);
  });

  it('A lighting gradient across the page does not become a gray wash', () => {
    const { picture, stroke } = photographed(70);
    const ink = inkOf(picture);
    expect([ink.width, ink.height]).toEqual([stroke.width, stroke.height]);
    expect(every(ink, (p) => alphaOf(p) > 150)).toBe(true);
  });

  it('The ink takes the color it is asked for, not the color it was', () => {
    const { picture } = photographed();
    const blue = rgba8(20, 40, 200);
    const opaque = countWhere(inkOf(picture, blue), (p) => alphaOf(p) === 255);
    expect(opaque).toBeGreaterThan(0);
    expect(countWhere(inkOf(picture, blue), (p) => p === blue)).toBe(opaque);
    // A translucent Colour 1 gives its hue; the alpha is the ink's own.
    const faint = colourToPixel(paintColour(0, 0, 1, 0.25));
    expect(countWhere(inkOf(picture, faint), (p) => p === rgba8(0, 0, 255))).toBe(opaque);
  });

  it('Edges keep partial coverage instead of stair-stepping', () => {
    const picture = new Bitmap(40, 40, gray(240));
    picture.fill(pixelRect(14, 14, 12, 12), gray(150));
    picture.fill(pixelRect(15, 15, 10, 10), gray(40));
    const ink = inkOf(picture);
    expect(countWhere(ink, (p) => alphaOf(p) > 0 && alphaOf(p) < 250)).toBe(44);
    // Less softness, more of the ramp counts as solid only later.
    const edge = (softness: number): number => alphaOf(inkOf(picture, BLACK, softness).words[0]!);
    expect(edge(1)).toBeGreaterThan(edge(0));
  });

  it('A sparse stroke drawn straight onto transparency keeps its own alpha', () => {
    const picture = new Bitmap(200, 80, CLEAR);
    picture.fill(pixelRect(60, 40, 40, 1), BLACK);
    picture.fill(pixelRect(60, 41, 40, 1), rgba8(0, 0, 0, 128));
    const ink = inkOf(picture);
    expect([ink.width, ink.height]).toEqual([40, 2]);
    expect(alphaOf(ink.pixelAt(20, 0)!)).toBe(255);
    expect(alphaOf(ink.pixelAt(20, 1)!)).toBe(128);
  });

  it('A blank page is reported, not keyed into noise', () => {
    const picture = new Bitmap(60, 60);
    for (let i = 0; i < 3600; i++) picture.words[i] = gray(236 + (((i % 60) + i / 60) % 5));
    const nothing = { ok: false, reason: 'noInkFound' };
    expect(extractInk(picture, BLACK)).toEqual(nothing);
    for (const pixel of [CLEAR, BLACK, gray(255)]) {
      expect(extractInk(new Bitmap(30, 30, pixel), BLACK)).toEqual(nothing);
      expect(extractInk(new Bitmap(1, 1, pixel), BLACK)).toEqual(nothing);
    }
  });

  it('A few lone specks on transparency are nothing too', () => {
    const picture = new Bitmap(60, 60, CLEAR);
    picture.setPixel(10, 10, BLACK);
    picture.setPixel(40, 50, BLACK);
    expect(extractInk(picture, BLACK)).toEqual({ ok: false, reason: 'noInkFound' });
  });

  it('A photo of something dark is not a signature', () => {
    const picture = new Bitmap(60, 60, gray(245));
    picture.fill(pixelRect(0, 15, 60, 45), gray(45));
    expect(extractInk(picture, BLACK)).toEqual({ ok: false, reason: 'notASignature' });
  });

  it('Premultiplied input does not read as darker than it is', () => {
    expect(luminance(rgba8(0, 0, 0, 128))).toBe(luminance(BLACK));
    expect(luminance(rgba8(64, 64, 64, 128))).toBe(luminance(gray(127)));
    expect(luminance(CLEAR)).toBe(255);
  });

  it('Isolated specks go, connected faint strokes stay', () => {
    const picture = new Bitmap(20, 20, CLEAR);
    picture.fill(pixelRect(4, 9, 12, 2), rgba8(0, 0, 0, 60));
    const specks = [
      [1, 1],
      [18, 3],
      [2, 17],
    ] as const;
    for (const [x, y] of specks) picture.setPixel(x, y, BLACK);
    despeckle(picture);
    for (const [x, y] of specks) expect(picture.pixelAt(x, y)).toBe(CLEAR);
    expect(countWhere(picture, (p) => alphaOf(p) === 60)).toBe(24);
  });

  it('Percentiles ignore single outliers', () => {
    const values = new Uint8Array(1000).fill(128);
    values[0] = 0;
    values[1] = 255;
    expect(percentile(values, 0.92)).toBe(128);
    expect(percentile(values, 0.04)).toBe(128);
  });
});
