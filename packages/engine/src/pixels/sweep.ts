// The coverage of a tip moved in a straight line, worked out from the distance to
// the line and not by stamping. Points here may lie between pixels; the middle of
// pixel (3, 4) is the point (3, 4).

import type { PixelPoint, PixelRect } from './geometry.ts';
import { EMPTY_RECT } from './geometry.ts';

export interface Tip {
  /**
   * `soft` fades from near its middle. `rimmed` is round, and only its last pixel
   * fades. `slash` and `backslash` are thin nibs held at 45 degrees.
   */
  readonly shape: 'round' | 'square' | 'soft' | 'rimmed' | 'slash' | 'backslash';
  readonly size: number;
  /** Full coverage or none, for pixel art. A tip that fades is never hard. */
  readonly isHard: boolean;
}

/** One byte for each pixel of a canvas. */
export interface CoverageMap {
  readonly values: Uint8Array;
  readonly width: number;
  readonly height: number;
}

/** The rect of pixels a loop touched, grown one pixel at a time without allocating. */
export class Extent {
  private minX = Infinity;
  private minY = Infinity;
  private maxX = -1;
  private maxY = -1;

  add(x: number, y: number): void {
    if (x < this.minX) this.minX = x;
    if (x > this.maxX) this.maxX = x;
    if (y < this.minY) this.minY = y;
    if (y > this.maxY) this.maxY = y;
  }
  get rect(): PixelRect {
    const { minX, minY, maxX, maxY } = this;
    return maxX < 0
      ? EMPTY_RECT
      : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
  }
}

/** A hard round tip leaves its corners out as `Brush` does, or 3 px would be a square. */
const hardLimit = ({ shape, size }: Tip): number => (shape !== 'round' || size < 2 ? 0.5 : 0.75);

/**
 * A slanted nib of a size fills the box of that size from corner to corner: from its
 * middle to one end, and how thick it is. Never under a pixel, or a line drawn along
 * the nib would have holes.
 */
export function slantedNib(
  shape: 'slash' | 'backslash',
  size: number,
): { readonly end: PixelPoint; readonly thickness: number } {
  const thickness = Math.max(1, size / 8);
  const reach = (size - thickness) / 2;
  return { end: { x: reach, y: shape === 'slash' ? -reach : reach }, thickness };
}

/** The part of a soft tip's radius that covers in full, squared. */
const SOFT_CORE = 0.0625;

/**
 * How much a soft tip covers, by the square of the distance as a part of the radius.
 * Level at both ends, so that a stroke shows neither a rim nor a ridge.
 */
export function softCoverage(part: number): number {
  const t = Math.min(1, Math.max(0, (1 - part) / (1 - SOFT_CORE)));
  return t * t * (3 - 2 * t);
}

/** From a point to the line from (ax, ay) along (vx, vy), squared. */
function squaredToLine(
  qx: number,
  qy: number,
  ax: number,
  ay: number,
  vx: number,
  vy: number,
): number {
  const px = qx - ax;
  const py = qy - ay;
  const t = Math.min(1, Math.max(0, (px * vx + py * vy) / (vx * vx + vy * vy || 1)));
  const dx = px - t * vx;
  const dy = py - t * vy;
  return dx * dx + dy * dy;
}

/**
 * From a point to what a slanted nib sweeps, squared: the nib from (-ex, -ey) to
 * (ex, ey), moved along (vx, vy). 0 inside. Moved along itself, or not at all, the
 * nib sweeps only a line, and its sides are all there is.
 */
function squaredToParallelogram(
  qx: number,
  qy: number,
  vx: number,
  vy: number,
  ex: number,
  ey: number,
): number {
  const area = vx * ey - vy * ex;
  if (Math.abs(area) > 1e-9) {
    const along = (qx * ey - qy * ex) / area;
    const across = (vx * qy - vy * qx) / area;
    if (along >= 0 && along <= 1 && across >= -1 && across <= 1) return 0;
  }
  return Math.min(
    squaredToLine(qx, qy, -ex, -ey, vx, vy),
    squaredToLine(qx, qy, ex, ey, vx, vy),
    squaredToLine(qx, qy, -ex, -ey, 2 * ex, 2 * ey),
    squaredToLine(qx, qy, vx - ex, vy - ey, 2 * ex, 2 * ey),
  );
}

/**
 * Raise the map to the coverage of a tip moved from `a` to `b`, and return what
 * rose. Each pixel keeps the highest value it has had, so short pieces laid end to
 * end add up to one clean edge: composited over one another, their partial edges
 * would darken where the pieces meet.
 */
