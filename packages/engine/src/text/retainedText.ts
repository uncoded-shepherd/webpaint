import type { Bitmap, PixelPatch } from '../pixels/bitmap.ts';
import type { PixelRect } from '../pixels/geometry.ts';
import { EMPTY_RECT, intersectRects, isEmptyRect, unionRects } from '../pixels/geometry.ts';
import type { TextObject, TextRasterizer } from './textModel.ts';

/** Everything the boxes cover; empty for none. */
export const textBounds = (objects: readonly TextObject[]): PixelRect =>
  objects.reduce((area, { frame }) => unionRects(area, frame), EMPTY_RECT);

/** Draw the boxes into the picture, in order: later ones lie on top. */
export function drawTextObjects(
  canvas: Bitmap,
  objects: readonly TextObject[],
  rasterizer: TextRasterizer,
): void {
  for (const { frame, runs } of objects) {
    const { ink, cut } = rasterizer.rasterize(runs, frame.width, frame.height);
    canvas.composite(ink, frame);
    if (cut) cutOut(canvas, cut, frame);
  }
}

/** Take the covered share out of every pixel, colour and alpha alike. */
function cutOut(canvas: Bitmap, coverage: Uint8Array, frame: PixelRect): void {
  const area = intersectRects(frame, canvas.bounds);
  const { words, width } = canvas;
  for (let y = area.y; y < area.y + area.height; y++) {
    let from = (y - frame.y) * frame.width + area.x - frame.x;
    for (let i = y * width + area.x; i < y * width + area.x + area.width; i++, from++) {
      const keep = 255 - coverage[from]!;
      if (keep === 255) continue;
      const pixel = words[i]!;
      let left = 0;
      for (let shift = 0; shift < 32; shift += 8) {
        left |= Math.round((((pixel >>> shift) & 255) * keep) / 255) << shift;
      }
      words[i] = left >>> 0;
    }
  }
}

function differs(a: Bitmap, b: Bitmap, rect: PixelRect): boolean {
  const area = intersectRects(rect, a.bounds);
  for (let y = area.y; y < area.y + area.height; y++) {
    const start = y * a.width + area.x;
    for (let i = start; i < start + area.width; i++) if (a.words[i] !== b.words[i]) return true;
  }
  return false;
}

const overlap = (a: PixelRect, b: PixelRect): boolean => !isEmptyRect(intersectRects(a, b));

/**
 * Text turned into pixels for the length of one edit, so that paint, fills and
 * effects work on what is seen. It keeps what lay underneath, and afterwards the
 * boxes the edit did not touch become editable again.
 *
 * `live` is the canvas being drawn on and `before` the one from before the edit.
 * Both hold the letters while this exists.
 */
export class LiftedText {
  private readonly base: PixelPatch;

  constructor(
    readonly objects: readonly TextObject[],
    private readonly live: Bitmap,
    private readonly before: Bitmap,
    rasterizer: TextRasterizer,
  ) {
    this.base = live.extract(textBounds(objects));
    drawTextObjects(live, objects, rasterizer);
    before.restoreFrom(live, this.base.rect);
  }

  /** The edit came to nothing: take the letters off again. */
  putBack(): void {
    this.live.restorePatch(this.base);
    this.before.restorePatch(this.base);
  }

  /**
   * The edit drew inside `dirty`. Boxes it changed stay pixels, and so do boxes
   * overlapping those, which would otherwise change places with them. Returns the
   * rest, and the area the undo step has to cover.
   */
  settle(dirty: PixelRect): { retained: readonly TextObject[]; dirty: PixelRect } {
    const { live, before } = this;
    const baked = this.objects.filter(
      ({ frame }) => overlap(frame, dirty) && differs(live, before, intersectRects(frame, dirty)),
    );
    let retained = this.objects.filter((object) => !baked.includes(object));
    for (const { frame } of baked) {
      const joined = retained.filter((object) => overlap(object.frame, frame));
      // Appending to the list being walked carries the search along the chain.
      baked.push(...joined);
      retained = retained.filter((object) => !joined.includes(object));
    }
    before.restorePatch(this.base);
    for (const { frame } of retained) live.restoreFrom(before, frame);
    return { retained, dirty: unionRects(dirty, textBounds(baked)) };
  }
}
