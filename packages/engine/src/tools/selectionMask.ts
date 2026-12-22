import { Bitmap } from '../pixels/bitmap.ts';
import type { PixelPoint, PixelRect } from '../pixels/geometry.ts';
import {
  intersectRects,
  isEmptyRect,
  rectArea,
  rectContains,
  rectsEqual,
  unionRects,
} from '../pixels/geometry.ts';
import { roundAway } from '../pixels/numbers.ts';
import type { Rgba8 } from '../pixels/rgba.ts';
import { CLEAR } from '../pixels/rgba.ts';

/**
 * The selected region: a box, plus one byte per pixel of it (0 or 255) when the
 * region is not the whole box. `mask` is `null` for a plain rectangle.
 */
export interface Selection {
  readonly bounds: PixelRect;
  readonly mask: Uint8Array | null;
}

/** A mask of the wrong length is dropped rather than read out of step. */
export const createSelection = (bounds: PixelRect, mask: Uint8Array | null = null): Selection => ({
  bounds,
  mask: mask?.length === rectArea(bounds) ? mask : null,
});

export function selectionCoverage({ bounds, mask }: Selection, p: PixelPoint): number {
  if (!rectContains(bounds, p)) return 0;
  return mask ? mask[(p.y - bounds.y) * bounds.width + p.x - bounds.x]! : 255;
}

export const selectionContains = (selection: Selection, p: PixelPoint): boolean =>
  selectionCoverage(selection, p) > 0;

/** Run `transform` over every selected pixel. */
export function mapSelection(
  bitmap: Bitmap,
  { bounds, mask }: Selection,
  transform: (pixel: Rgba8) => Rgba8,
): void {
  if (!mask) {
    bitmap.map(bounds, transform);
    return;
  }
  const clipped = intersectRects(bounds, bitmap.bounds);
  const { words } = bitmap;
  for (let y = clipped.y; y < clipped.y + clipped.height; y++) {
    let from = (y - bounds.y) * bounds.width + clipped.x - bounds.x;
    const start = y * bitmap.width + clipped.x;
    for (let i = start; i < start + clipped.width; i++, from++) {
      if (mask[from] !== 0) words[i] = transform(words[i]!);
    }
  }
}

/** Put a colour into every selected pixel. It replaces, so a clear colour makes a hole. */
export function fillSelection(bitmap: Bitmap, selection: Selection, pixel: Rgba8): void {
  const { bounds, mask } = selection;
  if (!mask) {
    bitmap.fill(bounds, pixel);
    return;
  }
  const { words, width } = bitmap;
  const shared = intersectRects(bounds, bitmap.bounds);
  for (let y = shared.y; y < shared.y + shared.height; y++) {
    let from = (y - bounds.y) * bounds.width + shared.x - bounds.x;
    const start = y * width + shared.x;
    for (let i = start; i < start + shared.width; i++) if (mask[from++] !== 0) words[i] = pixel;
  }
}

/** The selected pixels on clear, or `null` when none of them are on the bitmap. */
export function extractSelection(bitmap: Bitmap, { bounds, mask }: Selection): Bitmap | null {
  const { rect, pixels } = bitmap.extract(bounds);
  if (isEmptyRect(rect)) return null;
  if (mask) {
    // The mask is addressed from its own corner, which can be off the canvas.
    let i = 0;
    for (let y = rect.y; y < rect.y + rect.height; y++) {
      let from = (y - bounds.y) * bounds.width + rect.x - bounds.x;
      for (let x = 0; x < rect.width; x++, i++) if (mask[from++] === 0) pixels[i] = CLEAR;
    }
  }
  return Bitmap.fromBuffer(rect.width, rect.height, pixels.buffer as ArrayBuffer);
}

/** The ellipse that fits `box`, on the canvas. `null` when less than 2 pixels of a side are. */
export function ellipseSelection(box: PixelRect, canvas: PixelRect): Selection | null {
  const bounds = intersectRects(box, canvas);
  if (bounds.width < 2 || bounds.height < 2) return null;
  const rx = box.width / 2;
  const ry = box.height / 2;
  const mask = new Uint8Array(rectArea(bounds));
  let i = 0;
  for (let y = bounds.y; y < bounds.y + bounds.height; y++) {
    const dy = (y + 0.5 - box.y - ry) / ry;
    for (let x = bounds.x; x < bounds.x + bounds.width; x++, i++) {
      const dx = (x + 0.5 - box.x - rx) / rx;
      if (dx * dx + dy * dy <= 1) mask[i] = 255;
    }
  }
  return mask.includes(255) ? { bounds, mask } : null;
}

/**
 * The inside of a traced outline, closed from its last point to its first. By
 * the rule that fills a polygon, so the two agree on what is inside.
 */
