import { describe, expect, it } from 'vitest';
import {
  BLACK,
  Bitmap,
  CLEAR,
  COLOUR_WHITE,
  WHITE,
  alphaOf,
  cropped,
  flippedHorizontally,
  flippedVertically,
  paintColour,
  pixelRect,
  redOf,
  resizedCanvas,
  rgba8,
  rotated,
  scaled,
  skewed,
  trimmedBorder,
  turned,
} from '../src/index.ts';
import { canvasGrown } from '../src/image/transform.ts';
import { SprayRandom } from '../src/pixels/sprayRandom.ts';
import { countWhere, hex } from './helpers.ts';

const RED = rgba8(255, 0, 0);
const GREEN = rgba8(0, 255, 0);
const FILL = hex('FF0000');

/** Nothing about it is the same after any turn or flip. */
function asymmetric(): Bitmap {
  const bitmap = new Bitmap(6, 4);
  bitmap.setPixel(0, 0, BLACK);
  bitmap.setPixel(5, 0, RED);
  bitmap.setPixel(0, 3, GREEN);
  return bitmap;
}

/** Random premultiplied pixels, every alpha among them. */
function noise(width: number, height: number): Bitmap {
  const random = new SprayRandom(width, height);
  const bitmap = new Bitmap(width, height, CLEAR);
  for (let i = 0; i < bitmap.words.length; i++) {
    const [a, b] = random.next();
    const alpha = a % 256;
    const channel = (shift: number): number => ((b >>> shift) & 255) % (alpha + 1);
    bitmap.words[i] = rgba8(channel(0), channel(8), channel(16), alpha);
  }
  return bitmap;
}

const isPremultiplied = (bitmap: Bitmap): boolean =>
  countWhere(bitmap, (p) => Math.max(p & 255, (p >>> 8) & 255, (p >>> 16) & 255) > alphaOf(p)) ===
  0;

