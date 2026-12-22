import { scaled } from '../image/transform.ts';
import { Bitmap } from '../pixels/bitmap.ts';
import type { PixelPoint, PixelRect } from '../pixels/geometry.ts';

/**
 * Content lifted or pasted and not yet written down. The view draws `bitmap` at
 * `frame`, on top of the canvas; the canvas itself does not contain it.
 */
export interface FloatingSelection {
  /** The pixels it arrived with. Every resize renders from these, never from itself. */
  readonly original: Bitmap;
  readonly frame: PixelRect;
  /** `original` at the size of `frame`. May be a coarse preview while a handle is dragged. */
  readonly bitmap: Bitmap;
}

export const floatingAt = (bitmap: Bitmap, { x, y }: PixelPoint): FloatingSelection => ({
  original: bitmap,
  frame: { x, y, width: bitmap.width, height: bitmap.height },
  bitmap,
});

/** Never renders again: moving costs nothing at any size. */
export const movedTo = (floating: FloatingSelection, { x, y }: PixelPoint): FloatingSelection => ({
  ...floating,
  frame: { ...floating.frame, x, y },
});

/**
 * Take a new frame and leave the pixels for `settledFloating`. Rendering a large
 * paste on every pointer move would drop frames. A frame too large for any
 * picture is not taken.
 */
export const stretchedTo = (floating: FloatingSelection, frame: PixelRect): FloatingSelection =>
  Bitmap.isSizeSupported(frame.width, frame.height) ? { ...floating, frame } : floating;

/** The same content with `bitmap` rendered at the size of its frame. */
export function settledFloating(floating: FloatingSelection): FloatingSelection {
  const { original, frame, bitmap } = floating;
  const fits = (at: Bitmap): boolean => at.width === frame.width && at.height === frame.height;
  if (fits(bitmap)) return floating;
  // Back at its first size it is the first pixels, not a copy of a copy.
  if (fits(original)) return { ...floating, bitmap: original };
  return { ...floating, bitmap: scaled(original, frame, 'smooth') ?? original };
}
