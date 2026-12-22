import type { PixelPoint, PointerButton, Rgba8, ToolSettings } from '../src/index.ts';
import { Bitmap, PaintEngine, WHITE, colourFromHex, point } from '../src/index.ts';
import type { PaintColour } from '../src/index.ts';

export const hex = (value: string): PaintColour => {
  const colour = colourFromHex(value);
  if (!colour) throw new Error(`not a colour: ${value}`);
  return colour;
};

/** An engine over a blank canvas. */
export const engineWith = (
  settings: Partial<ToolSettings> = {},
  width = 32,
  height = width,
  fill: Rgba8 = WHITE,
): PaintEngine => new PaintEngine(new Bitmap(width, height, fill), { settings });

/** Press at the first point, move through the rest, release without a point. */
export function drag(
  engine: PaintEngine,
  points: readonly PixelPoint[],
  button: PointerButton = 'primary',
): void {
  engine.beginStroke(points[0]!, button);
  for (const p of points.slice(1)) engine.continueStroke(p);
  engine.endStroke();
}

export const at = point;

export function countWhere(bitmap: Bitmap, test: (pixel: Rgba8) => boolean): number {
  let count = 0;
  for (const pixel of bitmap.words) if (test(pixel)) count++;
  return count;
}

/** Whether every pixel outside `rect` is the same in both bitmaps. */
export function sameOutside(
  a: Bitmap,
  b: Bitmap,
  rect: { x: number; y: number; width: number; height: number } | null,
): boolean {
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const inside =
        rect && x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
      if (!inside && a.pixelAt(x, y) !== b.pixelAt(x, y)) return false;
    }
  }
  return true;
}