describe('Image transforms', () => {
  it.each([
    ['horizontally', flippedHorizontally],
    ['vertically', flippedVertically],
  ] as const)('Flipping %s twice is the identity', (_, flipped) => {
    const picture = noise(7, 5);
    expect(flipped(picture).equals(picture)).toBe(false);
    expect(flipped(flipped(picture)).equals(picture)).toBe(true);
    expect(picture.equals(noise(7, 5)), 'the input was changed').toBe(true);
  });

  it('A flip moves the markers to the other side', () => {
    const across = flippedHorizontally(asymmetric());
    expect(across.pixelAt(5, 0)).toBe(BLACK);
    expect(across.pixelAt(0, 0)).toBe(RED);
    expect(across.pixelAt(5, 3)).toBe(GREEN);
    const down = flippedVertically(asymmetric());
    expect(down.pixelAt(0, 3)).toBe(BLACK);
    expect(down.pixelAt(5, 3)).toBe(RED);
    expect(down.pixelAt(0, 0)).toBe(GREEN);
  });

  it('Rotating 90 degrees swaps the dimensions, and turns clockwise', () => {
    const right = turned(asymmetric(), 90);
    expect([right.width, right.height]).toEqual([4, 6]);
    expect(right.pixelAt(3, 0)).toBe(BLACK);
    expect(right.pixelAt(3, 5)).toBe(RED);
    expect(right.pixelAt(0, 0)).toBe(GREEN);
    const left = turned(asymmetric(), 270);
    expect(left.pixelAt(0, 5)).toBe(BLACK);
    expect(left.pixelAt(0, 0)).toBe(RED);
    expect(left.pixelAt(3, 5)).toBe(GREEN);
  });

  it('Four 90 degree rotations return the original bit for bit', () => {
    const picture = noise(9, 4);
    let turning = picture;
    for (let i = 0; i < 4; i++) turning = turned(turning, 90);
    expect(turning.equals(picture)).toBe(true);
  });

  it('Clockwise then counter-clockwise cancels out', () => {
    const picture = noise(9, 4);
    expect(turned(turned(picture, 90), 270).equals(picture)).toBe(true);
  });

  it('Rotating 180 degrees equals two 90 degree rotations', () => {
    const picture = noise(9, 4);
    expect(turned(picture, 180).equals(turned(turned(picture, 90), 90))).toBe(true);
  });

  it('Crop extracts exactly the requested region', () => {
    const bitmap = new Bitmap(10, 10);
    bitmap.fill(pixelRect(3, 3, 4, 4), BLACK);
    const found = cropped(bitmap, pixelRect(3, 3, 4, 4))!;
    expect([found.width, found.height]).toEqual([4, 4]);
    expect(found.words.every((p) => p === BLACK)).toBe(true);
    // A region over the edge gives the part that is there.
    expect(cropped(bitmap, pixelRect(-2, 8, 4, 9))!.bounds).toEqual(pixelRect(0, 0, 2, 2));
  });

  it('Growing the canvas keeps the artwork and reveals the fill', () => {
    const bitmap = new Bitmap(4, 4);
    bitmap.setPixel(0, 0, BLACK);
    bitmap.setPixel(3, 3, CLEAR);
    const grown = resizedCanvas(bitmap, { width: 8, height: 8 }, FILL);
    expect(grown.bounds).toEqual(pixelRect(0, 0, 8, 8));
    expect(grown.pixelAt(0, 0)).toBe(BLACK);
    expect(grown.pixelAt(7, 7)).toBe(RED);
    // A transparent pixel does not pick up the fill.
    expect(grown.pixelAt(3, 3)).toBe(CLEAR);
  });

  it('Shrinking the canvas crops rather than scaling', () => {
    const bitmap = new Bitmap(8, 8);
    bitmap.setPixel(1, 1, BLACK);
    const shrunk = resizedCanvas(bitmap, { width: 4, height: 4 }, COLOUR_WHITE);
    expect(shrunk.equals(cropped(bitmap, pixelRect(0, 0, 4, 4))!)).toBe(true);
    expect(shrunk.pixelAt(1, 1)).toBe(BLACK);
  });

  it('Growing to a rect off the top left moves the picture and says how far', () => {
    const picture = noise(5, 4);
    const { canvas, offset } = canvasGrown(picture, pixelRect(-3, -2, 4, 4), FILL)!;
    expect(offset).toEqual({ x: 3, y: 2 });
    expect(canvas.bounds).toEqual(pixelRect(0, 0, 8, 6));
    expect(cropped(canvas, pixelRect(3, 2, 5, 4))!.equals(picture)).toBe(true);
    expect(canvas.pixelAt(0, 0)).toBe(RED);
    expect(canvasGrown(picture, pixelRect(1, 1, 2, 2), FILL)!.canvas).toBe(picture);
    expect(canvasGrown(picture, pixelRect(0, 0, 20_001, 1), FILL)).toBeNull();
  });

  it('Degenerate sizes are rejected instead of crashing', () => {
    const bitmap = new Bitmap(4, 4);
    for (const [width, height] of [
      [0, 10],
      [10, -5],
      [2.5, 4],
      [NaN, 4],
      [Infinity, 4],
    ] as const) {
      expect(scaled(bitmap, { width, height }, 'smooth')).toBeNull();
      expect(scaled(bitmap, { width, height }, 'nearest')).toBeNull();
      expect(resizedCanvas(bitmap, { width, height }, FILL).equals(bitmap)).toBe(true);
    }
    expect(cropped(bitmap, pixelRect(99, 99, 4, 4))).toBeNull();
    for (const degrees of [NaN, Infinity, -Infinity]) {
      expect(rotated(bitmap, degrees, FILL)).toBeNull();
      expect(skewed(bitmap, degrees, 0, FILL)).toBeNull();
      expect(skewed(bitmap, 0, degrees, FILL)).toBeNull();
    }
  });

  it('Transforms reject targets outside the shared raster budget', () => {
    const bitmap = new Bitmap(4, 4);
    const tooWide = { width: Bitmap.maximumDimension + 1, height: 1 };
    expect(scaled(bitmap, tooWide, 'nearest')).toBeNull();
    expect(scaled(bitmap, { width: 8193, height: 4096 }, 'smooth')).toBeNull();
    expect(resizedCanvas(bitmap, tooWide, COLOUR_WHITE).equals(bitmap)).toBe(true);
    expect(rotated(new Bitmap(20_000, 100), 45, COLOUR_WHITE)).toBeNull();
    expect(skewed(new Bitmap(100, 5000), 89, 0, COLOUR_WHITE)).toBeNull();
  });
});

