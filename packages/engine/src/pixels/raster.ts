// Drawing into a Bitmap. Every function returns the rect it touched, clipped to
// the bitmap, or an empty rect. A colour with alpha 0 erases everywhere here:
// source-over with a clear source changes nothing, so a clear colour would
// otherwise make every tool silently dead.

import type { Selection } from '../tools/selectionMask.ts';
import { fillSelection } from '../tools/selectionMask.ts';
import type { Bitmap } from './bitmap.ts';
import { Brush } from './brush.ts';
import type { PixelPoint, PixelRect } from './geometry.ts';
import { EMPTY_RECT, insetRect, intersectRects, isEmptyRect, unionRects } from './geometry.ts';
import { roundAway } from './numbers.ts';
import type { Rgba8 } from './rgba.ts';
import { CLEAR, compositeOver, withCoverage } from './rgba.ts';
import type { SprayRandom } from './sprayRandom.ts';

export const STROKE_DASHES = ['solid', 'dashed', 'dotted'] as const;
export type StrokeDash = (typeof STROKE_DASHES)[number];

/** Pixels on and off along the path, scaled with the weight. `null` is solid. */
export function dashRuns(
  dash: StrokeDash,
  weight: number,
): { readonly on: number; readonly off: number } | null {
  const unit = Math.max(2, weight);
  switch (dash) {
    case 'solid':
      return null;
    case 'dashed':
      return { on: unit * 3, off: unit * 2 };
    case 'dotted':
      return { on: Math.max(1, unit >> 1), off: unit * 2 };
  }
}

/** Stamp the tip once, centred on a point. */
export function stamp(bitmap: Bitmap, brush: Brush, colour: Rgba8, at: PixelPoint): PixelRect {
  const { extent, mask } = brush;
  const left = at.x + extent.x;
  const top = at.y + extent.y;
  const target = intersectRects(
    { x: left, y: top, width: extent.width, height: extent.height },
    bitmap.bounds,
  );
  if (isEmptyRect(target)) return EMPTY_RECT;

  const { words } = bitmap;
  const erases = colour >>> 24 === 0;
  const opaque = colour >>> 24 === 255;
  for (let y = target.y; y < target.y + target.height; y++) {
    let from = (y - top) * extent.width + target.x - left;
    const start = y * bitmap.width + target.x;
    for (let i = start; i < start + target.width; i++, from++) {
      const coverage = mask[from]!;
      if (coverage === 0) continue;
      if (erases) {
        // Pixels are premultiplied, so scaling them down is destination-out, and
        // a soft tip erases softly.
        words[i] = withCoverage(words[i]!, 255 - coverage);
      } else if (coverage === 255 && opaque) {
        words[i] = colour;
      } else {
        words[i] = compositeOver(withCoverage(colour, coverage), words[i]!);
      }
    }
  }
  return target;
}

/**
 * Bresenham, stamping the tip at every step. `dashFrom` is how far along a longer
 * path `a` is, so a pattern runs on through a corner instead of starting again.
 */
