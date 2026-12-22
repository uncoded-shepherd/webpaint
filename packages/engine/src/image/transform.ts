import type { PaintColour } from '../colour/paintColour.ts';
import { notBuilt } from '../notBuilt.ts';
import type { Bitmap } from '../pixels/bitmap.ts';
import type { PixelRect, PixelSize } from '../pixels/geometry.ts';

// Whole-image operations. Each returns a new bitmap and leaves its input alone,
// so they run the same inline and in the heavy worker. `null` means the result
// would be too large, or that there is nothing to do.

/** Degrees clockwise. */
export type QuarterTurn = 90 | 180 | 270;
export type Scaling = 'nearest' | 'smooth';

export function flippedHorizontally(_bitmap: Bitmap): Bitmap {
  return notBuilt('flippedHorizontally');
}
export function flippedVertically(_bitmap: Bitmap): Bitmap {
  return notBuilt('flippedVertically');
}
export function turned(_bitmap: Bitmap, _turn: QuarterTurn): Bitmap {
  return notBuilt('turned');
}
/** Any angle, clockwise; grows the canvas and fills the corners. */
export function rotated(_bitmap: Bitmap, _degrees: number, _fill: PaintColour): Bitmap | null {
  return notBuilt('rotated');
}
export function skewed(
  _bitmap: Bitmap,
  _horizontalDegrees: number,
  _verticalDegrees: number,
  _fill: PaintColour,
): Bitmap | null {
  return notBuilt('skewed');
}
export function scaled(_bitmap: Bitmap, _size: PixelSize, _scaling: Scaling): Bitmap | null {
  return notBuilt('scaled');
}
export function cropped(_bitmap: Bitmap, _rect: PixelRect): Bitmap | null {
  return notBuilt('cropped');
}
/** Change the canvas size, keeping the pixels at the top left. */
export function resizedCanvas(_bitmap: Bitmap, _size: PixelSize, _fill: PaintColour): Bitmap {
  return notBuilt('resizedCanvas');
}
/** `null` when there is no uniform border to take off. */
export function trimmedBorder(_bitmap: Bitmap, _tolerance?: number): Bitmap | null {
  return notBuilt('trimmedBorder');
}
