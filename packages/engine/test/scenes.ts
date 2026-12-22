import type { Rgba8 } from '../src/index.ts';
import { Bitmap, CLEAR, blueOf, greenOf, redOf, rgba8 } from '../src/index.ts';

/** Whether a point is inside. */
export type Area = (x: number, y: number) => boolean;

export interface Ink {
  readonly colour: Rgba8;
  readonly area: Area;
}

export const line =
  (x0: number, y0: number, x1: number, y1: number, wide: number): Area =>
  (x, y) => {
    const [dx, dy] = [x1 - x0, y1 - y0];
    const along = ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy);
    const t = Math.min(1, Math.max(0, along));
    return Math.hypot(x - x0 - t * dx, y - y0 - t * dy) <= wide / 2;
  };

export const ring =
  (cx: number, cy: number, radius: number, wide: number): Area =>
  (x, y) =>
    Math.abs(Math.hypot(x - cx, y - cy) - radius) <= wide / 2;

export const anyOf =
  (...areas: readonly Area[]): Area =>
  (x, y) =>
    areas.some((area) => area(x, y));

/** Letters with an inside: a ring with a stem, and a ring with a bar and a gap. */
export const letterD = (x: number, y: number, size: number, wide: number): Area =>
  anyOf(ring(x, y, size, wide), line(x + size, y - 2.6 * size, x + size, y + size, wide));
export const letterE = (x: number, y: number, size: number, wide: number): Area =>
  anyOf(
    (px, py) => ring(x, y, size, wide)(px, py) && !(px > x && py > y && py < y + size * 0.6),
    line(x - size, y, x + size, y, wide),
  );

const FINE = 8;
/** Inks as smooth edges draw them, over nothing: each pixel as much as they cover. */
export function drawn(width: number, height: number, inks: readonly Ink[]): Bitmap {
  const out = new Bitmap(width, height, CLEAR);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let [r, g, b, a] = [0, 0, 0, 0];
      for (let n = 0; n < FINE * FINE; n++) {
        const px = x + ((n % FINE) + 0.5) / FINE;
        const py = y + (Math.floor(n / FINE) + 0.5) / FINE;
        const ink = inks.findLast(({ area }) => area(px, py));
        if (!ink) continue;
        r += redOf(ink.colour);
        g += greenOf(ink.colour);
        b += blueOf(ink.colour);
        a += 255;
      }
      const mean = (sum: number): number => Math.round(sum / (FINE * FINE));
      out.setPixel(x, y, rgba8(mean(r), mean(g), mean(b), mean(a)));
    }
  }
  return out;
}

/** What it looks like on a page of one color. */
export function over(top: Bitmap, page: Rgba8): Bitmap {
  const out = top.clone();
  out.words.forEach((pixel, i) => {
    const rest = 255 - (pixel >>> 24);
    const on = (above: number, below: number): number => above + Math.round((below * rest) / 255);
    out.words[i] = rgba8(
      on(redOf(pixel), redOf(page)),
      on(greenOf(pixel), greenOf(page)),
      on(blueOf(pixel), blueOf(page)),
      255,
    );
  });
  return out;
}

/** What most JPEGs keep: every pixel's lightness, and one color for each two by two. */
export function colorAtHalf(bitmap: Bitmap): Bitmap {
  const out = bitmap.clone();
  const light = (pixel: Rgba8): number =>
    0.299 * redOf(pixel) + 0.587 * greenOf(pixel) + 0.114 * blueOf(pixel);
  for (let y = 0; y < bitmap.height; y++) {
    for (let x = 0; x < bitmap.width; x++) {
      const four = [0, 1, 2, 3].map(
        (n) => bitmap.pixelAt((x & ~1) + (n & 1), (y & ~1) + (n >> 1)) ?? 0,
      );
      const own = light(bitmap.pixelAt(x, y)!);
      const mixed = (of: (pixel: Rgba8) => number): number => {
        const tint = four.reduce((sum, pixel) => sum + of(pixel) - light(pixel), 0) / 4;
        return Math.min(255, Math.max(0, Math.round(own + tint)));
      };
      out.setPixel(x, y, rgba8(mixed(redOf), mixed(greenOf), mixed(blueOf)));
    }
  }
  return out;
}

/** The most any channel of a pixel is off, for every pixel. */
export const errors = (a: Bitmap, b: Bitmap): number[] =>
  Array.from(a.words, (pixel, i) => {
    const other = b.words[i]!;
    return Math.max(
      Math.abs(redOf(pixel) - redOf(other)),
      Math.abs(greenOf(pixel) - greenOf(other)),
      Math.abs(blueOf(pixel) - blueOf(other)),
      Math.abs((pixel >>> 24) - (other >>> 24)),
    );
  });
