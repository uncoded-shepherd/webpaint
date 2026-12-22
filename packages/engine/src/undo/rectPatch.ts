import type { Bitmap } from '../pixels/bitmap.ts';
import type { PixelPatch } from '../pixels/bitmap.ts';
import type { PixelRect } from '../pixels/geometry.ts';
import { EMPTY_RECT, unionRects } from '../pixels/geometry.ts';
import type { TextObject } from '../text/textModel.ts';
import { utf8Length } from '../text/textModel.ts';

/**
 * For an edit that replaces the whole canvas, of the same size or another: the
 * canvas from the other side of the step. Undo and redo trade it for the live
 * one, so a step holds one canvas and never two.
 */
export interface CanvasSwap {
  readonly canvas: Bitmap;
  /** Covers the canvas on both sides. */
  readonly dirty: PixelRect;
}

/** One undoable step. Only the pixels it changed are kept. */
export interface PixelEdit {
  /** Shown after "Undo" and "Redo". */
  readonly name: string;
  readonly before: PixelPatch;
  readonly after: PixelPatch;
  readonly swap?: CanvasSwap;
  /** The number a step badge took, so undoing it gives the number back. */
  readonly badgeNumber?: number;
  /** The text objects on each side, when the step changed them. */
  readonly textBefore?: readonly TextObject[];
  readonly textAfter?: readonly TextObject[];
  readonly textDirtyRect?: PixelRect;
}

export const EMPTY_PATCH: PixelPatch = Object.freeze({
  rect: EMPTY_RECT,
  pixels: new Uint32Array(0),
});

const textBytes = (objects: readonly TextObject[] | undefined): number =>
  // An estimate: the text itself, plus a fixed allowance for the object overhead.
  (objects ?? []).reduce(
    (total, object) =>
      total +
      128 +
      object.runs.reduce(
        (sum, run) => sum + 96 + utf8Length(run.text) + utf8Length(run.style.fontName),
        0,
      ),
    0,
  );

export function editByteCount(edit: PixelEdit): number {
  return (
    edit.before.pixels.byteLength +
    edit.after.pixels.byteLength +
    (edit.swap?.canvas.byteCount ?? 0) +
    textBytes(edit.textBefore) +
    textBytes(edit.textAfter)
  );
}

/** Everything undoing or redoing the step repaints. */
export function editDirtyRect(edit: PixelEdit): PixelRect {
  const pixels = edit.swap?.dirty ?? unionRects(edit.before.rect, edit.after.rect);
  return unionRects(pixels, edit.textDirtyRect ?? EMPTY_RECT);
}
