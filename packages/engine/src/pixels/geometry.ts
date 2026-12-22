import { roundAway } from './numbers.ts';

/** A whole pixel on the canvas. Points are integers everywhere in the engine. */
export interface PixelPoint {
  readonly x: number;
  readonly y: number;
}

export interface PixelSize {
  readonly width: number;
  readonly height: number;
}

/** Half-open: covers `x ..< x + width`. Empty when either side is 0. */
export interface PixelRect extends PixelPoint, PixelSize {}

/**
 * What a mutating engine call touched, or `null` when nothing changed. It never
 * holds an empty rect, so `if (dirty)` is the whole test.
 */
export type DirtyRect = PixelRect | null;

export const EMPTY_RECT: PixelRect = Object.freeze({ x: 0, y: 0, width: 0, height: 0 });

export const point = (x: number, y: number): PixelPoint => ({ x, y });

/** Negative sides become 0. */
export function pixelRect(x: number, y: number, width: number, height: number): PixelRect {
  return { x, y, width: Math.max(0, width), height: Math.max(0, height) };
}

/** The rect covering both corner pixels, whichever way the drag went. */
export function rectFromCorners(a: PixelPoint, b: PixelPoint): PixelRect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x, b.x) - x + 1, height: Math.max(a.y, b.y) - y + 1 };
}

export const isEmptyRect = (r: PixelRect): boolean => r.width === 0 || r.height === 0;
export const rectArea = (r: PixelRect): number => r.width * r.height;

export const pointsEqual = (a: PixelPoint, b: PixelPoint): boolean => a.x === b.x && a.y === b.y;

export const isNear = (a: PixelPoint, b: PixelPoint, distance: number): boolean =>
  Math.abs(a.x - b.x) <= distance && Math.abs(a.y - b.y) <= distance;

export const rectsEqual = (a: PixelRect, b: PixelRect): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export const rectContains = (r: PixelRect, p: PixelPoint): boolean =>
  p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

export function intersectRects(a: PixelRect, b: PixelRect): PixelRect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const maxX = Math.min(a.x + a.width, b.x + b.width);
  const maxY = Math.min(a.y + a.height, b.y + b.height);
  return maxX > x && maxY > y ? { x, y, width: maxX - x, height: maxY - y } : EMPTY_RECT;
}

/** An empty side adds nothing, wherever its origin is. */
export function unionRects(a: PixelRect, b: PixelRect): PixelRect {
  if (isEmptyRect(a)) return b;
  if (isEmptyRect(b)) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

export const insetRect = (r: PixelRect, amount: number): PixelRect =>
  pixelRect(r.x + amount, r.y + amount, r.width - amount * 2, r.height - amount * 2);

/** Turn a rect that may be empty into the public "nothing changed" form. */
export const asDirty = (r: PixelRect): DirtyRect => (isEmptyRect(r) ? null : r);

/** Union of two dirty results. */
export function unionDirty(a: DirtyRect, b: DirtyRect): DirtyRect {
  return a && b ? unionRects(a, b) : (a ?? b);
}

// Resize handles, on any rectangle: floating content and text boxes share them.

export const RECT_HANDLES = [
  'topLeft',
  'top',
  'topRight',
  'left',
  'right',
  'bottomLeft',
  'bottom',
  'bottomRight',
] as const;
export type RectHandle = (typeof RECT_HANDLES)[number];

const movesLeft = (h: RectHandle): boolean => h === 'topLeft' || h === 'left' || h === 'bottomLeft';
const movesRight = (h: RectHandle): boolean =>
  h === 'topRight' || h === 'right' || h === 'bottomRight';
const movesTop = (h: RectHandle): boolean => h === 'topLeft' || h === 'top' || h === 'topRight';
const movesBottom = (h: RectHandle): boolean =>
  h === 'bottomLeft' || h === 'bottom' || h === 'bottomRight';

export function handleCentre(r: PixelRect, handle: RectHandle): PixelPoint {
  return {
    x: movesLeft(handle)
      ? r.x
      : movesRight(handle)
        ? r.x + r.width - 1
        : r.x + Math.floor(r.width / 2),
    y: movesTop(handle)
      ? r.y
      : movesBottom(handle)
        ? r.y + r.height - 1
        : r.y + Math.floor(r.height / 2),
  };
}

export const handleCentres = (
  r: PixelRect,
): readonly { readonly handle: RectHandle; readonly centre: PixelPoint }[] =>
  RECT_HANDLES.map((handle) => ({ handle, centre: handleCentre(r, handle) }));

/**
 * The nearest handle within reach. The reach is capped at a third of the shorter
 * side, so a small box keeps a middle that can still be grabbed to move it.
 */
export function handleAt(r: PixelRect, p: PixelPoint, tolerance: number): RectHandle | null {
  const reach = Math.min(tolerance, Math.max(1, Math.floor(Math.min(r.width, r.height) / 3)));
  let best: RectHandle | null = null;
  let bestDistance = Infinity;
  for (const handle of RECT_HANDLES) {
    const centre = handleCentre(r, handle);
    const dx = Math.abs(centre.x - p.x);
    const dy = Math.abs(centre.y - p.y);
    if (dx > reach || dy > reach) continue;
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      best = handle;
      bestDistance = distance;
    }
  }
  return best;
}

/** The rect after dragging one handle; never smaller than 1x1, never flipped. */
export function dragHandle(
  r: PixelRect,
  handle: RectHandle,
  to: PixelPoint,
  uniform: boolean,
): PixelRect {
  let left = r.x;
  let top = r.y;
  let right = r.x + r.width;
  let bottom = r.y + r.height;
  if (movesLeft(handle)) left = Math.min(to.x, right - 1);
  if (movesRight(handle)) right = Math.max(to.x + 1, left + 1);
  if (movesTop(handle)) top = Math.min(to.y, bottom - 1);
  if (movesBottom(handle)) bottom = Math.max(to.y + 1, top + 1);
  if (!uniform || isEmptyRect(r)) return pixelRect(left, top, right - left, bottom - top);

  // Keep the original proportions, driven by whichever axis was pulled further.
  const scale = Math.max((right - left) / r.width, (bottom - top) / r.height);
  const width = Math.max(1, roundAway(r.width * scale));
  const height = Math.max(1, roundAway(width / (r.width / r.height)));
  return {
    x: movesLeft(handle) ? right - width : left,
    y: movesTop(handle) ? bottom - height : top,
    width,
    height,
  };
}
