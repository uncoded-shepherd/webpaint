import type { PaintColour } from '../colour/paintColour.ts';
import { colourToPixel } from '../colour/paintColour.ts';
import { Bitmap } from '../pixels/bitmap.ts';
import type { PixelPoint, PixelRect, PixelSize } from '../pixels/geometry.ts';
import { isEmptyRect, point, rectsEqual, unionRects } from '../pixels/geometry.ts';
import { clamp } from '../pixels/numbers.ts';
import { matches } from '../pixels/raster.ts';
import { CLEAR } from '../pixels/rgba.ts';
import { resample } from './resample.ts';

// Whole-image operations. Each returns a new bitmap and leaves its input alone,
// so they run the same inline and in the heavy worker. `null` means the result
// would be too large, or that there is nothing to do.

/** Degrees clockwise. */
export type QuarterTurn = 90 | 180 | 270;
export type Scaling = 'nearest' | 'smooth';

export function flippedHorizontally(bitmap: Bitmap): Bitmap {
  const { width } = bitmap;
  const out = bitmap.clone();
  for (let start = 0; start < out.words.length; start += width) {
    out.words.subarray(start, start + width).reverse();
  }
  return out;
}

export function flippedVertically(bitmap: Bitmap): Bitmap {
  const { width, height } = bitmap;
  const out = new Bitmap(width, height, CLEAR);
  for (let y = 0; y < height; y++) {
    out.words.set(bitmap.words.subarray(y * width, (y + 1) * width), (height - 1 - y) * width);
  }
  return out;
}

/** Moves pixels and never mixes them, so four quarter turns are exact. */
export function turned(bitmap: Bitmap, turn: QuarterTurn): Bitmap {
  if (turn === 180) {
    const out = bitmap.clone();
    out.words.reverse();
    return out;
  }
  const { width, height, words } = bitmap;
  const out = new Bitmap(height, width, CLEAR);
  // Where the first source pixel lands, and how far one step right or down moves.
  const clockwise = turn === 90;
  const first = clockwise ? height - 1 : (width - 1) * height;
  const across = clockwise ? height : -height;
  const down = clockwise ? -1 : 1;
  for (let y = 0, from = 0; y < height; y++) {
    let to = first + y * down;
    for (let x = 0; x < width; x++, to += across) out.words[to] = words[from++]!;
  }
  return out;
}

/** Any angle, clockwise; grows the canvas and fills the corners. */
export function rotated(bitmap: Bitmap, degrees: number, fill: PaintColour): Bitmap | null {
  if (!Number.isFinite(degrees)) return null;
  const angle = ((degrees % 360) + 360) % 360;
  if (angle === 0) return bitmap.clone();
  if (angle === 90 || angle === 180 || angle === 270) return turned(bitmap, angle);

  const { width, height } = bitmap;
  const radians = (angle * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  // The margin keeps rounding noise in the sine from adding an empty column.
  const side = (a: number, b: number): number =>
    Math.ceil(Math.abs(a * cos) + Math.abs(b * sin) - 1e-9);
  const size = { width: side(width, height), height: side(height, width) };
  const centre = { x: width / 2, y: height / 2 };
  const middle = { x: size.width / 2, y: size.height / 2 };
  return warped(bitmap, size, fill, {
    xx: cos,
    xy: sin,
    yx: -sin,
    yy: cos,
    x: centre.x - cos * middle.x - sin * middle.y,
    y: centre.y + sin * middle.x - cos * middle.y,
  });
}

/** Just short of a right angle, where the result would be endless. */
const STEEPEST_SKEW = 1.4;

export function skewed(
  bitmap: Bitmap,
  horizontalDegrees: number,
  verticalDegrees: number,
  fill: PaintColour,
): Bitmap | null {
  if (!Number.isFinite(horizontalDegrees) || !Number.isFinite(verticalDegrees)) return null;
  if (horizontalDegrees === 0 && verticalDegrees === 0) return bitmap.clone();
  const slope = (degrees: number): number =>
    Math.tan(clamp((degrees * Math.PI) / 180, -STEEPEST_SKEW, STEEPEST_SKEW));
  const h = slope(horizontalDegrees);
  const v = slope(verticalDegrees);
  const { width, height } = bitmap;
  const size = {
    width: Math.trunc(width + Math.abs(h) * height),
    height: Math.trunc(height + Math.abs(v) * width),
  };
  // Leaning left moves the image left of its origin, so it is shifted back.
  const left = h < 0 ? -h * height : 0;
  const top = v < 0 ? -v * width : 0;
  const scale = 1 / (1 - h * v);
  // The two slants together can fold the image into a line.
  if (!Number.isFinite(scale) || Math.abs(scale) > 1e6) return null;
  return warped(bitmap, size, fill, {
    xx: scale,
    xy: -h * scale,
    yx: -v * scale,
    yy: scale,
    x: (h * top - left) * scale,
    y: (v * left - top) * scale,
  });
}

/** Where a point of the result comes from: `x' = xx * x + xy * y + x`, and the same for y. */
interface Mapping extends PixelPoint {
  readonly xx: number;
  readonly xy: number;
  readonly yx: number;
  readonly yy: number;
}

/**
 * Draw the image through a mapping, blending the four pixels round each point.
 * The fill shows only where the image does not reach: a transparent part of the
 * image stays transparent, as it does when the canvas grows.
 */
function warped(bitmap: Bitmap, size: PixelSize, fill: PaintColour, map: Mapping): Bitmap | null {
  if (!Bitmap.isSizeSupported(size.width, size.height)) return null;
  const backdrop = colourToPixel(fill);
  const out = new Bitmap(size.width, size.height, backdrop);
  const { width, height, words, data } = bitmap;
  const under = [0, 8, 16, 24].map((shift) => (backdrop >>> shift) & 255);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      // Pixel centres on both sides, then back to the corner of the sample.
      const sx = map.xx * (x + 0.5) + map.xy * (y + 0.5) + map.x - 0.5;
      const sy = map.yx * (x + 0.5) + map.yy * (y + 0.5) + map.y - 0.5;
      if (sx <= -1 || sy <= -1 || sx >= width || sy >= height) continue;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const index = y * size.width + x;
      const left = x0 >= 0;
      const right = x0 + 1 < width;
      const above = y0 >= 0;
      const below = y0 + 1 < height;
      const from = y0 * width + x0;
      if (left && right && above && below) {
        const colour = words[from]!;
        if (
          colour === words[from + 1] &&
          colour === words[from + width] &&
          colour === words[from + width + 1]
        ) {
          out.words[index] = colour;
          continue;
        }
      }
      const a = left && above ? (1 - fx) * (1 - fy) : 0;
      const b = right && above ? fx * (1 - fy) : 0;
      const c = left && below ? (1 - fx) * fy : 0;
      const d = right && below ? fx * fy : 0;
      const rest = 1 - a - b - c - d;
      const at = from * 4;
      const beneath = at + width * 4;
      for (let channel = 0; channel < 4; channel++) {
        out.data[index * 4 + channel] = Math.floor(
          (a && a * data[at + channel]!) +
            (b && b * data[at + 4 + channel]!) +
            (c && c * data[beneath + channel]!) +
            (d && d * data[beneath + 4 + channel]!) +
            rest * under[channel]! +
            0.5,
        );
      }
    }
  }
  return out;
}