export function freeformSelection(
  points: readonly PixelPoint[],
  canvas: PixelRect,
): Selection | null {
  if (points.length < 3) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { x, y } of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const left = Math.max(canvas.x, minX);
  const top = Math.max(canvas.y, minY);
  const right = Math.min(canvas.x + canvas.width, maxX + 1);
  const bottom = Math.min(canvas.y + canvas.height, maxY + 1);
  if (left >= right || top >= bottom) return null;
  const bounds = { x: left, y: top, width: right - left, height: bottom - top };
  const mask = new Uint8Array(rectArea(bounds));

  // Edges in order of their first row join the scan as it reaches them. Testing
  // every edge on every row is too slow for a long outline while it is drawn.
  const edges: { first: number; end: number; a: PixelPoint; b: PixelPoint }[] = [];
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length]!;
    const first = Math.max(top, Math.min(a.y, b.y));
    const end = Math.min(bottom, Math.max(a.y, b.y));
    if (first < end) edges.push({ first, end, a, b });
  });
  edges.sort((p, q) => p.first - q.first);

  let active: typeof edges = [];
  let next = 0;
  for (let y = top; y < bottom; y++) {
    if (active.some(({ end }) => end <= y)) active = active.filter(({ end }) => end > y);
    while (next < edges.length && edges[next]!.first <= y) active.push(edges[next++]!);
    const crossings = active.map(({ a, b }) => a.x + ((y + 0.5 - a.y) / (b.y - a.y)) * (b.x - a.x));
    crossings.sort((p, q) => p - q);
    const row = (y - top) * bounds.width - left;
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const from = Math.max(left, roundAway(crossings[i]!));
      const to = Math.min(right, roundAway(crossings[i + 1]!));
      if (from < to) mask.fill(255, row + from, row + to);
    }
  }
  return mask.includes(255) ? { bounds, mask } : null;
}

/** Write `value` into a mask laid over `area` wherever the selection covers it. */
export function selectionInto(
  mask: Uint8Array,
  area: PixelRect,
  selection: Selection,
  value: number,
): void {
  const { bounds, mask: own } = selection;
  const shared = intersectRects(bounds, area);
  for (let y = shared.y; y < shared.y + shared.height; y++) {
    const start = (y - area.y) * area.width + shared.x - area.x;
    if (!own) {
      mask.fill(value, start, start + shared.width);
      continue;
    }
    let from = (y - bounds.y) * bounds.width + shared.x - bounds.x;
    for (let i = start; i < start + shared.width; i++) if (own[from++] !== 0) mask[i] = value;
  }
}

/** A mask of its own over all of `area`, 255 where it is selected. */
export function maskOver(area: PixelRect, selection: Selection): Uint8Array {
  if (selection.mask && rectsEqual(selection.bounds, area)) return selection.mask.slice();
  const mask = new Uint8Array(rectArea(area));
  selectionInto(mask, area, selection, 255);
  return mask;
}

/** Shrink a mask to the pixels it covers. All of them is a rectangle, none is `null`. */
function tightened(area: PixelRect, mask: Uint8Array): Selection | null {
  let top = -1;
  let bottom = -1;
  let left = area.width;
  let right = 0;
  let count = 0;
  for (let y = 0; y < area.height; y++) {
    const start = y * area.width;
    for (let x = 0; x < area.width; x++) {
      if (mask[start + x] === 0) continue;
      count++;
      if (top < 0) top = y;
      bottom = y + 1;
      if (x < left) left = x;
      if (x >= right) right = x + 1;
    }
  }
  if (count === 0) return null;
  const width = right - left;
  const height = bottom - top;
  const bounds = { x: area.x + left, y: area.y + top, width, height };
  if (count === width * height) return { bounds, mask: null };
  if (width === area.width && height === area.height) return { bounds, mask };
  const tight = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const from = (top + y) * area.width + left;
    tight.set(mask.subarray(from, from + width), y * width);
  }
  return { bounds, mask: tight };
}

/** Both regions as one. */
export function addSelections(a: Selection, b: Selection): Selection {
  const area = unionRects(a.bounds, b.bounds);
  const mask = new Uint8Array(rectArea(area));
  selectionInto(mask, area, a, 255);
  selectionInto(mask, area, b, 255);
  return tightened(area, mask)!;
}

/** What is left of `from`, or `null` when nothing is. */
export function subtractSelection(from: Selection, taken: Selection): Selection | null {
  const mask = new Uint8Array(rectArea(from.bounds));
  selectionInto(mask, from.bounds, from, 255);
  selectionInto(mask, from.bounds, taken, 0);
  return tightened(from.bounds, mask);
}

/** How many pixels are selected. */
export function selectionArea({ bounds, mask }: Selection): number {
  if (!mask) return rectArea(bounds);
  let count = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] !== 0) count++;
  return count;
}
