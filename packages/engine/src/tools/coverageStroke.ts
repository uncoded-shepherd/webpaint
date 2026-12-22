import type { Bitmap } from '../pixels/bitmap.ts';
import { boxBlur } from '../pixels/boxBlur.ts';
import type { PixelPoint, PixelRect } from '../pixels/geometry.ts';
import { EMPTY_RECT, insetRect, intersectRects, rectArea, unionRects } from '../pixels/geometry.ts';
import type { Rgba8 } from '../pixels/rgba.ts';
import { compositeOver, lerpPixel, withCoverage } from '../pixels/rgba.ts';
import type { CoverageMap, Tip } from '../pixels/sweep.ts';
import { Extent, sweepTip } from '../pixels/sweep.ts';
import type { Selection } from './selectionMask.ts';
import { selectionCoverage } from './selectionMask.ts';
import { StrokePath } from './strokePath.ts';

/**
 * Turns the coverage of a stroke into pixels, always from the canvas before it.
 * Returns the rect of what came out different.
 */
export type Recomposite = (
  canvas: Bitmap,
  before: Bitmap,
  coverage: Uint8Array,
  region: PixelRect,
) => PixelRect;

/**
 * Every tool that draws along the pointer, but the spray can. It keeps the highest
 * coverage each pixel has had and repaints from the canvas before the stroke, so
 * a stroke is one even layer however often it crosses itself, and however many
 * samples it came in.
 */
export class CoverageStroke {
  private readonly canvas: Bitmap;
  private readonly before: Bitmap;
  private readonly tip: Tip | 'pencil';
  private readonly recomposite: Recomposite;
  private readonly isSmoothed: boolean;
  private readonly path = new StrokePath();
  /** What the canvas shows. */
  private readonly shown: CoverageMap;
  /** Without the end of the stroke, which the next sample can still move. */
  private readonly settled: CoverageMap;
  /** Where the two differ. */
  private open: PixelRect = EMPTY_RECT;
  private last: PixelPoint | null = null;
  private reached: PixelRect = EMPTY_RECT;

  /**
   * `'pencil'` is one pixel wide. A stroke that is not smoothed goes straight from
   * sample to sample.
   */
  constructor(
    canvas: Bitmap,
    before: Bitmap,
    tip: Tip | 'pencil',
    recomposite: Recomposite,
    { isSmoothed = tip !== 'pencil' }: { readonly isSmoothed?: boolean } = {},
  ) {
    this.canvas = canvas;
    this.before = before;
    this.tip = tip;
    this.recomposite = recomposite;
    const { width, height } = canvas;
    const blank = (): CoverageMap => ({
      values: new Uint8Array(width * height),
      width,
      height,
    });
    this.shown = blank();
    this.isSmoothed = isSmoothed;
    this.settled = isSmoothed ? blank() : this.shown;
  }

  /** Where the stroke has been, also where it left every pixel as it was. */
  get marked(): PixelRect {
    return this.reached;
  }

  /** Make the first mark, or carry on to a point. Returns what it repainted. */
  to(p: PixelPoint): PixelRect {
    const { tip } = this;
    const changed =
      tip === 'pencil'
        ? this.dotTo(p)
        : this.isSmoothed
          ? this.sweepTo(tip, p)
          : this.pushTo(tip, p);
    this.reached = unionRects(this.reached, changed);
    return this.recomposite(this.canvas, this.before, this.shown.values, changed);
  }

