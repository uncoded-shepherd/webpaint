import { notBuilt } from '../notBuilt.ts';
import type { Bitmap } from '../pixels/bitmap.ts';
import type { Rgba8 } from '../pixels/rgba.ts';

export type InkResult =
  | { readonly ok: true; readonly ink: Bitmap }
  /** Nothing dark enough to be ink, or so much of it that this is no signature. */
  | { readonly ok: false; readonly reason: 'noInkFound' | 'notASignature' };

/** Turn a picture of ink on paper into ink on nothing, trimmed to its own bounds. */
export function extractInk(_picture: Bitmap, _colour: Rgba8, _softness?: number): InkResult {
  return notBuilt('extractInk');
}
