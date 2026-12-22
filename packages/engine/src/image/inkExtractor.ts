import { Bitmap } from '../pixels/bitmap.ts';
import { clamp, clampInt } from '../pixels/numbers.ts';
import type { Rgba8 } from '../pixels/rgba.ts';
import {
  CLEAR,
  alphaOf,
  blueOf,
  greenOf,
  redOf,
  unpremultiply,
  withCoverage,
} from '../pixels/rgba.ts';
import { cropped } from './transform.ts';

export type InkResult =
  | { readonly ok: true; readonly ink: Bitmap }
  /** Nothing dark enough to be ink, or so much of it that this is no signature. */
  | { readonly ok: false; readonly reason: 'noInkFound' | 'notASignature' };

/** Below this share of a full stroke, a dark spot is the grain of the paper. */
const FAINTEST_INK = 0.15;
/** A page with this much ink on it is a photo of something dark. */
const MOST_INK = 0.66;
/** Paper and ink are at least this far apart. */
const LEAST_CONTRAST = 40;

/**
 * Turn a picture of ink on paper into ink on nothing, trimmed to its own bounds.
 *
 * How dark a pixel is against the paper around it becomes its alpha, so the
 * edges of a stroke stay soft. The paper is measured in places and not once:
 * across a photo the light falls off, and one level for the whole page would
 * leave a gray wash at one end or eat the strokes at the other.
 */
export function extractInk(picture: Bitmap, colour: Rgba8, softness = 0.55): InkResult {
  const { width, height, words } = picture;
  const ink = new Bitmap(width, height, CLEAR);
  // Its own hue, whatever the alpha it came with.
  const solid = (unpremultiply(colour) | 0xff000000) >>> 0;
  const isDrawn = countWhere(words, (pixel) => alphaOf(pixel) === 0) * 2 > words.length;
  if (isDrawn) {
    // Mostly transparent: it was signed here and not photographed. There is no
    // paper to measure, and the alpha already is the ink.
    ink.words.set(words.map((pixel) => withCoverage(solid, alphaOf(pixel))));
  } else {
    const light = Uint8Array.from(words, luminance);
    const paper = percentile(light, 0.92);
    const core = percentile(light, 0.04);
    const contrast = paper - core;
    if (contrast < LEAST_CONTRAST) return { ok: false, reason: 'noInkFound' };

    // A tile full of ink would take the ink for its paper and erase it.
    const paperAt = paperField(light, width, height, core + contrast / 2);
    const full = 0.55 + 0.25 * (1 - clamp(softness, 0, 1));
    let i = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i++) {
        const level = paperAt(x, y);
        const depth = (level - light[i]!) / Math.max(1, (level - core) * full);
        if (depth > FAINTEST_INK) {
          ink.words[i] = withCoverage(solid, Math.round(Math.min(1, depth) * 255));
        }
      }
    }
  }

  const count = countWhere(ink.words, (pixel) => pixel !== CLEAR);
  if (count === 0) return { ok: false, reason: 'noInkFound' };
  if (count >= words.length * MOST_INK) return { ok: false, reason: 'notASignature' };
  despeckle(ink);
  const trimmed = trimmedToInk(ink);
  return trimmed ? { ok: true, ink: trimmed } : { ok: false, reason: 'noInkFound' };
}

function countWhere(words: Uint32Array, test: (pixel: Rgba8) => boolean): number {
  let count = 0;
  for (const pixel of words) if (test(pixel)) count++;
  return count;
}

/**
 * How light a pixel is, 0 to 255, with the alpha divided back out: a soft edge
 * must not read as darker than the stroke it belongs to. Clear is paper.
 */
export function luminance(pixel: Rgba8): number {
  const alpha = alphaOf(pixel);
  if (alpha === 0) return 255;
  const sum = 0.299 * redOf(pixel) + 0.587 * greenOf(pixel) + 0.114 * blueOf(pixel);
  return Math.min(255, Math.round((sum * 255) / alpha));
}

/** The value a given share of the way up, without sorting millions of pixels. */
export function percentile(values: Uint8Array, share: number): number {
  const histogram = new Uint32Array(256);
  for (const value of values) histogram[value]!++;
  return levelAt(histogram, values.length, share);
}

function levelAt(histogram: Uint32Array, count: number, share: number): number {
  const target = Math.round((count - 1) * share);
  let seen = 0;
  for (let level = 0; level < 256; level++) {
    seen += histogram[level]!;
    if (seen > target) return level;
  }
  return 255;
}

/**
 * How light the paper is at each point: measured per tile, blended between the
 * middles of the tiles. Large tiles, because one inside a thick stroke has no
 * paper to see. Near the top of each tile's range: from the middle of it, half
 * the paper would come out darker than itself.
 */
function paperField(
  light: Uint8Array,
  width: number,
  height: number,
  darkest: number,
): (x: number, y: number) => number {
  const tile = clampInt(Math.max(width, height) / 12, 8, 64);
  const columns = Math.ceil(width / tile);
  const rows = Math.ceil(height / tile);
  const levels = new Float64Array(columns * rows);
  const histogram = new Uint32Array(256);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const right = Math.min(width, (column + 1) * tile);
      const bottom = Math.min(height, (row + 1) * tile);
      histogram.fill(0);
      for (let y = row * tile; y < bottom; y++) {
        for (let x = column * tile; x < right; x++) histogram[light[y * width + x]!]!++;
      }
      const count = (right - column * tile) * (bottom - row * tile);
      levels[row * columns + column] = Math.max(darkest, levelAt(histogram, count, 0.97));
    }
  }
  return (x, y) => {
    const gx = clamp((x + 0.5) / tile - 0.5, 0, columns - 1);
    const gy = clamp((y + 0.5) / tile - 0.5, 0, rows - 1);
    const left = Math.floor(gx);
    const top = Math.floor(gy) * columns;
    const right = Math.min(left + 1, columns - 1);
    const bottom = Math.min(top + columns, (rows - 1) * columns);
    const between = (a: number, b: number, t: number): number => a + (b - a) * t;
    return between(
      between(levels[top + left]!, levels[top + right]!, gx - left),
      between(levels[bottom + left]!, levels[bottom + right]!, gx - left),
      gy - Math.floor(gy),
    );
  };
}

/**
 * Clear every pixel with fewer than two inked neighbors. Handwriting is joined
 * up, so a lone dot is grain, and one in a corner would stretch the trimmed box
 * over the whole page. A higher threshold would take faint pencil with it.
 */
export function despeckle(bitmap: Bitmap): void {
  const { width, height, words } = bitmap;
  const source = words.slice();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      if (alphaOf(source[at]!) === 0) continue;
      let neighbours = -1;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          if (alphaOf(source[ny * width + nx]!) !== 0) neighbours++;
        }
      }
      if (neighbours < 2) words[at] = CLEAR;
    }
  }
}

/** Without this, the handles of a placed signature sit far from any ink. */
function trimmedToInk(bitmap: Bitmap): Bitmap | null {
  const { width, height, words } = bitmap;
  let left = width;
  let top = height;
  let right = 0;
  let bottom = 0;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (words[i] === CLEAR) continue;
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = y + 1;
    }
  }
  if (right === 0) return null;
  return cropped(bitmap, { x: left, y: top, width: right - left, height: bottom - top });
}
