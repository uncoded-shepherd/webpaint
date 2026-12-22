import type { Bitmap } from '@app/engine';
import { toImageData } from '@app/engine';
import type { Bytes } from './bytes.ts';
import { CodecError } from './errors.ts';

/**
 * The encoder is 3.5 MB of WebAssembly, so nothing of it loads before the first
 * AVIF export. This is the build without threads: the other one starts workers of
 * its own for a gain that only shows on very large pictures.
 */
export async function encodeAvif(bitmap: Bitmap, quality: number): Promise<Bytes> {
  const [{ default: start }, { defaultOptions }, { default: wasmUrl }] = await Promise.all([
    import('@jsquash/avif/codec/enc/avif_enc.js'),
    import('@jsquash/avif/meta.js'),
    import('@jsquash/avif/codec/enc/avif_enc.wasm?url'),
  ]);
  // A fresh instance each time: WebAssembly memory grows but never shrinks.
  const encoder = await start({ noInitialRun: true, locateFile: () => wasmUrl });
  const { data, width, height } = toImageData(bitmap);
  const encoded = encoder.encode(new Uint8Array(data.buffer), width, height, {
    ...defaultOptions,
    quality: Math.round(quality * 100),
    // Full color resolution. Halving it is made for photos and smears red text.
    subsample: 3,
    speed: width * height > 2_000_000 ? 9 : 7,
  });
  if (!encoded) throw new CodecError('encodeFailed', 'The image could not be written as AVIF.');
  return new Uint8Array(encoded);
}
