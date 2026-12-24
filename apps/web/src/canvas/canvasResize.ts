import type { PixelSize } from '@app/engine';
import { Bitmap } from '@app/engine';

/**
 * The squares beside the picture that change the canvas size. Only the right,
 * the bottom and the corner between them: Canvas size keeps the picture at the
 * top left, so a handle on the left or the top could not do what it shows.
 */
export type CanvasHandle = 'right' | 'bottom' | 'bottomRight';

export const CANVAS_HANDLES: readonly CanvasHandle[] = ['right', 'bottom', 'bottomRight'];

export const CANVAS_HANDLE_NAMES: Readonly<Record<CanvasHandle, string>> = {
  right: 'Resize canvas: right edge',
  bottom: 'Resize canvas: bottom edge',
  bottomRight: 'Resize canvas: bottom right corner',
};

export const CANVAS_HANDLE_CURSORS: Readonly<Record<CanvasHandle, string>> = {
  right: 'ew-resize',
  bottom: 'ns-resize',
  bottomRight: 'nwse-resize',
};

const movesWidth = (handle: CanvasHandle): boolean => handle !== 'bottom';
const movesHeight = (handle: CanvasHandle): boolean => handle !== 'right';

const side = (length: number): number =>
  Math.min(Bitmap.maximumDimension, Math.max(1, Math.round(length)));

/**
 * The size a handle dragged by `dx`, `dy` canvas pixels asks for, in whole pixels
 * from 1 to the longest side a picture may have. With `keepsShape`, the corner
 * keeps the proportions of `from`, following the side that moved further.
 */
export function draggedSize(
  handle: CanvasHandle,
  from: PixelSize,
  dx: number,
  dy: number,
  keepsShape = false,
): PixelSize {
  const width = movesWidth(handle) ? from.width + dx : from.width;
  const height = movesHeight(handle) ? from.height + dy : from.height;
  if (!keepsShape || handle !== 'bottomRight') {
    return { width: side(width), height: side(height) };
  }
  const across = width / from.width;
  const down = height / from.height;
  const wanted = Math.abs(across - 1) >= Math.abs(down - 1) ? across : down;
  // Neither side may leave the limits, or the shape would not hold.
  const least = Math.max(1 / from.width, 1 / from.height);
  const most = Math.min(
    Bitmap.maximumDimension / from.width,
    Bitmap.maximumDimension / from.height,
  );
  const factor = Math.min(most, Math.max(least, wanted));
  return { width: side(from.width * factor), height: side(from.height * factor) };
}

/** What an arrow key does on a handle: 1 px, or 10 with Shift. Null for a key it does not take. */
export function nudgedSize(
  handle: CanvasHandle,
  from: PixelSize,
  key: string,
  isLarge: boolean,
): PixelSize | null {
  const step = isLarge ? 10 : 1;
  const across = { ArrowRight: step, ArrowLeft: -step }[key];
  const down = { ArrowDown: step, ArrowUp: -step }[key];
  if (across !== undefined && movesWidth(handle)) return draggedSize(handle, from, across, 0);
  if (down !== undefined && movesHeight(handle)) return draggedSize(handle, from, 0, down);
  return null;
}

/** Within the limits on each side, and still more pixels than a picture may have. */
export const isTooLarge = ({ width, height }: PixelSize): boolean =>
  !Bitmap.isSizeSupported(width, height);

export const sizeText = (size: PixelSize): string =>
  `${size.width} × ${size.height} px${isTooLarge(size) ? ', too large' : ''}`;
