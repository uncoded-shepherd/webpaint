import type { Bitmap } from '../pixels/bitmap.ts';
import { boxBlur } from '../pixels/boxBlur.ts';
import type { Brush } from '../pixels/brush.ts';
import type { PixelPoint, PixelRect } from '../pixels/geometry.ts';
import { EMPTY_RECT, insetRect, intersectRects } from '../pixels/geometry.ts';
import type { Rgba8 } from '../pixels/rgba.ts';
import { compositeOver, lerpPixel, withCoverage } from '../pixels/rgba.ts';
import type { Selection } from './selectionMask.ts';
import { selectionCoverage } from './selectionMask.ts';

/** The rect of pixels a loop touched, grown one pixel at a time without allocating. */
class Extent {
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

/** Turns the coverage of a stroke into pixels, always from the canvas before it. */
export type Recomposite = (
  canvas: Bitmap,
  before: Bitmap,
  coverage: Uint8Array,
  region: PixelRect,
) => PixelRect;

/**
 * A stroke that keeps the highest coverage each pixel has had and repaints from
 * the canvas before the stroke. Overlapping itself therefore changes nothing,
 * which is the whole point of the highlighter, of cloning and of softening.
 */
export class CoverageStroke {
  private readonly coverage: Uint8Array;
  private readonly canvas: Bitmap;
  private readonly before: Bitmap;
  private readonly brush: Brush;
  private readonly recomposite: Recomposite;
  private last: PixelPoint;

  constructor(
    canvas: Bitmap,
    before: Bitmap,
    brush: Brush,
    recomposite: Recomposite,
    start: PixelPoint,
  ) {
    this.canvas = canvas;
    this.before = before;
    this.brush = brush;
    this.recomposite = recomposite;
    this.coverage = new Uint8Array(canvas.width * canvas.height);
    this.last = start;
  }

  /** Carry on to a point, or make the first mark. Returns what it repainted. */
  to(p: PixelPoint): PixelRect {
    const raised = new Extent();
    let { x, y } = this.last;
    const dx = Math.abs(p.x - x);
    const dy = -Math.abs(p.y - y);
    const sx = x < p.x ? 1 : -1;
    const sy = y < p.y ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.stamp(x, y, raised);
      if (x === p.x && y === p.y) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y += sy;
      }
    }
    this.last = p;
    return this.recomposite(this.canvas, this.before, this.coverage, raised.rect);
  }

  private stamp(cx: number, cy: number, raised: Extent): void {
    const { extent, mask } = this.brush;
    const { width, height } = this.canvas;
    const left = cx + extent.x;
    const top = cy + extent.y;
    const from = Math.max(0, left);
    const to = Math.min(width, left + extent.width);
    for (let y = Math.max(0, top); y < Math.min(height, top + extent.height); y++) {
      const tip = (y - top) * extent.width - left;
      const row = y * width;
      for (let x = from; x < to; x++) {
        const value = mask[tip + x]!;
        if (value > this.coverage[row + x]!) {
          this.coverage[row + x] = value;
          raised.add(x, y);
        }
      }
    }
  }
}

export const highlighterInk =
  (colour: Rgba8): Recomposite =>
  (canvas, before, coverage, region) => {
    for (let y = region.y; y < region.y + region.height; y++) {
      const row = y * canvas.width;
      for (let i = row + region.x; i < row + region.x + region.width; i++) {
        const value = coverage[i]!;
        if (value === 0) continue;
        canvas.words[i] = compositeOver(withCoverage(colour, value), before.words[i]!);
      }
    }
    return region;
  };

/** `offset` is source minus destination. A source off the canvas paints nothing there. */
export const cloneInk =
  (offset: PixelPoint, opacity: number, selection: Selection | null): Recomposite =>
  (canvas, before, coverage, region) =>
    blendTowards(canvas, before, coverage, region, opacity, selection, (x, y) =>
      before.pixelAt(x + offset.x, y + offset.y),
    );

export const softenInk =
  (brushSize: number, strength: number, selection: Selection | null): Recomposite =>
  (canvas, before, coverage, region) => {
    // The blur needs a margin of real pixels round the part it repaints.
    const radius = Math.max(1, brushSize >> 3);
    const { rect, pixels } = before.extract(
      intersectRects(insetRect(region, -radius), before.bounds),
    );
    const blurred = boxBlur(pixels, rect.width, rect.height, radius);
    return blendTowards(
      canvas,
      before,
      coverage,
      region,
      strength,
      selection,
      (x, y) => blurred[(y - rect.y) * rect.width + x - rect.x],
    );
  };

function blendTowards(
  canvas: Bitmap,
  before: Bitmap,
  coverage: Uint8Array,
  region: PixelRect,
  strength: number,
  selection: Selection | null,
  target: (x: number, y: number) => Rgba8 | undefined,
): PixelRect {
  const painted = new Extent();
  for (let y = region.y; y < region.y + region.height; y++) {
    for (let x = region.x; x < region.x + region.width; x++) {
      const i = y * canvas.width + x;
      let value = coverage[i]!;
      if (value === 0) continue;
      if (selection) value = Math.trunc((value * selectionCoverage(selection, { x, y })) / 255);
      const t = Math.min(255, Math.trunc(value * strength));
      const pixel = t === 0 ? undefined : target(x, y);
      if (pixel === undefined) continue;
      canvas.words[i] = lerpPixel(before.words[i]!, pixel, t);
      painted.add(x, y);
    }
  }
  return painted.rect;
}