describe('Scaling', () => {
  it('Nearest-neighbor doubling replicates pixels exactly', () => {
    const picture = noise(5, 3);
    const twice = scaled(picture, { width: 10, height: 6 }, 'nearest')!;
    for (let y = 0; y < 6; y++) {
      for (let x = 0; x < 10; x++) {
        expect(twice.pixelAt(x, y)).toBe(picture.pixelAt(x >> 1, y >> 1));
      }
    }
    expect(scaled(twice, { width: 5, height: 3 }, 'nearest')!.equals(picture)).toBe(true);
  });

  it.each(['smooth', 'nearest'] as const)('%s scaling does not flip the image', (scaling) => {
    const bitmap = new Bitmap(64, 64);
    bitmap.fill(pixelRect(0, 0, 64, 16), BLACK);
    bitmap.fill(pixelRect(0, 16, 16, 48), RED);
    const large = scaled(bitmap, { width: 128, height: 128 }, scaling)!;
    expect(large.pixelAt(64, 8)).toBe(BLACK);
    expect(large.pixelAt(8, 100)).toBe(RED);
    expect(large.pixelAt(64, 120)).toBe(WHITE);
  });

  it('Scaling to the same size is a no-op', () => {
    const picture = noise(6, 4);
    const same = scaled(picture, { width: 6, height: 4 }, 'smooth')!;
    expect(same.equals(picture)).toBe(true);
    expect(same).not.toBe(picture);
  });

  it('Shrinking averages, so a thin line fades and does not vanish', () => {
    const bitmap = new Bitmap(40, 40);
    bitmap.fill(pixelRect(21, 0, 1, 40), BLACK);
    const small = scaled(bitmap, { width: 10, height: 10 }, 'smooth')!;
    for (let y = 0; y < 10; y++) expect(redOf(small.pixelAt(5, y)!)).toBe(191);
    expect(small.pixelAt(4, 5)).toBe(WHITE);
    // One pixel is the mean of all.
    const one = scaled(bitmap, { width: 1, height: 1 }, 'smooth')!;
    expect(Math.abs(redOf(one.pixelAt(0, 0)!) - (255 * 39) / 40)).toBeLessThan(1);
  });

  it('A pixel that lies across two new ones gives each its share', () => {
    const bitmap = new Bitmap(3, 1, BLACK);
    bitmap.setPixel(1, 0, WHITE);
    const two = scaled(bitmap, { width: 2, height: 1 }, 'smooth')!;
    expect([...two.words]).toEqual([rgba8(85, 85, 85), rgba8(85, 85, 85)]);
  });

  it('One side can grow while the other shrinks', () => {
    const bitmap = new Bitmap(30, 10);
    bitmap.fill(pixelRect(0, 0, 15, 10), BLACK);
    const bent = scaled(bitmap, { width: 10, height: 37 }, 'smooth')!;
    for (let y = 0; y < 37; y++) {
      expect([bent.pixelAt(2, y), bent.pixelAt(8, y)]).toEqual([BLACK, WHITE]);
    }
  });

  it('A flat color stays that color, and clear stays clear, at any size', () => {
    const color = rgba8(37, 81, 3, 101);
    for (const [width, height] of [
      [1, 1],
      [7, 97],
      [64, 13],
      [131, 200],
    ] as const) {
      const out = scaled(new Bitmap(29, 31, color), { width, height }, 'smooth')!;
      expect(out.words.every((p) => p === color)).toBe(true);
      const none = scaled(new Bitmap(29, 31, CLEAR), { width, height }, 'smooth')!;
      expect(none.words.every((p) => p === CLEAR)).toBe(true);
    }
  });

  it('A transparent neighbor does not darken an edge', () => {
    const bitmap = new Bitmap(8, 8, CLEAR);
    bitmap.fill(pixelRect(0, 0, 4, 8), RED);
    const small = scaled(bitmap, { width: 3, height: 3 }, 'smooth')!;
    const edge = small.pixelAt(1, 1)!;
    expect(alphaOf(edge)).toBe(128);
    expect(redOf(edge)).toBe(128);
  });

  it('No channel ever ends above its alpha', () => {
    const picture = noise(37, 23);
    for (const [width, height] of [
      [5, 60],
      [90, 90],
      [36, 22],
    ] as const) {
      expect(isPremultiplied(scaled(picture, { width, height }, 'smooth')!)).toBe(true);
    }
    expect(isPremultiplied(rotated(picture, 33, paintColour(0.2, 0.9, 0.1, 0.4))!)).toBe(true);
    expect(isPremultiplied(skewed(picture, 20, -10, paintColour(1, 1, 1, 0.3))!)).toBe(true);
  });
});

