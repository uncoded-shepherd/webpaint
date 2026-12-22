/**
 * One pixel: premultiplied sRGB RGBA8 packed as `a<<24 | b<<16 | g<<8 | r`,
 * unsigned. On a little-endian machine that is the byte order of the bitmap's
 * storage (and of ImageData), so a pixel moves with one 32-bit read or write
 * and two pixels compare with `===`.
 */
export type Rgba8 = number;

if (new Uint8Array(new Uint32Array([1]).buffer)[0] !== 1) {
  throw new Error('This engine needs a little-endian machine.');
}

/** Pack channels that are already premultiplied. */
export function rgba8(r: number, g: number, b: number, a = 255): Rgba8 {
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

export const CLEAR: Rgba8 = 0;
export const BLACK: Rgba8 = rgba8(0, 0, 0);
export const WHITE: Rgba8 = rgba8(255, 255, 255);

export const redOf = (p: Rgba8): number => p & 255;
export const greenOf = (p: Rgba8): number => (p >>> 8) & 255;
export const blueOf = (p: Rgba8): number => (p >>> 16) & 255;
export const alphaOf = (p: Rgba8): number => p >>> 24;

/** Channel-wise blend of two premultiplied pixels: `t` 0 is `from`, 255 is `to`. */
export function lerpPixel(from: Rgba8, to: Rgba8, t: number): Rgba8 {
  if (t === 0) return from;
  if (t === 255) return to;
  const inv = 255 - t;
  const r = (((from & 255) * inv + (to & 255) * t + 127) / 255) | 0;
  const g = ((((from >>> 8) & 255) * inv + ((to >>> 8) & 255) * t + 127) / 255) | 0;
  const b = ((((from >>> 16) & 255) * inv + ((to >>> 16) & 255) * t + 127) / 255) | 0;
  const a = (((from >>> 24) * inv + (to >>> 24) * t + 127) / 255) | 0;
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

/**
 * Source-over. The +127 rounds to nearest instead of truncating, which keeps
 * long stroke chains from drifting darker over repeated compositing.
 */
export function compositeOver(src: Rgba8, dst: Rgba8): Rgba8 {
  const sa = src >>> 24;
  if (sa === 255) return src;
  if (sa === 0) return dst;
  const inv = 255 - sa;
  let r = (src & 255) + ((((dst & 255) * inv + 127) / 255) | 0);
  let g = ((src >>> 8) & 255) + (((((dst >>> 8) & 255) * inv + 127) / 255) | 0);
  let b = ((src >>> 16) & 255) + (((((dst >>> 16) & 255) * inv + 127) / 255) | 0);
  const a = sa + ((((dst >>> 24) * inv + 127) / 255) | 0);
  if (r > 255) r = 255;
  if (g > 255) g = 255;
  if (b > 255) b = 255;
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

/** Scale a pixel by a 0-255 coverage. */
export function withCoverage(pixel: Rgba8, coverage: number): Rgba8 {
  if (coverage === 255) return pixel;
  if (coverage === 0) return CLEAR;
  const r = (((pixel & 255) * coverage + 127) / 255) | 0;
  const g = ((((pixel >>> 8) & 255) * coverage + 127) / 255) | 0;
  const b = ((((pixel >>> 16) & 255) * coverage + 127) / 255) | 0;
  const a = (((pixel >>> 24) * coverage + 127) / 255) | 0;
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

/** The straight-alpha pixel, in the same packing. */
export function unpremultiply(pixel: Rgba8): Rgba8 {
  const a = pixel >>> 24;
  if (a === 0 || a === 255) return pixel;
  const half = a >>> 1;
  const r = Math.min(255, (((pixel & 255) * 255 + half) / a) | 0);
  const g = Math.min(255, ((((pixel >>> 8) & 255) * 255 + half) / a) | 0);
  const b = Math.min(255, ((((pixel >>> 16) & 255) * 255 + half) / a) | 0);
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

/** The premultiplied pixel for a straight-alpha one in the same packing. */
export function premultiply(straight: Rgba8): Rgba8 {
  const a = straight >>> 24;
  if (a === 255) return straight;
  if (a === 0) return CLEAR;
  const r = (((straight & 255) * a + 127) / 255) | 0;
  const g = ((((straight >>> 8) & 255) * a + 127) / 255) | 0;
  const b = ((((straight >>> 16) & 255) * a + 127) / 255) | 0;
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}
