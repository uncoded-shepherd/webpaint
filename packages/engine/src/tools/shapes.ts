import { Bitmap } from '../pixels/bitmap.ts';
import { Brush } from '../pixels/brush.ts';
import type { PixelPoint, PixelRect } from '../pixels/geometry.ts';
import {
  EMPTY_RECT,
  insetRect,
  intersectRects,
  isEmptyRect,
  pixelRect,
  point,
  pointsEqual,
  rectFromCorners,
  unionRects,
} from '../pixels/geometry.ts';
import { roundAway } from '../pixels/numbers.ts';
import type { StrokeOptions } from '../pixels/raster.ts';
import {
  fillEllipse,
  fillPolygon,
  fillRect,
  strokeArrow,
  strokeCurve,
  strokeEllipse,
  strokeLine,
  strokePolyline,
  strokeRect,
  strokeSegmentSmooth,
} from '../pixels/raster.ts';
import type { Rgba8 } from '../pixels/rgba.ts';
import { CLEAR, alphaOf, compositeOver, unpremultiply, withCoverage } from '../pixels/rgba.ts';
import type { ShapeKind, ShapeStyle } from './toolKind.ts';
import { drawsFill, drawsOutline, shapePoints } from './toolKind.ts';

/** How a shape is drawn. Fixed at the press, like a freehand ink. */
export interface ShapeInk extends StrokeOptions {
  readonly kind: ShapeKind;
  readonly style: ShapeStyle;
  readonly brush: Brush;
  readonly stroke: Rgba8;
  readonly fill: Rgba8;
  readonly cornerRadius: number;
}

/** Draw one dragged shape. A drag that went nowhere draws nothing. */
export function drawShape(
  bitmap: Bitmap,
  ink: ShapeInk,
  from: PixelPoint,
  to: PixelPoint,
): PixelRect {
  if (pointsEqual(from, to)) return EMPTY_RECT;
  const box = rectFromCorners(from, to);
  switch (ink.kind) {
    case 'line':
    case 'curve':
    case 'arrow':
      return drawLine(bitmap, ink, from, to);
    case 'rectangle':
      return drawRectangle(bitmap, ink, box);
    case 'ellipse':
      return drawEllipse(bitmap, ink, box);
    case 'roundedRectangle':
      return drawOutlined(bitmap, ink, box, (edge) => roundedPath(edge, ink.cornerRadius));
    case 'callout':
      return drawCallout(bitmap, ink, box);
    // Drawn corner by corner, by `drawPolygon`.
    case 'polygon':
      return EMPTY_RECT;
    default:
      return drawPolygon(bitmap, ink, shapePoints(ink.kind, box));
  }
}

/** Two corners are still a line, whatever the style: there is no inside yet. */
export function drawPolygon(
  bitmap: Bitmap,
  ink: ShapeInk,
  points: readonly PixelPoint[],
): PixelRect {
  if (points.length < 2) return EMPTY_RECT;
  if (points.length === 2) return strokePath(bitmap, ink, ink.stroke, points, false);
  const filled = drawsFill(ink.style) ? fillPath(bitmap, ink, points) : EMPTY_RECT;
  if (!drawsOutline(ink.style)) return filled;
  return unionRects(filled, strokePath(bitmap, ink, ink.stroke, points, true));
}

/** The second step of the curve: the bend lies on it. */
export function drawBend(
  bitmap: Bitmap,
  ink: ShapeInk,
  a: PixelPoint,
  through: PixelPoint,
  b: PixelPoint,
): PixelRect {
  // The curve stays inside the triangle of its ends and its control point, which
  // is less than twice as far out as the bend.
  const control = point(2 * through.x - Math.min(a.x, b.x), 2 * through.y - Math.min(a.y, b.y));
  const other = point(2 * through.x - Math.max(a.x, b.x), 2 * through.y - Math.max(a.y, b.y));
  return evenly(bitmap, ink, ink.stroke, [a, b, control, other], (target, colour, at) =>
    strokeCurve(target, at(a), at(through), at(b), ink.brush, colour, ink),
  );
}

function drawLine(bitmap: Bitmap, ink: ShapeInk, from: PixelPoint, to: PixelPoint): PixelRect {
  const { brush, dash, smooth } = ink;
  return evenly(bitmap, ink, ink.stroke, [from, to], (target, colour, at) =>
    ink.kind === 'arrow'
      ? strokeArrow(target, at(from), at(to), brush, colour, ink)
      : smooth
        ? strokeSegmentSmooth(target, at(from), at(to), brush.size, colour, dash)
        : strokeLine(target, at(from), at(to), brush, colour, dash),
  );
}

