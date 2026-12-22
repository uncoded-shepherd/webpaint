import { describe, expect, it } from 'vitest';
import {
  BLACK,
  Bitmap,
  CLEAR,
  EMPTY_RECT,
  WHITE,
  alphaOf,
  blueOf,
  compositeOver,
  fromImageData,
  greenOf,
  insetRect,
  intersectRects,
  isEmptyRect,
  lerpPixel,
  pixelRect,
  point,
  premultiply,
  rectContains,
  rectFromCorners,
  redOf,
  rgba8,
  toImageData,
  unionRects,
  unpremultiply,
  withCoverage,
} from '../src/index.ts';
import { roundAway } from '../src/pixels/numbers.ts';
import { fillRect, floodFill } from '../src/pixels/raster.ts';
import { SprayRandom } from '../src/pixels/sprayRandom.ts';

describe('RGBA8 compositing', () => {
  it('Opaque source replaces the destination exactly', () => {
    const src = rgba8(10, 20, 30);
    expect(compositeOver(src, WHITE)).toBe(src);
  });

  it('Fully transparent source leaves the destination untouched', () => {
    const dst = rgba8(1, 2, 3);
    expect(compositeOver(CLEAR, dst)).toBe(dst);
  });

  it('Half-alpha black over white lands mid-grey', () => {
    expect(compositeOver(rgba8(0, 0, 0, 128), WHITE)).toBe(rgba8(127, 127, 127));
  });

  it('Repeated compositing does not drift darker', () => {
    const opaque = rgba8(200, 100, 50);
    let pixel = WHITE;
    for (let i = 0; i < 500; i++) pixel = compositeOver(opaque, pixel);
    expect(pixel).toBe(opaque);
  });

  it('A long chain of barely visible stamps does not drift either', () => {
    // Same colour over itself at every alpha: truncating would lose a level a pass.
    for (let a = 1; a < 255; a++) {
      const src = premultiply(rgba8(200, 200, 200, a));
      let pixel = rgba8(200, 200, 200);
      for (let i = 0; i < 100; i++) pixel = compositeOver(src, pixel);
      expect(Math.abs(redOf(pixel) - 200)).toBeLessThanOrEqual(1);
      expect(alphaOf(pixel)).toBe(255);
    }
  });

  it('Coverage scales all premultiplied channels', () => {
    const full = rgba8(200, 100, 50);
    expect(withCoverage(full, 255)).toBe(full);
    expect(withCoverage(full, 0)).toBe(CLEAR);
    expect(alphaOf(withCoverage(full, 128))).toBe(128);
    expect(redOf(withCoverage(full, 128))).toBe(100);
    // 129 * 130 / 255 is 65.76: rounded on every channel, never cut off.
    expect(withCoverage(rgba8(129, 129, 129, 129), 130)).toBe(rgba8(66, 66, 66, 66));
  });

  it('Unpremultiply round-trips an opaque colour', () => {
    const c = rgba8(12, 34, 56);
    expect(unpremultiply(c)).toBe(c);
  });

  it('Packs little-endian and reads its channels back', () => {
    const p = rgba8(1, 2, 3, 254);
    expect([redOf(p), greenOf(p), blueOf(p), alphaOf(p)]).toEqual([1, 2, 3, 254]);
    expect([...new Uint8Array(new Uint32Array([p]).buffer)]).toEqual([1, 2, 3, 254]);
  });

  it('Blends between two pixels and lands on both ends', () => {
    expect(lerpPixel(BLACK, WHITE, 0)).toBe(BLACK);
    expect(lerpPixel(BLACK, WHITE, 255)).toBe(WHITE);
    expect(lerpPixel(BLACK, WHITE, 128)).toBe(rgba8(128, 128, 128));
  });
});

describe('Rounding', () => {
  it('Goes half away from zero on both sides, and never makes -0', () => {
    expect([2.5, -2.5, 0.4, 1.5, -1.5].map(roundAway)).toEqual([3, -3, 0, 2, -2]);
    expect(Object.is(roundAway(-0.3), 0)).toBe(true);
  });
});

