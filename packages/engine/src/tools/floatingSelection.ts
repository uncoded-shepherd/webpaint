import type { Bitmap } from '../pixels/bitmap.ts';
import type { PixelRect } from '../pixels/geometry.ts';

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
