import { Bitmap } from './bitmap.ts';
import type { PixelRect, PixelSize } from './geometry.ts';
import { intersectRects, rectArea } from './geometry.ts';
import { CLEAR, premultiply, unpremultiply } from './rgba.ts';

/** The shape of the browser's ImageData, without needing a browser. Straight alpha. */
export interface StraightImage extends PixelSize {
  readonly data: Uint8ClampedArray<ArrayBuffer>;
}

/**
 * Straight-alpha pixels of `rect` (clipped to the bitmap), ready for
 * `new ImageData(image.data, image.width, image.height)`.
 *
 * This and `fromImageData` are the only two places the alpha format changes.
 */
export function toImageData(bitmap: Bitmap, rect: PixelRect = bitmap.bounds): StraightImage {
  const clipped = intersectRects(rect, bitmap.bounds);
  const buffer = new ArrayBuffer(rectArea(clipped) * 4);
  const out = new Uint32Array(buffer);
  let to = 0;
  for (let y = clipped.y; y < clipped.y + clipped.height; y++) {
    const start = y * bitmap.width + clipped.x;
    for (let i = start; i < start + clipped.width; i++) {
      const pixel = bitmap.words[i]!;
      out[to++] = pixel >>> 24 === 255 ? pixel : unpremultiply(pixel);
    }
  }
  return { width: clipped.width, height: clipped.height, data: new Uint8ClampedArray(buffer) };
}

/** A bitmap from straight-alpha bytes. Throws a RangeError for an unsupported size. */
export function fromImageData(image: PixelSize & { readonly data: ArrayLike<number> }): Bitmap {
  const bitmap = new Bitmap(image.width, image.height, CLEAR);
  if (image.data.length !== bitmap.data.length) {
    throw new RangeError('The pixel data does not match the image size.');
  }
  bitmap.data.set(image.data);
  const { words } = bitmap;
  for (let i = 0; i < words.length; i++) {
    const pixel = words[i]!;
    if (pixel >>> 24 !== 255) words[i] = premultiply(pixel);
  }
  return bitmap;
}
