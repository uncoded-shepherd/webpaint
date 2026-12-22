import type { Bitmap } from '../pixels/bitmap.ts';
import type { PixelPoint, PixelRect } from '../pixels/geometry.ts';
import { intersectRects, rectArea, rectContains } from '../pixels/geometry.ts';
import type { Rgba8 } from '../pixels/rgba.ts';

/**
 * The selected region: a box, plus one byte per pixel of it (0 or 255) when the
 * region is not the whole box. `mask` is `null` for a plain rectangle.
 */
export interface Selection {
  readonly bounds: PixelRect;
  readonly mask: Uint8Array | null;
}

/** A mask of the wrong length is dropped rather than read out of step. */
export const createSelection = (bounds: PixelRect, mask: Uint8Array | null = null): Selection => ({
  bounds,
  mask: mask?.length === rectArea(bounds) ? mask : null,
});

export function selectionCoverage({ bounds, mask }: Selection, p: PixelPoint): number {
  if (!rectContains(bounds, p)) return 0;
  return mask ? mask[(p.y - bounds.y) * bounds.width + p.x - bounds.x]! : 255;
}

export const selectionContains = (selection: Selection, p: PixelPoint): boolean =>
  selectionCoverage(selection, p) > 0;

/** Run `transform` over every selected pixel. */
export function mapSelection(
  bitmap: Bitmap,
  { bounds, mask }: Selection,
  transform: (pixel: Rgba8) => Rgba8,
): void {
  if (!mask) {
    bitmap.map(bounds, transform);
    return;
  }
  const clipped = intersectRects(bounds, bitmap.bounds);
  const { words } = bitmap;
  for (let y = clipped.y; y < clipped.y + clipped.height; y++) {
    let from = (y - bounds.y) * bounds.width + clipped.x - bounds.x;
    const start = y * bitmap.width + clipped.x;
    for (let i = start; i < start + clipped.width; i++, from++) {
      if (mask[from] !== 0) words[i] = transform(words[i]!);
    }
  }
}

/** Put a colour into every selected pixel. It replaces, so a clear colour makes a hole. */
export function fillSelection(bitmap: Bitmap, selection: Selection, pixel: Rgba8): void {
  if (selection.mask) mapSelection(bitmap, selection, () => pixel);
  else bitmap.fill(selection.bounds, pixel);
}