  private sweepTo(tip: Tip, p: PixelPoint): PixelRect {
    const pieces = this.path.add(p);
    if (!pieces) return EMPTY_RECT;
    const { settled, shown } = this;
    const laid = pieces.settled.length > 1 ? sweepAlong(settled, tip, pieces.settled) : EMPTY_RECT;
    // Take the open end back, then draw it again from where the stroke is settled.
    const redone = unionRects(this.open, laid);
    const old = new Uint8Array(rectArea(redone));
    for (let y = 0; y < redone.height; y++) {
      const from = (redone.y + y) * shown.width + redone.x;
      const to = from + redone.width;
      old.set(shown.values.subarray(from, to), y * redone.width);
      shown.values.set(settled.values.subarray(from, to), from);
    }
    this.open = sweepAlong(shown, tip, pieces.open);

    // Most of the end comes out as it was. Repainting it all would cost a wide
    // tip more than drawing it.
    const area = unionRects(redone, this.open);
    const changed = new Extent();
    for (let y = area.y; y < area.y + area.height; y++) {
      const row = y * shown.width;
      const isRedoneRow = y >= redone.y && y < redone.y + redone.height;
      const oldRow = (y - redone.y) * redone.width - redone.x;
      for (let x = area.x; x < area.x + area.width; x++) {
        const isRedone = isRedoneRow && x >= redone.x && x < redone.x + redone.width;
        // Outside the old end the canvas showed what is settled.
        const was = isRedone ? old[oldRow + x] : settled.values[row + x];
        if (shown.values[row + x] !== was) changed.add(x, y);
      }
    }
    return changed.rect;
  }

  /** Straight from the last sample: a wide pencil smooths no more than a thin one. */
  private pushTo(tip: Tip, p: PixelPoint): PixelRect {
    const from = this.last ?? p;
    this.last = p;
    return sweepTip(this.shown, tip, from, p);
  }

  /** Bresenham from the last sample, pixel by pixel: the pencil smooths nothing. */
  private dotTo(p: PixelPoint): PixelRect {
    const { shown } = this;
    const from = this.last ?? p;
    this.last = p;
    // Always walked from the upper end, or the error term picks different pixels
    // for the same line drawn backwards.
    const isReversed = p.y < from.y || (p.y === from.y && p.x < from.x);
    const end = isReversed ? from : p;
    let { x, y } = isReversed ? p : from;
    const dx = Math.abs(end.x - x);
    const dy = -Math.abs(end.y - y);
    const sx = x < end.x ? 1 : -1;
    const sy = y < end.y ? 1 : -1;
    let err = dx + dy;
    const raised = new Extent();
    for (;;) {
      if (x >= 0 && x < shown.width && y >= 0 && y < shown.height) {
        const i = y * shown.width + x;
        if (shown.values[i] === 0) {
          shown.values[i] = 255;
          raised.add(x, y);
        }
      }
      if (x === end.x && y === end.y) return raised.rect;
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
  }
}

function sweepAlong(map: CoverageMap, tip: Tip, points: readonly PixelPoint[]): PixelRect {
  let raised = sweepTip(map, tip, points[0]!, points[1] ?? points[0]!);
  for (let i = 2; i < points.length; i++) {
    raised = unionRects(raised, sweepTip(map, tip, points[i - 1]!, points[i]!));
  }
  return raised;
}

/** Lay a colour. A clear one takes away what it covers, as everywhere else. */
export const colourInk =
  (colour: Rgba8): Recomposite =>
  (canvas, before, coverage, region) =>
    repaint(canvas, before, coverage, region, (value, under) =>
      colour >>> 24 === 0
        ? withCoverage(under, 255 - value)
        : compositeOver(withCoverage(colour, value), under),
    );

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
  return repaint(canvas, before, coverage, region, (value, under, x, y) => {
    const held = selection
      ? Math.trunc((value * selectionCoverage(selection, { x, y })) / 255)
      : value;
    const t = Math.min(255, Math.trunc(held * strength));
    const pixel = t === 0 ? undefined : target(x, y);
    return pixel === undefined ? under : lerpPixel(under, pixel, t);
  });
}

/** `ink` gives the new pixel from the coverage, never 0, and the pixel before the stroke. */
function repaint(
  canvas: Bitmap,
  before: Bitmap,
  coverage: Uint8Array,
  region: PixelRect,
  ink: (value: number, under: Rgba8, x: number, y: number) => Rgba8,
): PixelRect {
  const { words, width } = canvas;
  const changed = new Extent();
  for (let y = region.y; y < region.y + region.height; y++) {
    const row = y * width;
    for (let x = region.x; x < region.x + region.width; x++) {
      const i = row + x;
      const value = coverage[i]!;
      const under = before.words[i]!;
      const pixel = value === 0 ? under : ink(value, under, x, y);
      if (words[i] === pixel) continue;
      words[i] = pixel;
      changed.add(x, y);
    }
  }
  return changed.rect;
}