export function sweepTip(map: CoverageMap, tip: Tip, a: PixelPoint, b: PixelPoint): PixelRect {
  const { values, width, height } = map;
  const half = tip.size / 2;
  const canBeHard = tip.shape !== 'soft' && tip.shape !== 'rimmed';
  const limit = tip.isHard && canBeHard ? hardLimit(tip) : 0;
  const nib =
    tip.shape === 'slash' || tip.shape === 'backslash' ? slantedNib(tip.shape, tip.size) : null;
  // The distance at which half a pixel is covered.
  const isRimmed = tip.shape === 'rimmed' ? tip.size > 1 : tip.shape === 'soft' && tip.size === 3;
  const edge = nib ? nib.thickness / 2 : isRimmed ? half - 0.5 : half;
  // A smaller tip has no room to fade in: a slanted line would come out as beads.
  const isSoft = tip.shape === 'soft' && tip.size > 3;
  const area = half * half;

  // An even tip has its middle between two pixels.
  const shift = tip.size % 2 === 0 ? 0.5 : 0;
  const ax = a.x - shift;
  const ay = a.y - shift;
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const length = Math.sqrt(vx * vx + vy * vy);
  // Two pixels are too few for a circle: a dot of four grey pixels is no dot.
  const isSquare =
    tip.shape === 'square' ||
    (tip.shape !== 'rimmed' && nib === null && tip.size === 2 && length === 0);
  const ux = length > 0 ? vx / length : 0;
  const uy = length > 0 ? vy / length : 0;
  // How far the swept shape reaches to either side of the line.
  const side = nib
    ? Math.abs(nib.end.x * uy - nib.end.y * ux) + edge
    : isSquare && length > 0
      ? half * (Math.abs(ux) + Math.abs(uy))
      : edge;

  const top = Math.max(0, Math.ceil(ay + Math.min(0, vy) - half - 0.5));
  const bottom = Math.min(height - 1, Math.floor(ay + Math.max(0, vy) + half + 0.5));
  const left = Math.max(0, Math.ceil(ax + Math.min(0, vx) - half - 0.5));
  const right = Math.min(width - 1, Math.floor(ax + Math.max(0, vx) + half + 0.5));
  // Each row walks only the band round the line: the box of a long diagonal is
  // most of the canvas. The extra pixel is for rounding.
  const spread = vy === 0 ? Infinity : ((side + 0.5) * length) / Math.abs(vy) + 1;
  const slope = vy === 0 ? 0 : vx / vy;
  const inner = edge > 0.5 ? (edge - 0.5) ** 2 : 0;
  const outer = (edge + 0.5) ** 2;
  const raised = new Extent();

  for (let y = top; y <= bottom; y++) {
    const qy = y - ay;
    let from = left;
    let to = right;
    if (vy !== 0) {
      const middle = ax + qy * slope;
      from = Math.max(left, Math.ceil(middle - spread));
      to = Math.min(right, Math.floor(middle + spread));
    }
    const row = y * width;
    for (let x = from; x <= to; x++) {
      const i = row + x;
      const old = values[i]!;
      if (old === 255) continue;
      const qx = x - ax;
      let coverage: number;
      if (nib) {
        const squared = squaredToParallelogram(qx, qy, vx, vy, nib.end.x, nib.end.y);
        if (squared >= outer) continue;
        coverage = squared <= inner ? 1 : edge + 0.5 - Math.sqrt(squared);
      } else if (isSquare) {
        // Where the tip is nearest: there its leading corner points at the pixel.
        let along = 0;
        if (length > 0) {
          along = (qx * Math.sign(ux) + qy * Math.sign(uy)) / (Math.abs(ux) + Math.abs(uy));
        }
        const at = Math.min(length, Math.max(0, along));
        coverage = side + 0.5 - Math.abs(qx * uy - qy * ux);
        if (at !== along || length === 0) {
          const reach = Math.max(Math.abs(qx - at * ux), Math.abs(qy - at * uy));
          // Still held between the two sides, so that the end of one piece does
          // not stand out from the next.
          coverage = Math.min(coverage, half + 0.5 - reach);
        }
      } else {
        const at = Math.min(length, Math.max(0, qx * ux + qy * uy));
        const dx = qx - at * ux;
        const dy = qy - at * uy;
        const squared = dx * dx + dy * dy;
        // Most pixels are well inside or outside, and need no square root.
        if (squared >= outer) continue;
        if (isSoft) coverage = softCoverage(squared / area);
        else coverage = squared <= inner ? 1 : edge + 0.5 - Math.sqrt(squared);
      }
      // The sums above are not exact, and a value a hair under a half must not
      // leave a hole in a hard line.
      const value =
        limit > 0
          ? coverage >= limit - 1e-9
            ? 255
            : 0
          : coverage >= 1
            ? 255
            : Math.floor(coverage * 255 + 0.5);
      if (value > old) {
        values[i] = value;
        raised.add(x, y);
      }
    }
  }
  return raised.rect;
}