export function scaled(bitmap: Bitmap, size: PixelSize, scaling: Scaling): Bitmap | null {
  const { width, height } = size;
  if (!Bitmap.isSizeSupported(width, height)) return null;
  if (width === bitmap.width && height === bitmap.height) return bitmap.clone();
  if (scaling === 'smooth') return resample(bitmap, size);

  const out = new Bitmap(width, height, CLEAR);
  const columns = Array.from({ length: width }, (_, x) => Math.floor((x * bitmap.width) / width));
  let previous = -1;
  for (let y = 0; y < height; y++) {
    const start = y * width;
    const row = Math.floor((y * bitmap.height) / height);
    if (row === previous) {
      out.words.copyWithin(start, start - width, start);
      continue;
    }
    previous = row;
    for (let x = 0; x < width; x++) {
      out.words[start + x] = bitmap.words[row * bitmap.width + columns[x]!]!;
    }
  }
  return out;
}

export function cropped(bitmap: Bitmap, rect: PixelRect): Bitmap | null {
  const { rect: found, pixels } = bitmap.extract(rect);
  if (isEmptyRect(found)) return null;
  return Bitmap.fromBuffer(found.width, found.height, pixels.buffer as ArrayBuffer);
}

/**
 * Change the canvas size, keeping the pixels at the top left. A size that is not
 * supported gives the image back as it is.
 */
export function resizedCanvas(bitmap: Bitmap, size: PixelSize, fill: PaintColour): Bitmap {
  if (!Bitmap.isSizeSupported(size.width, size.height)) return bitmap;
  const out = new Bitmap(size.width, size.height, colourToPixel(fill));
  // A copy and not a blend: a transparent pixel stays transparent.
  out.restoreFrom(bitmap, bitmap.bounds);
  return out;
}

/**
 * Grow the canvas until `rect` fits, and say how far the picture moved: content
 * hanging off the top or left pushes it down and right. `null` when that would
 * be too large.
 */
export function canvasGrown(
  bitmap: Bitmap,
  rect: PixelRect,
  fill: PaintColour,
): { readonly canvas: Bitmap; readonly offset: PixelPoint } | null {
  const { bounds } = bitmap;
  const covers = unionRects(bounds, rect);
  if (rectsEqual(covers, bounds)) return { canvas: bitmap, offset: point(0, 0) };
  if (!Bitmap.isSizeSupported(covers.width, covers.height)) return null;
  const canvas = new Bitmap(covers.width, covers.height, colourToPixel(fill));
  const offset = point(0 - covers.x, 0 - covers.y);
  canvas.restorePatch({ rect: { ...bounds, ...offset }, pixels: bitmap.words });
  return { canvas, offset };
}

/** `null` when there is no uniform border to take off. */
export function trimmedBorder(bitmap: Bitmap, tolerance = 6): Bitmap | null {
  const inner = areaInsideBorder(bitmap, tolerance);
  return inner && cropped(bitmap, inner);
}

/** What `trimmedBorder` keeps, or null when there is nothing to trim. */
export function areaInsideBorder(bitmap: Bitmap, tolerance = 6): PixelRect | null {
  const { width, height, words } = bitmap;
  const border = words[0]!;
  const isBorder = (from: number, count: number, step: number): boolean => {
    for (let i = from, left = count; left > 0; left--, i += step) {
      if (!matches(words[i]!, border, tolerance)) return false;
    }
    return true;
  };
  let top = 0;
  while (top < height && isBorder(top * width, width, 1)) top++;
  // All border is no border: there would be nothing left.
  if (top === height) return null;
  let bottom = height;
  while (isBorder((bottom - 1) * width, width, 1)) bottom--;
  const rows = bottom - top;
  let left = 0;
  while (isBorder(top * width + left, rows, width)) left++;
  let right = width;
  while (isBorder(top * width + right - 1, rows, width)) right--;
  const inner = { x: left, y: top, width: right - left, height: rows };
  return rectsEqual(inner, bitmap.bounds) ? null : inner;
}
