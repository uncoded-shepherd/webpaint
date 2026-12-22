import type { PaintColour } from '@app/engine';
import { Bitmap, colourToPixel } from '@app/engine';

/**
 * Composite over an opaque matte, for formats that cannot carry alpha. An opaque
 * bitmap is already flat and comes back as it is, not as a second copy.
 */
export function flattened(bitmap: Bitmap, matte: PaintColour): Bitmap {
  if (bitmap.isOpaque(bitmap.bounds)) return bitmap;
  // A see-through Colour 2 still has to end up opaque.
  const flat = new Bitmap(bitmap.width, bitmap.height, colourToPixel({ ...matte, alpha: 1 }));
  flat.composite(bitmap, { x: 0, y: 0 });
  return flat;
}
