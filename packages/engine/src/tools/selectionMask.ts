import type { PixelPoint, PixelRect } from '../pixels/geometry.ts';
import { rectArea, rectContains } from '../pixels/geometry.ts';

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