function drawRectangle(bitmap: Bitmap, ink: ShapeInk, box: PixelRect): PixelRect {
  const { brush, dash, stroke, style } = ink;
  if (!drawsOutline(style)) return fillRect(bitmap, box, ink.fill);
  // Exactly the pixels inside the line, so a translucent pair does not overlap.
  // A dashed one has gaps, so there the fill reaches the middle of the line.
  const solid = (dash ?? 'solid') === 'solid';
  const near = solid ? brush.size - (brush.size >> 1) : 0;
  const side = solid ? brush.size + 1 : 0;
  const inner = pixelRect(box.x + near, box.y + near, box.width - side, box.height - side);
  const filled = drawsFill(style) ? fillRect(bitmap, inner, ink.fill) : EMPTY_RECT;
  const outline = evenly(bitmap, ink, stroke, cornersOf(box), (target, colour, at) =>
    strokeRect(target, { ...box, ...at(box) }, brush, colour, dash ? { dash } : {}),
  );
  return unionRects(filled, outline);
}

function drawEllipse(bitmap: Bitmap, ink: ShapeInk, box: PixelRect): PixelRect {
  const { brush, dash, smooth = false, style } = ink;
  if (!drawsOutline(style) && smooth) {
    // The ring is full where the fill stops and half gone at the edge itself.
    return evenly(bitmap, ink, ink.fill, cornersOf(box), (target, paint, at) => {
      const moved = { ...box, ...at(box) };
      return unionRects(
        fillEllipse(target, insetRect(moved, 1), paint),
        strokeEllipse(target, moved, softEdge, paint, { smooth }),
      );
    });
  }
  let filled = EMPTY_RECT;
  if (drawsFill(style)) {
    // A solid hard ring leaves off exactly where the fill starts. Any other
    // outline has gaps or a soft inner edge, which the fill has to run under.
    const exact = drawsOutline(style) && !smooth && (dash ?? 'solid') === 'solid';
    const inset = exact ? brush.size : drawsOutline(style) ? (brush.size + 1) >> 1 : 0;
    filled = fillEllipse(bitmap, insetRect(box, inset), ink.fill);
  }
  if (!drawsOutline(style)) return filled;
  const ring = evenly(bitmap, ink, ink.stroke, cornersOf(box), (target, paint, at) =>
    strokeEllipse(target, { ...box, ...at(box) }, brush, paint, ink),
  );
  return unionRects(filled, ring);
}

function drawCallout(bitmap: Bitmap, ink: ShapeInk, box: PixelRect): PixelRect {
  // Smaller than this and the tail is the whole bubble.
  if (box.width <= 8 || box.height <= 8) return EMPTY_RECT;
  const body = { ...box, height: Math.max(4, Math.trunc(box.height * 0.74)) };
  const radius = cornerRadiusFor(body, ink.cornerRadius);
  const left = Math.max(radius, Math.trunc(body.width / 5));
  const right = Math.min(left + Math.max(6, Math.trunc(body.width / 6)), body.width - 1 - radius);
  const tip = point(box.x + Math.max(2, Math.trunc(body.width / 12)), box.y + box.height - 1);
  // One line round the body and the tail, so there is no edge across the mouth.
  return drawOutlined(bitmap, ink, body, (edge) => [
    ...roundedPath(edge, radius),
    point(body.x + Math.max(left, right), edge.y + edge.height),
    tip,
    point(body.x + left, edge.y + edge.height),
  ]);
}

/**
 * A closed shape from its path. `path` is given the box its line runs along: the
 * middles of the edge pixels for an outline, their outsides for a bare fill.
 */
function drawOutlined(
  bitmap: Bitmap,
  ink: ShapeInk,
  box: PixelRect,
  path: (edge: PixelRect) => PixelPoint[],
): PixelRect {
  const onPixels = path({ ...box, width: box.width - 1, height: box.height - 1 });
  if (!drawsOutline(ink.style) && !ink.smooth) {
    return fillPolygon(bitmap, path(box).map(wholePoint), ink.fill);
  }
  return drawPolygon(bitmap, ink, onPixels);
}

/**
 * Clockwise from the start of the top edge to the end of the bottom-left corner,
 * which starts on the bottom edge: that edge is the one a tail can interrupt.
 */
