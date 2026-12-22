import type { Bitmap } from '@app/engine';
import { fromImageData, toImageData } from '@app/engine';
import { CodecError } from './errors.ts';
import { requireSize, unreadable } from './limits.ts';

// The browser's own codecs, on OffscreenCanvas so that they also work in a worker.

export const hasNativeCodecs = (): boolean =>
  typeof createImageBitmap === 'function' && typeof OffscreenCanvas === 'function';

export function createCanvas(
  width: number,
  height: number,
): { canvas: OffscreenCanvas; context: OffscreenCanvasRenderingContext2D } {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new CodecError('unsupported', 'This browser has no canvas to draw on.');
  return { canvas, context };
}

/** Decode with the browser, converted to sRGB and turned the way the file says. */
export async function decodeNative(blob: Blob): Promise<Bitmap> {
  let image: ImageBitmap;
  try {
    image = await createImageBitmap(blob);
  } catch (error) {
    throw unreadable('The image is damaged, or this browser cannot read it.', error);
  }
  try {
    const { width, height } = image;
    // The header has been checked, but what counts is what came out.
    requireSize(width, height);
    const { context } = createCanvas(width, height);
    context.drawImage(image, 0, 0);
    return fromImageData(context.getImageData(0, 0, width, height));
  } finally {
    image.close();
  }
}

export async function encodeNative(
  bitmap: Bitmap,
  type: 'image/jpeg' | 'image/webp',
  quality: number,
): Promise<Blob> {
  const { canvas, context } = createCanvas(bitmap.width, bitmap.height);
  const { data, width, height } = toImageData(bitmap);
  context.putImageData(new ImageData(data, width, height), 0, 0);
  const blob = await canvas.convertToBlob({ type, quality });
  // Asked for a format it cannot write, a canvas quietly returns PNG.
  if (blob.type !== type) {
    throw new CodecError('encodeFailed', 'This browser cannot write that format. Try PNG.');
  }
  return blob;
}
