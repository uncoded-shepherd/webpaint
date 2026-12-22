import type { PixelPoint, PixelRect, PixelSize, RectHandle } from '../pixels/geometry.ts';
import { intersectRects, isEmptyRect, pixelRect } from '../pixels/geometry.ts';

/** Shorter than this in either direction, a drag was meant as a click. */
export const SMALLEST_TEXT_BOX = 8;

/** A click still gets a usable box: this wide where the canvas has room. */
const CLICK_WIDTH = 240;

const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));

/**
 * The box a drag or a click opens; `null` for none. A click makes one line, pulled
 * back inside the canvas, because a line that does not fit is not drawn at all.
 */
export function openTextBox(
  drag: PixelRect,
  canvas: PixelSize,
  pointSize: number,
  lineHeight: number,
): PixelRect | null {
  let box = drag;
  if (drag.width < SMALLEST_TEXT_BOX || drag.height < SMALLEST_TEXT_BOX) {
    const least = Math.min(canvas.width, Math.round(pointSize * 4));
    const x = clamp(drag.x, 0, canvas.width - least);
    const y = clamp(drag.y, 0, Math.max(0, canvas.height - lineHeight));
    // Not to the far edge: the box outlives the session and would claim every
    // later click along its row.
    box = pixelRect(x, y, Math.min(canvas.width - x, Math.max(least, CLICK_WIDTH)), lineHeight);
  }
  const inside = intersectRects(box, pixelRect(0, 0, canvas.width, canvas.height));
  return isEmptyRect(inside) || inside.width < 2 || inside.height < 2 ? null : inside;
}

/** A box, and the height somebody gave it. Text grows the box past that and never below. */
export interface SizedTextBox {
  readonly box: PixelRect;
  readonly floor: number;
}

export const fitTextBox = ({ box, floor }: SizedTextBox, textHeight: number): PixelRect => ({
  ...box,
  height: Math.max(floor, textHeight, 1),
});

/**
 * Drag one handle by the travel since the press, in canvas pixels.
 *
 * Only the edges the handle owns move. An edge stops at the canvas and at the
 * height of the text, and the opposite edge stays put. Text that needs more room
 * because it wraps grows the bottom, as it does for typing. A drag sideways leaves
 * the height somebody chose alone.
 */
export function resizeTextBox(
  start: SizedTextBox,
  handle: RectHandle,
  travel: PixelPoint,
  canvas: PixelSize,
  textHeight: (width: number) => number,
): SizedTextBox {
  const { box } = start;
  let left = box.x;
  let right = box.x + box.width;
  let top = box.y;
  let bottom = box.y + box.height;
  let { floor } = start;
  const name = handle.toLowerCase();
  if (name.includes('left')) left = clamp(left + travel.x, 0, right - SMALLEST_TEXT_BOX);
  if (name.includes('right')) {
    right = Math.min(
      Math.max(canvas.width, right),
      Math.max(right + travel.x, left + SMALLEST_TEXT_BOX),
    );
  }
  // The width settles first, because it decides how tall the text is.
  const needed = Math.max(SMALLEST_TEXT_BOX, textHeight(right - left));
  if (name.includes('top') && travel.y !== 0) {
    const wanted = clamp(top + travel.y, 0, bottom - SMALLEST_TEXT_BOX);
    floor = bottom - wanted;
    top = wanted <= bottom - needed ? wanted : Math.max(bottom - needed, Math.min(top, wanted));
  }
  if (name.includes('bottom') && travel.y !== 0) {
    bottom = Math.min(
      Math.max(canvas.height, bottom),
      Math.max(bottom + travel.y, top + SMALLEST_TEXT_BOX),
    );
    floor = bottom - top;
  }
  return { box: pixelRect(left, top, right - left, Math.max(floor, needed)), floor };
}

/** Where a box dragged from `start` may go: its corner stays on the canvas, so it can be caught again. */
export const moveTextBox = (start: PixelRect, to: PixelPoint, canvas: PixelSize): PixelRect => ({
  ...start,
  x: clamp(to.x, 0, Math.max(0, canvas.width - SMALLEST_TEXT_BOX)),
  y: clamp(to.y, 0, Math.max(0, canvas.height - SMALLEST_TEXT_BOX)),
});
