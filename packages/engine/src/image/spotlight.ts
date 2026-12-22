import type { Bitmap } from '../pixels/bitmap.ts';
import type { PixelRect } from '../pixels/geometry.ts';
import { EMPTY_RECT, intersectRects } from '../pixels/geometry.ts';
import { clamp, roundAway } from '../pixels/numbers.ts';

/** Below this a drag is a slip, and lighting a sliver would dim the whole picture. */
const MINIMUM_SIDE = 8;

/** The part of a drag that stays lit, or empty when it is too small to be meant. */
export function spotlightArea(bitmap: Bitmap, rect: PixelRect): PixelRect {
  const lit = intersectRects(rect, bitmap.bounds);
  return lit.width >= MINIMUM_SIDE && lit.height >= MINIMUM_SIDE ? lit : EMPTY_RECT;
}

export interface SpotlightOptions {
  readonly dim?: number;
  readonly radius?: number;
  /** Only dim this part; for a preview that moves, where the rest is dim already. */
  readonly within?: PixelRect;
}

/**
 * Dim everything outside `rect`. It scales the colour and keeps the alpha:
 * laying black over it would fill in whatever is transparent.
 */
export function spotlight(
  bitmap: Bitmap,
  rect: PixelRect,
  { dim = 0.45, radius = 10, within = bitmap.bounds }: SpotlightOptions = {},
): PixelRect {
  const lit = spotlightArea(bitmap, rect);
  if (lit.width === 0) return EMPTY_RECT;
  const region = intersectRects(within, bitmap.bounds);

  const scale = 1 - clamp(dim, 0, 1);
  const scaled = Uint8Array.from({ length: 256 }, (_, value) => roundAway(value * scale));

  // Under half the side, or the corners meet and the middle of each edge goes dark.
  const r = Math.min(Math.max(0, radius), Math.trunc((Math.min(lit.width, lit.height) - 1) / 2));
  const left = lit.x + r;
  const right = lit.x + lit.width - 1 - r;
  const top = lit.y + r;
  const bottom = lit.y + lit.height - 1 - r;

  const { words, width } = bitmap;
  const darken = (from: number, to: number): void => {
    for (let i = from; i < to; i++) {
      const p = words[i]!;
      words[i] =
        ((p & 0xff000000) |
          (scaled[(p >>> 16) & 255]! << 16) |
          (scaled[(p >>> 8) & 255]! << 8) |
          scaled[p & 255]!) >>>
        0;
    }
  };
  for (let y = region.y; y < region.y + region.height; y++) {
    const row = y * width;
    const start = row + region.x;
    const end = start + region.width;
    if (y < lit.y || y >= lit.y + lit.height) {
      darken(start, end);
      continue;
    }
    // How far the round corner reaches in on this row.
    const dy = y < top ? top - y : y > bottom ? y - bottom : 0;
    const reach = Math.floor(Math.sqrt(r * r - dy * dy));
    darken(start, Math.min(end, Math.max(start, row + left - reach)));
    darken(Math.max(start, Math.min(end, row + right + reach + 1)), end);
  }
  return region;
}
