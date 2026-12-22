import type { PixelPoint, PixelSize } from '../pixels/geometry.ts';
import { point } from '../pixels/geometry.ts';
import { clamp, roundAway } from '../pixels/numbers.ts';

/** The nearest crossing of the alignment grid, held on the canvas. A grid of 0 or 1 is off. */
export function snapToGrid(p: PixelPoint, grid: number, canvas: PixelSize): PixelPoint {
  if (grid <= 1) return p;
  const axis = (v: number, limit: number): number => clamp(roundAway(v / grid) * grid, 0, limit);
  return point(axis(p.x, canvas.width), axis(p.y, canvas.height));
}

/**
 * The far corner of a drag, snapped. A drag covers both of its corner pixels, so
 * a corner past the origin lands on the last pixel before the line: that makes
 * two boxes drawn to the same line share an edge and not overlap by one.
 */
export function snapDragEnd(
  end: PixelPoint,
  origin: PixelPoint,
  grid: number,
  canvas: PixelSize,
): PixelPoint {
  if (grid <= 1) return end;
  const axis = (v: number, start: number, limit: number): number => {
    if (v < start) return Math.min(Math.max(0, roundAway(v / grid) * grid), start);
    const line = roundAway((v + 1) / grid) * grid;
    return Math.min(Math.max(start, line - 1), limit - 1);
  };
  return point(axis(end.x, origin.x, canvas.width), axis(end.y, origin.y, canvas.height));
}

/** What Shift does to a drag: 45-degree steps for a line, equal sides for a box. */
export function constrainDrag(origin: PixelPoint, to: PixelPoint, isLine: boolean): PixelPoint {
  const dx = to.x - origin.x;
  const dy = to.y - origin.y;
  const wide = Math.abs(dx);
  const tall = Math.abs(dy);
  if (isLine) {
    // 2 in 5 is about 22 degrees, halfway to the next step.
    if (tall * 5 < wide * 2) return point(to.x, origin.y);
    if (wide * 5 < tall * 2) return point(origin.x, to.y);
  }
  const side = Math.max(wide, tall);
  return point(origin.x + (dx < 0 ? -side : side), origin.y + (dy < 0 ? -side : side));
}

/** What Shift does to a clone stroke: hold the longer axis, straight through the press. */
export const lockAxis = (origin: PixelPoint, to: PixelPoint): PixelPoint =>
  Math.abs(to.x - origin.x) >= Math.abs(to.y - origin.y)
    ? point(to.x, origin.y)
    : point(origin.x, to.y);