export function strokeLine(
  bitmap: Bitmap,
  a: PixelPoint,
  b: PixelPoint,
  brush: Brush,
  colour: Rgba8,
  dash: StrokeDash = 'solid',
  dashFrom?: number,
): PixelRect {
  // Always walked from the upper end, or the error term picks different pixels
  // for the same line drawn backwards.
  const reversed = b.y < a.y || (b.y === a.y && b.x < a.x);
  const start = reversed ? b : a;
  const end = reversed ? a : b;

  let dirty = EMPTY_RECT;
  let { x, y } = start;
  const dx = Math.abs(end.x - start.x);
  const dy = -Math.abs(end.y - start.y);
  const sx = start.x < end.x ? 1 : -1;
  const sy = start.y < end.y ? 1 : -1;
  let err = dx + dy;
  const runs = dashRuns(dash, brush.size);
  const steps = Math.max(dx, -dy);
  const along = (step: number): number =>
    dashFrom === undefined ? step : dashFrom + (reversed ? steps - step : step);

  for (let step = 0; ; step++) {
    if (!runs || along(step) % (runs.on + runs.off) < runs.on) {
      dirty = unionRects(dirty, stamp(bitmap, brush, colour, { x, y }));
    }
    if (x === end.x && y === end.y) return dirty;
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

/**
 * An antialiased segment with round caps, the same drawn from either end. The
 * only raster call whose points may lie between pixels: a curve needs that, or
 * its short pieces wobble.
 */
export function strokeSegmentSmooth(
  bitmap: Bitmap,
  a: PixelPoint,
  b: PixelPoint,
  width: number,
  colour: Rgba8,
  dash: StrokeDash = 'solid',
  dashFrom = 0,
): PixelRect {
  const weight = Math.max(1, width);
  const half = weight / 2;
  // Measured between pixel centres, not corners.
  const ax = a.x + 0.5;
  const ay = a.y + 0.5;
  const bx = b.x + 0.5;
  const by = b.y + 0.5;
  const vx = bx - ax;
  const vy = by - ay;
  const lengthSquared = vx * vx + vy * vy;
  const length = Math.sqrt(lengthSquared);

  // The partial coverage lives in the pixel beyond the geometric edge.
  const pad = Math.ceil(half) + 1;
  const left = Math.floor(Math.min(a.x, b.x));
  const top = Math.floor(Math.min(a.y, b.y));
  const box = intersectRects(
    {
      x: left - pad,
      y: top - pad,
      width: Math.ceil(Math.max(a.x, b.x)) - left + 1 + pad * 2,
      height: Math.ceil(Math.max(a.y, b.y)) - top + 1 + pad * 2,
    },
    bitmap.bounds,
  );
  if (isEmptyRect(box)) return EMPTY_RECT;

  const runs = dashRuns(dash, weight);
  // Each row walks only the band around the line, plus a pixel of margin for
  // rounding: a long diagonal's box is most of the canvas. The margin holds only
  // for sane coordinates, so far-off ones walk the whole box.
  const reach = (half + 0.5) * length;
  const banded =
    vy !== 0 && Math.max(Math.abs(ax), Math.abs(ay), Math.abs(bx), Math.abs(by)) < 1_000_000;

  const { words } = bitmap;
  const boxRight = box.x + box.width;
  const red = colour & 255;
  const green = (colour >>> 8) & 255;
  const blue = (colour >>> 16) & 255;
  const alpha = colour >>> 24;
  let minX = Infinity;
  let maxX = -1;
  let minY = Infinity;
  let maxY = -1;

  for (let y = box.y; y < box.y + box.height; y++) {
    const py = y + 0.5;
    let from = box.x;
    let to = boxRight;
    if (banded) {
      const centre = ax + ((py - ay) * vx) / vy;
      const spread = reach / Math.abs(vy);
      from = Math.min(boxRight, Math.max(box.x, Math.floor(centre - spread - 0.5) - 1));
      to = Math.min(boxRight, Math.ceil(centre + spread - 0.5) + 2);
    }
    for (let x = from; x < to; x++) {
      const px = x + 0.5;
      let t = 0;
      if (lengthSquared > 0) {
        t = Math.min(Math.max(((px - ax) * vx + (py - ay) * vy) / lengthSquared, 0), 1);
      }
      const dx = px - (ax + t * vx);
      const dy = py - (ay + t * vy);
      const coverage = Math.min(1, half + 0.5 - Math.sqrt(dx * dx + dy * dy));
      if (coverage <= 0) continue;
      // By arc length, so the pattern has the same density at every angle.
      if (runs && Math.trunc(dashFrom + t * length) % (runs.on + runs.off) >= runs.on) continue;

      const i = y * bitmap.width + x;
      if (alpha === 0) {
        words[i] = withCoverage(words[i]!, Math.floor((1 - coverage) * 255 + 0.5));
      } else {
        const a8 = Math.floor(alpha * coverage + 0.5);
        if (a8 === 0) continue;
        const src =
          ((a8 << 24) |
            (Math.floor(blue * coverage + 0.5) << 16) |
            (Math.floor(green * coverage + 0.5) << 8) |
            Math.floor(red * coverage + 0.5)) >>>
          0;
        words[i] = compositeOver(src, words[i]!);
      }
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      maxY = y;
    }
  }
  return maxY < 0
    ? EMPTY_RECT
    : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/**
 * Points on the curve from `b` to `c`, shaped by the sample on either side where
 * there is one. Ends at `c`.
 *
 * Centripetal, because the samples of a pointer are unevenly spaced: the uniform
 * curve runs past a sample that follows a long gap and comes back to it.
 */
export function catmullRom(
  a: PixelPoint | undefined,
  b: PixelPoint,
  c: PixelPoint,
  d: PixelPoint | undefined,
): PixelPoint[] {
  const span = Math.sqrt((c.x - b.x) ** 2 + (c.y - b.y) ** 2);
  // Every two pixels is past the point where more would show.
  const steps = Math.min(240, Math.max(1, Math.trunc(span / 2)));
  if (steps <= 1) return [c];

  const gap = (p: PixelPoint | undefined, q: PixelPoint): number =>
    p ? Math.sqrt(Math.hypot(p.x - q.x, p.y - q.y)) : 0;
  const before = gap(a, b);
  const within = Math.sqrt(span);
  const after = gap(d, c);
  // Round a sharp turn a long piece would swing far out to one side.
  const leavingBend = bend(a, b, c);
  const arrivingBend = bend(b, c, d);
  const axis = (key: 'x' | 'y'): ((t: number) => number) => {
    const from = b[key];
    const chord = c[key] - from;
    // The slopes at both ends, over the length of this piece.
    let leaving = chord;
    let arriving = chord;
    if (a && before > 0) {
      const last = from - a[key];
      leaving += within * (last / before - (last + chord) / (before + within));
      leaving *= leavingBend;
    }
    if (d && after > 0) {
      const next = d[key] - c[key];
      arriving += within * (next / after - (chord + next) / (within + after));
      arriving *= arrivingBend;
    }
    // With nothing beyond an end, the curve is as straight there as it can be.
    if (before === 0) leaving = (3 * chord - arriving) / 2;
    if (after === 0) arriving = (3 * chord - leaving) / 2;
    const cubic = leaving + arriving - 2 * chord;
    const square = 3 * chord - 2 * leaving - arriving;
    return (t) => from + t * (leaving + t * (square + t * cubic));
  };
  const x = axis('x');
  const y = axis('y');
  const out: PixelPoint[] = [];
  for (let i = 1; i < steps; i++) out.push({ x: x(i / steps), y: y(i / steps) });
  out.push(c);
  return out;
}

/** 1 for a turn of up to 48 degrees at `q`, half for a right angle, 0 for a turn back. */
function bend(p: PixelPoint | undefined, q: PixelPoint, r: PixelPoint | undefined): number {
  if (!p || !r) return 1;
  const [ax, ay, bx, by] = [q.x - p.x, q.y - p.y, r.x - q.x, r.y - q.y];
  const lengths = Math.hypot(ax, ay) * Math.hypot(bx, by);
  if (lengths === 0) return 1;
  return Math.min(1, Math.max(0, 0.5 + (0.75 * (ax * bx + ay * by)) / lengths));
}

export interface StrokeOptions {
  readonly dash?: StrokeDash;
  readonly smooth?: boolean;
}

/** Straight segments through the points; one point is a single stamp. Dashes run round corners. */
export function strokePolyline(
  bitmap: Bitmap,
  points: readonly PixelPoint[],
  brush: Brush,
  colour: Rgba8,
  closed: boolean,
  { dash = 'solid', smooth = false }: StrokeOptions = {},
): PixelRect {
  const first = points[0];
  if (!first) return EMPTY_RECT;
  if (points.length === 1) return stamp(bitmap, brush, colour, first);

  let run = 0;
  const segment = (from: PixelPoint, to: PixelPoint): PixelRect => {
    const start = run;
    const dx = Math.abs(to.x - from.x);
    const dy = Math.abs(to.y - from.y);
    run += smooth ? Math.sqrt(dx * dx + dy * dy) : Math.max(dx, dy);
    return smooth
      ? strokeSegmentSmooth(bitmap, from, to, brush.size, colour, dash, start)
      : strokeLine(bitmap, from, to, brush, colour, dash, start);
  };

  let dirty = EMPTY_RECT;
  for (let i = 1; i < points.length; i++) {
    dirty = unionRects(dirty, segment(points[i - 1]!, points[i]!));
  }
  const last = points[points.length - 1]!;
  if (closed && (last.x !== first.x || last.y !== first.y)) {
    dirty = unionRects(dirty, segment(last, first));
  }
  return dirty;
}

/** The outline of a rect, its line centred on the outermost pixels. */
export function strokeRect(
  bitmap: Bitmap,
  rect: PixelRect,
  brush: Brush,
  colour: Rgba8,
  options?: StrokeOptions,
): PixelRect {
  if (isEmptyRect(rect)) return EMPTY_RECT;
  const right = rect.x + rect.width - 1;
  const bottom = rect.y + rect.height - 1;
  const corners = [
    { x: rect.x, y: rect.y },
    { x: right, y: rect.y },
    { x: right, y: bottom },
    { x: rect.x, y: bottom },
  ];
  return strokePolyline(bitmap, corners, brush, colour, true, options);
}

export function fillRect(bitmap: Bitmap, rect: PixelRect, colour: Rgba8): PixelRect {
  const clipped = intersectRects(rect, bitmap.bounds);
  if (!isEmptyRect(clipped)) bitmap.blend(clipped, colour);
  return clipped;
}

/** Fill `x0 ..< x1` of one row. */
function fillRow(bitmap: Bitmap, x0: number, x1: number, y: number, colour: Rgba8): PixelRect {
  return x1 <= x0 ? EMPTY_RECT : fillRect(bitmap, { x: x0, y, width: x1 - x0, height: 1 }, colour);
}

/** The `[from, to)` span of each row of the inscribed ellipse; `null` where it is empty. */
function ellipseSpans(rect: PixelRect): (readonly [number, number] | null)[] {
  if (isEmptyRect(rect)) return [];
  const rx = rect.width / 2;
  const ry = rect.height / 2;
  const cx = rect.x + rx;
  const cy = rect.y + ry;
  return Array.from({ length: rect.height }, (_, row) => {
    const dy = (rect.y + row + 0.5 - cy) / ry;
    const inside = 1 - dy * dy;
    if (inside < 0) return null;
    const halfSpan = rx * Math.sqrt(inside);
    const from = roundAway(cx - halfSpan);
    const to = roundAway(cx + halfSpan);
    return to > from ? [from, to] : null;
  });
}

export function fillEllipse(bitmap: Bitmap, rect: PixelRect, colour: Rgba8): PixelRect {
  let dirty = EMPTY_RECT;
  ellipseSpans(rect).forEach((span, row) => {
    if (span) {
      dirty = unionRects(dirty, fillRow(bitmap, span[0], span[1], rect.y + row, colour));
    }
  });
  return dirty;
}

/**
 * The ring between two nested ellipses, so an outline never leaves the fill of
 * the same rect.
 */
export function strokeEllipse(
  bitmap: Bitmap,
  rect: PixelRect,
  brush: Brush,
  colour: Rgba8,
  { dash = 'solid', smooth = false }: StrokeOptions = {},
): PixelRect {
  if (isEmptyRect(rect)) return EMPTY_RECT;

  // Row spans know nothing about distance along the outline and would dash it
  // into horizontal stripes, and they have no partial coverage either.
  const outline = Math.min(brush.size, rect.width, rect.height);
  if (dash !== 'solid' || (smooth && outline < Math.min(rect.width, rect.height))) {
    // The line runs down the middle of the ring.
    const rx = (rect.width - outline) / 2;
    const ry = (rect.height - outline) / 2;
    const cx = rect.x + (rect.width - 1) / 2;
    const cy = rect.y + (rect.height - 1) / 2;
    const whole = (v: number): number => (smooth ? v : roundAway(v));
    const steps = Math.max(24, Math.min(720, (rect.width + rect.height) >> 2));
    const points = Array.from({ length: steps }, (_, step) => {
      const angle = (2 * Math.PI * step) / steps;
      return { x: whole(cx + Math.cos(angle) * rx), y: whole(cy + Math.sin(angle) * ry) };
    });
    const tip = outline < brush.size ? new Brush(brush.shape, outline) : brush;
    return strokePolyline(bitmap, points, tip, colour, true, { dash, smooth });
  }

  const innerRect = insetRect(rect, brush.size);
  const inner = ellipseSpans(innerRect);
  let dirty = EMPTY_RECT;
  ellipseSpans(rect).forEach((span, row) => {
    if (!span) return;
    const y = rect.y + row;
    const hole = inner[y - innerRect.y];
    if (hole) {
      dirty = unionRects(dirty, fillRow(bitmap, span[0], hole[0], y, colour));
      dirty = unionRects(dirty, fillRow(bitmap, hole[1], span[1], y, colour));
    } else {
      dirty = unionRects(dirty, fillRow(bitmap, span[0], span[1], y, colour));
    }
  });
  return dirty;
}

/** Even-odd fill, sampled at the middle of each row. */
export function fillPolygon(
  bitmap: Bitmap,
  points: readonly PixelPoint[],
  colour: Rgba8,
): PixelRect {
  if (points.length < 3) return EMPTY_RECT;
  let top = Infinity;
  let bottom = -Infinity;
  for (const { y } of points) {
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  top = Math.max(0, Math.floor(top));
  bottom = Math.min(bitmap.height - 1, bottom);

  let dirty = EMPTY_RECT;
  for (let y = top; y <= bottom; y++) {
    const scan = y + 0.5;
    const crossings: number[] = [];
    points.forEach((a, i) => {
      const b = points[(i + 1) % points.length]!;
      if (a.y <= scan === b.y <= scan) return;
      crossings.push(a.x + ((scan - a.y) / (b.y - a.y)) * (b.x - a.x));
    });
    crossings.sort((p, q) => p - q);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const from = roundAway(crossings[i]!);
      const to = roundAway(crossings[i + 1]!);
      dirty = unionRects(dirty, fillRow(bitmap, from, to, y, colour));
    }
  }
  return dirty;
}

/** A shaft and a filled head that scales with the weight. */
export function strokeArrow(
  bitmap: Bitmap,
  a: PixelPoint,
  b: PixelPoint,
  brush: Brush,
  colour: Rgba8,
  { dash = 'solid', smooth = false }: StrokeOptions = {},
): PixelRect {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.sqrt(dx * dx + dy * dy);
  if (length <= 0.5) return stamp(bitmap, brush, colour, b);

  // Capped at a third of the arrow, so a short one is not all head.
  const headLength = Math.min(length / 3, Math.max(8, brush.size * 3.5));
  const headHalfWidth = Math.max(4, brush.size * 1.9);
  const ux = dx / length;
  const uy = dy / length;
  const baseX = b.x - ux * headLength;
  const baseY = b.y - uy * headLength;

  const shaftEnd = { x: roundAway(baseX), y: roundAway(baseY) };
  const shaft = smooth
    ? strokeSegmentSmooth(bitmap, a, shaftEnd, brush.size, colour, dash)
    : strokeLine(bitmap, a, shaftEnd, brush, colour, dash);
  const head = [
    b,
    { x: roundAway(baseX - uy * headHalfWidth), y: roundAway(baseY + ux * headHalfWidth) },
    { x: roundAway(baseX + uy * headHalfWidth), y: roundAway(baseY - ux * headHalfWidth) },
  ];
  const filled = fillPolygon(bitmap, head, colour);
  // Outlined too, or the head looks softer than the line it ends.
  const outline = strokePolyline(bitmap, head, new Brush('round', 1), colour, true, { smooth });
  return unionRects(shaft, unionRects(filled, outline));
}

/** A quadratic curve from `a` to `b` that passes through a point at its middle. */
export function strokeCurve(
  bitmap: Bitmap,
  a: PixelPoint,
  through: PixelPoint,
  b: PixelPoint,
  brush: Brush,
  colour: Rgba8,
  options: StrokeOptions = {},
): PixelRect {
  const control = {
    x: 2 * through.x - Math.trunc((a.x + b.x) / 2),
    y: 2 * through.y - Math.trunc((a.y + b.y) / 2),
  };
  const span = Math.max(
    Math.abs(b.x - a.x),
    Math.abs(b.y - a.y),
    Math.abs(control.x - a.x),
    Math.abs(control.y - a.y),
  );
  const steps = Math.max(8, Math.min(240, Math.trunc(span / 3)));
  const points = Array.from({ length: steps + 1 }, (_, step) => {
    const t = step / steps;
    const u = 1 - t;
    const axis = (p: number, c: number, q: number): number => {
      const v = u * u * p + 2 * u * t * c + t * t * q;
      return options.smooth ? v : roundAway(v);
    };
    return { x: axis(a.x, control.x, b.x), y: axis(a.y, control.y, b.y) };
  });
  return strokePolyline(bitmap, points, brush, colour, false, options);
}

/** One puff: loose dots inside the tip. More density is more dots, not stronger ones. */
export function spray(
  bitmap: Bitmap,
  brush: Brush,
  colour: Rgba8,
  at: PixelPoint,
  density: number,
  random: SprayRandom,
): PixelRect {
  const radius = brush.size / 2;
  const share = Math.max(0.005, Math.min(1, density));
  const dots = Math.max(1, roundAway(radius * radius * Math.PI * share));
  const { words, width, height } = bitmap;
  const erases = colour >>> 24 === 0;
  let minX = Infinity;
  let maxX = -1;
  let minY = Infinity;
  let maxY = -1;

  for (let dot = 0; dot < dots; dot++) {
    const angle = random.unitInterval() * 2 * Math.PI;
    // The square root spreads the dots over the disc instead of piling them in
    // the middle.
    const distance = Math.sqrt(random.unitInterval()) * radius;
    const x = at.x + roundAway(Math.cos(angle) * distance);
    const y = at.y + roundAway(Math.sin(angle) * distance);
    if (x < 0 || x >= width || y < 0 || y >= height) continue;
    const i = y * width + x;
    words[i] = erases ? CLEAR : compositeOver(colour, words[i]!);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return maxY < 0
    ? EMPTY_RECT
    : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** A puff every half tip along the way, both ends included. */
export function sprayLine(
  bitmap: Bitmap,
  a: PixelPoint,
  b: PixelPoint,
  brush: Brush,
  colour: Rgba8,
  density: number,
  random: SprayRandom,
): PixelRect {
  const distance = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  const puffs = Math.max(1, Math.trunc(distance / Math.max(1, brush.size >> 1)));
  let dirty = EMPTY_RECT;
  for (let puff = 0; puff <= puffs; puff++) {
    const t = puff / puffs;
    const at = { x: a.x + roundAway((b.x - a.x) * t), y: a.y + roundAway((b.y - a.y) * t) };
    dirty = unionRects(dirty, spray(bitmap, brush, colour, at, density, random));
  }
  return dirty;
}

/** Whether the largest channel difference is within the tolerance. */
export function matches(a: Rgba8, b: Rgba8, tolerance: number): boolean {
  if (a === b) return true;
  if (tolerance <= 0) return false;
  return (
    Math.abs((a & 255) - (b & 255)) <= tolerance &&
    Math.abs(((a >>> 8) & 255) - ((b >>> 8) & 255)) <= tolerance &&
    Math.abs(((a >>> 16) & 255) - ((b >>> 16) & 255)) <= tolerance &&
    Math.abs((a >>> 24) - (b >>> 24)) <= tolerance
  );
}

export interface FloodOptions {
  readonly tolerance?: number;
  /** `false` takes every matching pixel of the image, connected or not. */
  readonly contiguous?: boolean;
}

/** Replace the region under a point with a colour. A clear colour makes a hole. */
export function floodFill(
  bitmap: Bitmap,
  origin: PixelPoint,
  colour: Rgba8,
  options?: FloodOptions,
): PixelRect {
  if (bitmap.pixelAt(origin.x, origin.y) === colour) return EMPTY_RECT;
  const selection = floodSelection(bitmap, origin, options);
  if (!selection) return EMPTY_RECT;
  fillSelection(bitmap, selection, colour);
  return selection.bounds;
}

/**
 * The region of like pixels under a point, or `null` off the canvas. A scanline
 * fill with its own stack: recursion overflows on a large open canvas.
 */
export function floodSelection(
  bitmap: Bitmap,
  origin: PixelPoint,
  { tolerance = 0, contiguous = true }: FloodOptions = {},
): Selection | null {
  const target = bitmap.pixelAt(origin.x, origin.y);
  if (target === undefined) return null;
  const { words, width, height } = bitmap;
  const mask = new Uint8Array(words.length);
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let count = 0;

  /** Take `from ..= to` of a row that is known to match. */
  const take = (from: number, to: number, y: number): void => {
    mask.fill(255, y * width + from, y * width + to + 1);
    count += to - from + 1;
    if (from < minX) minX = from;
    if (to > maxX) maxX = to;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  if (contiguous) {
    // Spans still to look above and below: from, to, row.
    const stack: number[] = [];
    const scan = (from: number, to: number, y: number): void => {
      if (y < 0 || y >= height) return;
      const row = y * width;
      const rowEnd = row + width;
      const stop = row + to;
      for (let i = row + from; i <= stop; i++) {
        if (mask[i] !== 0 || !matches(words[i]!, target, tolerance)) continue;
        let start = i;
        while (
          start > row &&
          mask[start - 1] === 0 &&
          matches(words[start - 1]!, target, tolerance)
        )
          start--;
        let end = i + 1;
        while (end < rowEnd && mask[end] === 0 && matches(words[end]!, target, tolerance)) end++;
        take(start - row, end - 1 - row, y);
        stack.push(start - row, end - 1 - row, y);
        i = end;
      }
    };
    scan(origin.x, origin.x, origin.y);
    while (stack.length > 0) {
      const y = stack.pop()!;
      const to = stack.pop()!;
      const from = stack.pop()!;
      scan(from, to, y - 1);
      scan(from, to, y + 1);
    }
  } else {
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        if (!matches(words[row + x]!, target, tolerance)) continue;
        const from = x;
        while (x + 1 < width && matches(words[row + x + 1]!, target, tolerance)) x++;
        take(from, x, y);
      }
    }
  }

  const bounds = { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
  // A solid region needs no mask, and the common full-canvas fill is one.
  if (count === bounds.width * bounds.height) return { bounds, mask: null };
  if (bounds.width === width && bounds.height === height) return { bounds, mask };
  const tight = new Uint8Array(bounds.width * bounds.height);
  for (let row = 0; row < bounds.height; row++) {
    const from = (bounds.y + row) * width + bounds.x;
    tight.set(mask.subarray(from, from + bounds.width), row * bounds.width);
  }
  return { bounds, mask: tight };
}
