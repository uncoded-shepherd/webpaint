import type { Bitmap } from '@app/engine';
import { NotBuiltError } from '@app/engine';
import type { EncodeOptions, ExportFormat } from './formats.ts';
import { notBuilt } from './notBuilt.ts';

/** What the first bytes say a file is. The name and the MIME type are only hints. */
export type SourceKind =
  'png' | 'jpeg' | 'gif' | 'webp' | 'avif' | 'heic' | 'bmp' | 'tiff' | 'ico' | 'pdf' | 'zip';

export function sniff(_bytes: Uint8Array): SourceKind | null {
  throw new NotBuiltError('sniff');
}

/**
 * Decode any image format to a bitmap, first frame only. The size is read and
 * checked before the pixels are decoded. PDFs and documents have their own openers.
 */
export function decodeImage(_file: Blob): Promise<Bitmap> {
  return notBuilt('decodeImage');
}

/** Encode in any format this browser can write (see `probeCapabilities`). PDF goes through `writePdf`. */
export function encodeImage(
  _bitmap: Bitmap,
  _format: Exclude<ExportFormat, 'pdf'>,
  _options: EncodeOptions,
): Promise<Blob> {
  return notBuilt('encodeImage');
}
