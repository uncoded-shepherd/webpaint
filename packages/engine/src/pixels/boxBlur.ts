import type { Rgba8 } from './rgba.ts';

/**
 * Two box passes over premultiplied pixels. The window shrinks at the border
 * rather than counting the missing samples as black, which would draw a dark
 * frame round every image softened to its edge.
 */
export function boxBlur(
  pixels: Uint32Array,
  width: number,
  height: number,
  radius: number,
): Uint32Array {
  if (width <= 0 || height <= 0 || radius <= 0) return pixels;
  const across = new Uint32Array(pixels.length);
  for (let y = 0; y < height; y++) blurLine(pixels, across, y * width, 1, width, radius);
  const out = new Uint32Array(pixels.length);
  for (let x = 0; x < width; x++) blurLine(across, out, x, width, height, radius);
  return out;
}

/** One row or column, with running sums so the cost does not depend on the radius. */
function blurLine(
  source: Uint32Array,
  target: Uint32Array,
  start: number,
  stride: number,
  length: number,
  radius: number,
): void {
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  let count = 0;
  const slide = (at: number, sign: 1 | -1): void => {
    if (at < 0 || at >= length) return;
    const p: Rgba8 = source[start + at * stride]!;
    r += sign * (p & 255);
    g += sign * ((p >>> 8) & 255);
    b += sign * ((p >>> 16) & 255);
    a += sign * (p >>> 24);
    count += sign;
  };
  for (let at = 0; at < radius; at++) slide(at, 1);
  for (let at = 0; at < length; at++) {
    slide(at + radius, 1);
    slide(at - radius - 1, -1);
    const half = count >> 1;
    target[start + at * stride] =
      ((((a + half) / count) << 24) |
        (((b + half) / count) << 16) |
        (((g + half) / count) << 8) |
        ((r + half) / count)) >>>
      0;
  }
}