function roundedPath(edge: PixelRect, cornerRadius: number): PixelPoint[] {
  const radius = cornerRadiusFor(edge, cornerRadius);
  const right = edge.x + edge.width;
  const bottom = edge.y + edge.height;
  const corners: readonly (readonly [number, number])[] = [
    [edge.x + radius, bottom - radius],
    [edge.x + radius, edge.y + radius],
    [right - radius, edge.y + radius],
    [right - radius, bottom - radius],
  ];
  // Enough pieces that the chord is within a tenth of a pixel of the arc.
  const steps = radius === 0 ? 0 : Math.max(2, Math.ceil(Math.sqrt(radius) * 1.8));
  return corners.flatMap(([cx, cy], corner) =>
    Array.from({ length: steps + 1 }, (_, step) => {
      const angle = (Math.PI / 2) * (corner + 1 + (steps && step / steps));
      return point(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
    }),
  );
}

const cornerRadiusFor = (box: PixelRect, wanted: number): number =>
  Math.min(wanted, Math.floor(Math.min(box.width, box.height) / 2));

const hairline = new Brush('round', 1);
const softEdge = new Brush('round', 2);
const wholePoint = (p: PixelPoint): PixelPoint => point(roundAway(p.x), roundAway(p.y));
const cornersOf = (r: PixelRect): PixelPoint[] => [
  point(r.x, r.y),
  point(r.x + r.width, r.y + r.height),
];

/**
 * A bare fill has no outline to hide its steps, so a smooth one gets a hairline of
 * its own colour. The points are middles of pixels and the scanlines run between
 * them, so inside a hard outline a row takes the lines on both of its sides and its
 * own: with only one, a pixel stays bare here and there where the outline turns.
 */
function fillPath(bitmap: Bitmap, ink: ShapeInk, points: readonly PixelPoint[]): PixelRect {
  const smooth = ink.smooth === true;
  if (drawsOutline(ink.style) === smooth) {
    return fillPolygon(bitmap, points.map(wholePoint), ink.fill);
  }
  return evenly(bitmap, ink, ink.fill, points, (target, colour, at) => {
    const moved = points.map(at);
    const whole = moved.map(wholePoint);
    let drawn = fillPolygon(target, whole, colour);
    if (smooth) {
      const edge = strokePolyline(target, moved, hairline, colour, true, { smooth });
      return unionRects(drawn, edge);
    }
    for (const down of [0.5, 1]) {
      const lower = whole.map((p) => point(p.x, p.y + down));
      drawn = unionRects(drawn, fillPolygon(target, lower, colour));
    }
    return drawn;
  });
}

const strokePath = (
  bitmap: Bitmap,
  ink: ShapeInk,
  colour: Rgba8,
  points: readonly PixelPoint[],
  closed: boolean,
): PixelRect =>
  evenly(bitmap, ink, colour, points, (target, paint, at) => {
    const moved = points.map(at);
    const path = ink.smooth ? moved : moved.map(wholePoint);
    return strokePolyline(target, path, ink.brush, paint, closed, ink);
  });

/**
 * Draw in a translucent colour without darkening the places where the pieces of
 * the shape overlap: draw it solid to one side, then lay that down once.
 * `points` are any that bound the shape.
 */
function evenly(
  bitmap: Bitmap,
  ink: ShapeInk,
  colour: Rgba8,
  points: readonly PixelPoint[],
  draw: (target: Bitmap, colour: Rgba8, at: (p: PixelPoint) => PixelPoint) => PixelRect,
): PixelRect {
  const alpha = alphaOf(colour);
  if (alpha === 0 || alpha === 255) return draw(bitmap, colour, (p) => p);

  // Room for the thickest thing beyond the points, the arrow's head.
  const reach = Math.max(4, ink.brush.size * 2) + 2;
  let box = EMPTY_RECT;
  for (const p of points) {
    const spot = pixelRect(Math.floor(p.x) - reach, Math.floor(p.y) - reach, 0, 0);
    box = unionRects(box, { ...spot, width: reach * 2 + 2, height: reach * 2 + 2 });
  }
  box = intersectRects(box, bitmap.bounds);
  if (isEmptyRect(box)) return EMPTY_RECT;

  const layer = new Bitmap(box.width, box.height, CLEAR);
  const solid = (unpremultiply(colour) | 0xff000000) >>> 0;
  const drawn = draw(layer, solid, (p) => point(p.x - box.x, p.y - box.y));
  for (let y = drawn.y; y < drawn.y + drawn.height; y++) {
    for (let x = drawn.x; x < drawn.x + drawn.width; x++) {
      const pixel = layer.words[y * layer.width + x]!;
      if (pixel === 0) continue;
      const i = (y + box.y) * bitmap.width + x + box.x;
      bitmap.words[i] = compositeOver(withCoverage(pixel, alpha), bitmap.words[i]!);
    }
  }
  return isEmptyRect(drawn) ? drawn : { ...drawn, x: drawn.x + box.x, y: drawn.y + box.y };
}
