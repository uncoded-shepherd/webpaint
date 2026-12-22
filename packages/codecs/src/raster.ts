import type { Bitmap } from '@app/engine';
import { decodeBmp, encodeBmp } from './bmp.ts';
import { checkGifSize, checkHeifSize, checkJpegSize, checkWebpSize } from './dimensions.ts';
import { CodecError } from './errors.ts';
import { flattened } from './flatten.ts';
import type { EncodeOptions, ExportFormat } from './formats.ts';
import { DEFAULT_QUALITY, FORMAT_INFO } from './formats.ts';
import { decodeIco, encodeIco } from './ico.ts';
import { asCodecError, requireFileSize, unsupported } from './limits.ts';
import { decodeNative, encodeNative, hasNativeCodecs } from './native.ts';
import { openPdf } from './pdf.ts';
import { decodePng, encodePng, readPngHeader } from './png.ts';
import { sniff } from './sniff.ts';
import { decodeTiff, encodeTiff } from './tiff.ts';

const DAMAGED = 'The image is damaged.';

/**
 * Decode any image format to a bitmap, first frame only. The size is read and
 * checked before the pixels are decoded. A PDF gives its first page; use
 * `openPdf` to be able to save it back. Documents have their own opener.
 */
export async function decodeImage(file: Blob): Promise<Bitmap> {
  requireFileSize(file.size);
  try {
    return await decode(file, new Uint8Array(await file.arrayBuffer()));
  } catch (error) {
    throw asCodecError(error, DAMAGED);
  }
}

async function decode(file: Blob, bytes: Uint8Array): Promise<Bitmap> {
  const kind = sniff(bytes);
  const native = (check: (bytes: Uint8Array) => void, type: string): Promise<Bitmap> => {
    check(bytes);
    // Named by what the file is, not by what it was called.
    return decodeNative(file.slice(0, file.size, type));
  };
  switch (kind) {
    case 'png':
      // Another color space, as in a screenshot from a wide-gamut screen, needs
      // the browser's color conversion. Everything else is decoded exactly.
      return readPngHeader(bytes).needsColourConversion && hasNativeCodecs()
        ? native(() => undefined, 'image/png')
        : decodePng(bytes);
    case 'bmp':
      return decodeBmp(bytes);
    case 'ico':
      return decodeIco(bytes);
    case 'tiff':
      return decodeTiff(bytes);
    case 'jpeg':
      return native(checkJpegSize, 'image/jpeg');
    case 'gif':
      return native(checkGifSize, 'image/gif');
    case 'webp':
      return native(checkWebpSize, 'image/webp');
    case 'avif':
      return native(checkHeifSize, 'image/avif').catch(cannotDecode('AVIF'));
    case 'heic':
      return native(checkHeifSize, 'image/heic').catch(cannotDecode('HEIC'));
    case 'pdf':
      return (await openPdf(bytes)).bitmap;
    case 'zip':
      throw unsupported('This is a document or an archive, not an image.');
    case null:
      throw unsupported('This file is not an image that can be opened. Try PNG or JPEG.');
  }
}

/** Not every browser has these two, and "damaged" would send people looking for the wrong fault. */
const cannotDecode =
  (name: string) =>
  (error: unknown): never => {
    if (error instanceof CodecError && error.code !== 'unreadable') throw error;
    if (error instanceof CodecError && error.cause === undefined) throw error;
    throw new CodecError(
      'unsupported',
      `This browser cannot open this ${name} image. Convert it to PNG or JPEG first.`,
      { cause: error },
    );
  };

/** Encode in any format this browser can write (see `probeCapabilities`). PDF goes through `writePdf`. */
export async function encodeImage(
  bitmap: Bitmap,
  format: Exclude<ExportFormat, 'pdf'>,
  options: EncodeOptions,
): Promise<Blob> {
  const { displayName, mimeType: type } = FORMAT_INFO[format];
  const asked = options.quality ?? DEFAULT_QUALITY;
  const quality = Number.isFinite(asked) ? Math.min(1, Math.max(0, asked)) : DEFAULT_QUALITY;
  try {
    switch (format) {
      case 'png':
        return new Blob(await encodePng(bitmap), { type });
      case 'jpeg':
        return await encodeNative(flattened(bitmap, options.matte), 'image/jpeg', quality);
      case 'webp':
        return await encodeNative(bitmap, 'image/webp', quality);
      case 'avif':
        return new Blob([await (await import('./avif.ts')).encodeAvif(bitmap, quality)], { type });
      case 'gif':
        return new Blob([await (await import('./gif.ts')).encodeGif(bitmap)], { type });
      case 'tiff':
        return new Blob([await encodeTiff(bitmap)], { type });
      case 'bmp':
        return new Blob([encodeBmp(bitmap, options.matte)], { type });
      case 'ico':
        return new Blob([await encodeIco(bitmap)], { type });
    }
  } catch (error) {
    if (error instanceof CodecError) throw error;
    throw new CodecError(
      'encodeFailed',
      `The image could not be written as ${displayName}. Try PNG.`,
      { cause: error },
    );
  }
}
