import type { Bitmap } from '@app/engine';
import { alphaOf, toImageData } from '@app/engine';
import type { Bytes } from './bytes.ts';

/** GIF has one bit of alpha: half clear and up is fully clear. */
const OPAQUE_FROM = 128;

/**
 * 256 colors at most, one of them clear if the picture needs it. A picture with
 * few enough colors keeps them exactly.
 */
export async function encodeGif(bitmap: Bitmap): Promise<Bytes> {
  const { GIFEncoder, applyPalette, quantize } = await import('./gifenc.js');
  const { width, height } = bitmap;
  const rgba = new Uint8Array(toImageData(bitmap).data.buffer);
  const pixels = new Uint32Array(rgba.buffer);
  const isClear = (pixel: number): boolean => alphaOf(pixel) < OPAQUE_FROM;

  const clear = pixels.some(isClear);
  const room = clear ? 255 : 256;
  const exact = new Map<number, number>();
  let tooMany = false;
  for (const pixel of pixels) {
    if (isClear(pixel)) continue;
    const colour = pixel | 0xff000000;
    if (!exact.has(colour)) {
      if (exact.size === room) {
        tooMany = true;
        break;
      }
      exact.set(colour, exact.size);
    }
  }

  let palette: number[][];
  let index: Uint8Array;
  if (tooMany) {
    // Clear pixels have a color too, usually black, that must not win a place.
    const seen = clear ? pixels.filter((pixel) => !isClear(pixel)) : pixels;
    // Quantizing takes time squared in the number of color bins, so a picture of
    // every color at once is sorted into coarser ones.
    const format = binCount(seen) > 8192 ? 'rgb444' : 'rgb565';
    palette = quantize(new Uint8Array(seen.buffer), room, { format });
    index = applyPalette(rgba, palette, 'rgb565');
  } else {
    palette = [...exact.keys()].map((c) => [c & 255, (c >> 8) & 255, (c >> 16) & 255]);
    index = new Uint8Array(pixels.length);
    for (let i = 0; i < pixels.length; i++) index[i] = exact.get(pixels[i]! | 0xff000000) ?? 0;
  }
  const transparentIndex = palette.length;
  if (clear) {
    palette.push([0, 0, 0]);
    for (let i = 0; i < pixels.length; i++) if (isClear(pixels[i]!)) index[i] = transparentIndex;
  }
  const gif = GIFEncoder({ initialCapacity: 65536 });
  gif.writeFrame(index, width, height, {
    palette,
    transparent: clear,
    transparentIndex,
    repeat: -1,
  });
  gif.finish();
  return gif.bytes();
}

function binCount(pixels: Uint32Array): number {
  const seen = new Uint8Array(65536);
  let count = 0;
  for (const p of pixels) {
    const bin = ((p & 0xf8) << 8) | ((p >> 5) & 0x7e0) | ((p >> 19) & 0x1f);
    count += 1 - seen[bin]!;
    seen[bin] = 1;
  }
  return count;
}
