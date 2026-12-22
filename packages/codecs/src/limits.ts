import { Bitmap } from '@app/engine';
import { CodecError } from './errors.ts';

/** No file over this is read at all. Twice the largest canvas as raw pixels. */
export const MAXIMUM_FILE_BYTES = 256 * 1024 * 1024;

/** The most one byte of deflate can turn into. */
export const DEFLATE_RATIO = 1032;

/** The canvas limit is the engine's. Called with a header's numbers, before any memory is taken. */
export function requireSize(width: number, height: number): void {
  if (!(width > 0 && height > 0)) throw unreadable('The image has no size.');
  if (!Bitmap.isSizeSupported(width, height)) {
    throw new CodecError(
      'tooLarge',
      `This ${width} x ${height} image is too large to open. The limit is ${Bitmap.maximumDimension} pixels on a side and about 33.5 megapixels.`,
    );
  }
}

export function requireFileSize(bytes: number): void {
  if (bytes > MAXIMUM_FILE_BYTES) {
    throw new CodecError('tooLarge', 'This file is too large to open. The limit is 256 MB.');
  }
}

export const unreadable = (message: string, cause?: unknown): CodecError =>
  new CodecError('unreadable', message, cause === undefined ? undefined : { cause });

export const unsupported = (message: string): CodecError => new CodecError('unsupported', message);

/**
 * Decoders run on bytes a stranger made, so anything they throw means the file is
 * bad. Our own errors pass through with their reason.
 */
export function asCodecError(error: unknown, fallback: string): CodecError {
  return error instanceof CodecError ? error : unreadable(fallback, error);
}