describe('PixelRect', () => {
  it('Corner init is inclusive of both corners', () => {
    expect(rectFromCorners(point(2, 3), point(4, 6))).toEqual(pixelRect(2, 3, 3, 4));
  });

  it('Corner init is order independent', () => {
    expect(rectFromCorners(point(9, 9), point(1, 1))).toEqual(
      rectFromCorners(point(1, 1), point(9, 9)),
    );
  });

  it('Disjoint rects intersect to empty, not to a negative size', () => {
    expect(isEmptyRect(intersectRects(pixelRect(0, 0, 5, 5), pixelRect(100, 100, 5, 5)))).toBe(
      true,
    );
  });

  it('Union with empty is identity in both directions', () => {
    const a = pixelRect(3, 4, 5, 6);
    expect(unionRects(a, EMPTY_RECT)).toEqual(a);
    expect(unionRects(EMPTY_RECT, a)).toEqual(a);
  });

  it('Contains uses half-open bounds', () => {
    const r = pixelRect(0, 0, 4, 4);
    expect(rectContains(r, point(0, 0))).toBe(true);
    expect(rectContains(r, point(3, 3))).toBe(true);
    expect(rectContains(r, point(4, 0))).toBe(false);
  });

  it('Over-inset collapses to empty rather than inverting', () => {
    expect(isEmptyRect(insetRect(pixelRect(0, 0, 4, 4), 10))).toBe(true);
  });
});

/** Every channel random, so not always a legal premultiplied pixel: copies must not care. */
function noise(random: SprayRandom, width: number, height: number): Bitmap {
  const bitmap = new Bitmap(width, height);
  for (let i = 0; i < bitmap.words.length; i++) bitmap.words[i] = random.next()[1];
  return bitmap;
}

describe('Bitmap', () => {
  it('Opacity is judged inside the rect only, and stops at the first clear pixel', () => {
    const bitmap = new Bitmap(40, 30);
    expect(bitmap.isOpaque(bitmap.bounds)).toBe(true);
    bitmap.setPixel(30, 20, rgba8(0, 0, 0, 128));
    expect(bitmap.isOpaque(bitmap.bounds)).toBe(false);
    expect(bitmap.isOpaque(pixelRect(0, 0, 30, 30))).toBe(true);
    expect(bitmap.isOpaque(pixelRect(30, 20, 1, 1))).toBe(false);
    expect(bitmap.isOpaque(pixelRect(25, 15, 100, 100))).toBe(false);
    expect(bitmap.isOpaque(EMPTY_RECT)).toBe(true);
    expect(bitmap.isOpaque(pixelRect(50, 50, 5, 5))).toBe(true);
  });

  it('The shared size budget accepts 8K and rejects hostile dimensions', () => {
    expect(Bitmap.maximumDimension).toBe(20_000);
    expect(Bitmap.maximumPixelCount).toBe(33_554_432);
    expect(Bitmap.isSizeSupported(7_680, 4_320)).toBe(true);
    expect(Bitmap.isSizeSupported(8_192, 4_096)).toBe(true);
    expect(Bitmap.isSizeSupported(20_001, 1)).toBe(false);
    expect(Bitmap.isSizeSupported(8_193, 4_096)).toBe(false);
    expect(Bitmap.isSizeSupported(Number.MAX_SAFE_INTEGER, 2)).toBe(false);
    expect(Bitmap.isSizeSupported(0, 100)).toBe(false);
    expect(Bitmap.isSizeSupported(1.5, 100)).toBe(false);
    expect(Bitmap.isSizeSupported(NaN, 100)).toBe(false);
  });

  it('The pixel initializer rejects unsupported and overflowing sizes', () => {
    expect(() => Bitmap.fromBuffer(20_001, 1, new ArrayBuffer(0))).toThrow(RangeError);
    expect(() => Bitmap.fromBuffer(Number.MAX_SAFE_INTEGER, 2, new ArrayBuffer(0))).toThrow(
      RangeError,
    );
    expect(() => Bitmap.fromBuffer(2, 2, new ArrayBuffer(15))).toThrow(RangeError);
  });

  it('A new bitmap is uniformly filled', () => {
    const bitmap = new Bitmap(4, 3, WHITE);
    expect(bitmap.words.length).toBe(12);
    expect(bitmap.words.every((p) => p === WHITE)).toBe(true);
  });

  it('Out-of-bounds writes are ignored, not crashes', () => {
    const bitmap = new Bitmap(4, 4);
    bitmap.setPixel(-1, 0, BLACK);
    bitmap.setPixel(4, 0, BLACK);
    bitmap.setPixel(99, 99, BLACK);
    expect(bitmap.words.every((p) => p === WHITE)).toBe(true);
    expect(bitmap.pixelAt(-1, 0)).toBeUndefined();
  });

  it('extract then restore is lossless: the undo contract', () => {
    const bitmap = new Bitmap(8, 8);
    fillRect(bitmap, pixelRect(2, 2, 4, 4), BLACK);
    const before = bitmap.clone();
    const patch = bitmap.extract(pixelRect(1, 1, 6, 6));
    floodFill(bitmap, point(3, 3), rgba8(255, 0, 0));
    expect(bitmap.equals(before)).toBe(false);
    bitmap.restorePatch(patch);
    expect(bitmap.equals(before)).toBe(true);
  });

  it('Restoring a rect from another bitmap matches extract then restore', () => {
    const random = new SprayRandom(0, 0xb174a9);
    const below = (n: number): number => random.next()[1] % n;
    // The same size is what undo and Escape use; the others pin the clipping.
    for (const [width, height] of [
      [13, 9],
      [9, 13],
      [20, 4],
    ] as const) {
      const source = noise(random, width, height);
      for (let i = 0; i < 200; i++) {
        const target = noise(random, 13, 9);
        const rect = pixelRect(below(30) - 8, below(30) - 8, below(24), below(24));
        const viaPatch = target.clone();
        viaPatch.restorePatch(source.extract(rect));
        target.restoreFrom(source, rect);
        expect(target.equals(viaPatch)).toBe(true);
      }
    }
  });

  it('extract clips to bounds instead of reading past the edge', () => {
    const patch = new Bitmap(4, 4).extract(pixelRect(2, 2, 10, 10));
    expect(patch.rect).toEqual(pixelRect(2, 2, 2, 2));
    expect(patch.pixels.length).toBe(4);
  });

  it('Compositing skips fully transparent source pixels', () => {
    const dst = new Bitmap(4, 4);
    const src = new Bitmap(2, 2, CLEAR);
    src.setPixel(0, 0, BLACK);
    dst.composite(src, point(1, 1));
    expect(dst.pixelAt(1, 1)).toBe(BLACK);
    expect(dst.pixelAt(2, 2)).toBe(WHITE);
  });

  it('A clone shares nothing, and both views share one buffer', () => {
    const bitmap = new Bitmap(2, 2);
    const copy = bitmap.clone();
    copy.setPixel(0, 0, BLACK);
    expect(bitmap.pixelAt(0, 0)).toBe(WHITE);
    expect([...copy.data.slice(0, 4)]).toEqual([0, 0, 0, 255]);
  });
});