describe('Rotating by any angle', () => {
  it('Quarter turns are exact, whichever way they are said', () => {
    const picture = noise(7, 4);
    for (const [degrees, turn] of [
      [90, 90],
      [-90, 270],
      [540, 180],
    ] as const) {
      expect(rotated(picture, degrees, FILL)!.equals(turned(picture, turn))).toBe(true);
    }
    expect(rotated(picture, 720, FILL)!.equals(picture)).toBe(true);
  });

  it('Turns clockwise, keeps the middle, and fills the corners', () => {
    const bitmap = new Bitmap(100, 60);
    // A dark band along the top goes to the right on its way round.
    bitmap.fill(pixelRect(0, 0, 100, 15), BLACK);
    const out = rotated(bitmap, 30, FILL)!;
    expect([out.width, out.height]).toEqual([
      Math.ceil(100 * Math.cos(Math.PI / 6) + 30),
      Math.ceil(50 + 60 * Math.cos(Math.PI / 6)),
    ]);
    for (const [x, y] of [
      [0, 0],
      [out.width - 1, 0],
      [0, out.height - 1],
      [out.width - 1, out.height - 1],
    ] as const) {
      expect(out.pixelAt(x, y)).toBe(RED);
    }
    const [cx, cy] = [out.width / 2, out.height / 2];
    expect(out.pixelAt(Math.floor(cx), Math.floor(cy))).toBe(WHITE);
    // The middle of the band was 22 above the center; it is now up and to the right.
    expect(out.pixelAt(Math.round(cx + 11), Math.round(cy - 19))).toBe(BLACK);
    expect(out.pixelAt(Math.round(cx - 11), Math.round(cy + 19))).toBe(WHITE);
    // What is left of the picture covers its area.
    expect(Math.abs(countWhere(out, (p) => p !== RED) - 6000)).toBeLessThan(200);
  });

  it('The edge blends into the fill, so white on white shows no seam', () => {
    const out = rotated(new Bitmap(50, 30), 17, COLOUR_WHITE)!;
    expect(out.words.every((p) => p === WHITE)).toBe(true);
  });

  it('A transparent part of the picture stays transparent', () => {
    const out = rotated(new Bitmap(40, 40, CLEAR), 45, FILL)!;
    expect(out.pixelAt(out.width >> 1, out.height >> 1)).toBe(CLEAR);
    expect(out.pixelAt(0, 0)).toBe(RED);
  });
});

describe('Skewing', () => {
  it('Skewing grows the canvas to fit the sheared image', () => {
    const wide = skewed(new Bitmap(40, 40, BLACK), 30, 0, FILL)!;
    expect([wide.width, wide.height]).toEqual([63, 40]);
    // The top stays, the bottom moves right.
    expect([wide.pixelAt(1, 0), wide.pixelAt(1, 39)]).toEqual([BLACK, RED]);
    expect([wide.pixelAt(61, 0), wide.pixelAt(61, 38)]).toEqual([RED, BLACK]);
    const left = skewed(new Bitmap(40, 40, BLACK), -30, 0, FILL)!;
    expect([left.pixelAt(1, 0), left.pixelAt(1, 38)]).toEqual([RED, BLACK]);
    const tall = skewed(new Bitmap(40, 40, BLACK), 0, 30, FILL)!;
    expect([tall.width, tall.height]).toEqual([40, 63]);
    expect([tall.pixelAt(0, 1), tall.pixelAt(39, 1)]).toEqual([BLACK, RED]);
    const up = skewed(new Bitmap(40, 40, BLACK), 0, -30, FILL)!;
    expect([up.pixelAt(0, 1), up.pixelAt(38, 1)]).toEqual([RED, BLACK]);
  });

  it('Zero skew leaves the image untouched', () => {
    const picture = asymmetric();
    expect(skewed(picture, 0, 0, FILL)!.equals(picture)).toBe(true);
  });

  it('Two slants that fold the image into a line are refused', () => {
    expect(skewed(new Bitmap(40, 40), 45, 45, FILL)).toBeNull();
  });

  it('Both slants together keep the whole picture', () => {
    const out = skewed(new Bitmap(60, 60, BLACK), 20, -25, paintColour(0, 0, 0, 0))!;
    const scale = 1 + Math.tan(Math.PI / 9) * Math.tan((25 * Math.PI) / 180);
    const covered = out.words.reduce((sum, p) => sum + alphaOf(p) / 255, 0);
    expect(Math.abs(covered - 3600 * scale)).toBeLessThan(40);
  });
});

describe('Trimming a border', () => {
  it('Lands on the exact content box, however lopsided the border', () => {
    const bitmap = new Bitmap(40, 30);
    bitmap.fill(pixelRect(5, 21, 4, 8), BLACK);
    const inner = trimmedBorder(bitmap)!;
    expect(inner.bounds).toEqual(pixelRect(0, 0, 4, 8));
    expect(inner.words.every((p) => p === BLACK)).toBe(true);
  });

  it('Tolerates a border that is nearly one color, 6 unless told otherwise', () => {
    const bitmap = new Bitmap(20, 20, rgba8(250, 250, 250));
    bitmap.fill(pixelRect(8, 8, 4, 4), BLACK);
    bitmap.setPixel(3, 3, rgba8(244, 255, 250));
    expect(trimmedBorder(bitmap)!.width).toBe(4);
    expect(trimmedBorder(bitmap, 5)!.width).toBe(9);
    expect(trimmedBorder(bitmap, 0)!.width).toBe(9);
  });

  it('There is nothing to trim without a border, or without a middle', () => {
    const bitmap = new Bitmap(20, 20);
    expect(trimmedBorder(bitmap)).toBeNull();
    expect(trimmedBorder(new Bitmap(1, 1))).toBeNull();
    bitmap.setPixel(0, 0, BLACK);
    bitmap.setPixel(19, 19, BLACK);
    expect(trimmedBorder(bitmap)).toBeNull();
  });
});