describe('ImageData conversion', () => {
  it('Round-trips every premultiplied pixel that can exist', () => {
    // Alpha down, value across: all 32,896 legal (value, alpha) pairs.
    const bitmap = new Bitmap(256, 256, CLEAR);
    for (let a = 0; a < 256; a++) {
      for (let v = 0; v <= a; v++) bitmap.setPixel(v, a, rgba8(v, a - v, v >> 1, a));
    }
    expect(fromImageData(toImageData(bitmap)).equals(bitmap)).toBe(true);
  });

  it('Alpha 0 is all zero and alpha 1 keeps full channels', () => {
    const straight = new Uint8ClampedArray([255, 128, 7, 0, 255, 0, 127, 1]);
    const bitmap = fromImageData({ width: 2, height: 1, data: straight });
    expect(bitmap.pixelAt(0, 0)).toBe(CLEAR);
    expect(bitmap.pixelAt(1, 0)).toBe(rgba8(1, 0, 0, 1));
    expect([...toImageData(bitmap).data]).toEqual([0, 0, 0, 0, 255, 0, 0, 1]);
  });

  it('Converts only the rect asked for, clipped', () => {
    const bitmap = new Bitmap(4, 4);
    bitmap.setPixel(3, 3, BLACK);
    const image = toImageData(bitmap, pixelRect(2, 3, 9, 9));
    expect([image.width, image.height]).toEqual([2, 1]);
    expect([...image.data]).toEqual([255, 255, 255, 255, 0, 0, 0, 255]);
  });

  it('Rejects data that does not fit the size', () => {
    expect(() => fromImageData({ width: 2, height: 2, data: new Uint8ClampedArray(15) })).toThrow(
      RangeError,
    );
  });
});

describe('Spray random numbers', () => {
  it('Is SplitMix64, bit for bit', () => {
    const mask = (1n << 64n) - 1n;
    for (const seed of [0n, 0x5eed1234abcd0f0fn, mask, 0x00000001ffffffffn]) {
      let state = seed;
      const random = new SprayRandom(Number(seed >> 32n), Number(seed & 0xffffffffn));
      for (let i = 0; i < 2000; i++) {
        state = (state + 0x9e3779b97f4a7c15n) & mask;
        let z = state;
        z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & mask;
        z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & mask;
        z ^= z >> 31n;
        const [high, low] = random.next();
        expect((BigInt(high) << 32n) | BigInt(low)).toBe(z);
      }
    }
  });

  it('Stays inside 0 up to 1', () => {
    const random = new SprayRandom();
    let sum = 0;
    for (let i = 0; i < 10_000; i++) {
      const value = random.unitInterval();
      expect(value >= 0 && value < 1).toBe(true);
      sum += value;
    }
    expect(sum / 10_000).toBeCloseTo(0.5, 1);
  });
});
