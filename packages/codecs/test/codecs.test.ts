import { Bitmap, COLOUR_WHITE, colourFromHex, rgba8 } from '@app/engine';
import { describe, expect, it } from 'vitest';
import { checkGifSize, checkHeifSize, checkJpegSize, checkWebpSize } from '../src/dimensions.ts';
import { flattened } from '../src/flatten.ts';
import { formatFromFilename } from '../src/formats.ts';
import { encodeGif } from '../src/gif.ts';
import type { ExportFormat } from '../src/index.ts';
import { decodeImage, encodeImage } from '../src/index.ts';
import { crc32 } from '../src/png.ts';
import { AVIF_SAMPLE, HEIC_SAMPLE } from '../src/samples.ts';
import { sniff } from '../src/sniff.ts';
import * as p from './patterns.ts';

// The browser's own codecs are tested in e2e; everything here runs in plain Node.

function sampleBitmap(): Bitmap {
  const bitmap = new Bitmap(12, 8);
  bitmap.fill({ x: 1, y: 1, width: 4, height: 3 }, rgba8(220, 40, 40));
  bitmap.fill({ x: 6, y: 3, width: 3, height: 3 }, rgba8(20, 90, 220));
  return bitmap;
}
const options = { matte: COLOUR_WHITE };
const encode = (bitmap: Bitmap, format: Exclude<ExportFormat, 'pdf'>) =>
  encodeImage(bitmap, format, options);
const sampleOf = (base64: string) => new Uint8Array(Buffer.from(base64, 'base64'));

describe('image codec', () => {
  it('PNG is lossless, every pixel survives the round trip', async () => {
    const original = sampleBitmap();
    expect((await decodeImage(await encode(original, 'png'))).equals(original)).toBe(true);
  });

  it('TIFF is lossless', async () => {
    const original = sampleBitmap();
    expect((await decodeImage(await encode(original, 'tiff'))).equals(original)).toBe(true);
  });

  it('row order is preserved, the image is not vertically flipped', async () => {
    const original = new Bitmap(4, 4);
    original.setPixel(0, 0, rgba8(0, 0, 0));
    for (const format of ['png', 'tiff', 'bmp'] as const) {
      const restored = await decodeImage(await encode(original, format));
      expect(restored.pixelAt(0, 0)).toBe(rgba8(0, 0, 0));
      expect(restored.pixelAt(0, 3)).toBe(rgba8(255, 255, 255));
    }
  });

  it('flattening composites transparency onto the matte color', () => {
    const red = colourFromHex('FF0000')!;
    const bitmap = new Bitmap(4, 4, 0);
    bitmap.setPixel(1, 1, rgba8(0, 0, 0));
    for (const matte of [red, { ...red, alpha: 0 }]) {
      const flat = flattened(bitmap, matte);
      expect(flat.pixelAt(0, 0)).toBe(rgba8(255, 0, 0));
      expect(flat.pixelAt(1, 1)).toBe(rgba8(0, 0, 0));
    }
  });

  it('an opaque image is already flat, and comes back unchanged', () => {
    expect(flattened(p.rgb, colourFromHex('FF0000')!)).toBe(p.rgb);
  });

  it('format is inferred from the file extension, case-insensitively', () => {
    expect(formatFromFilename('/a/b.PNG')).toBe('png');
    expect(formatFromFilename('b.jpg')).toBe('jpeg');
    expect(formatFromFilename('b.c.jpeg')).toBe('jpeg');
    expect(formatFromFilename('b.tif')).toBe('tiff');
    expect(formatFromFilename('b.xyz')).toBeNull();
    expect(formatFromFilename('png')).toBeNull();
  });

  it('oversized PNG headers are rejected before decoding, with the size in the message', async () => {
    const file = (await p.bytesOf(await encode(new Bitmap(1, 1), 'png'))).slice();
    const view = new DataView(file.buffer);
    view.setUint32(16, Bitmap.maximumDimension + 1);
    view.setUint32(29, crc32([file.subarray(12, 29)]));
    await expect(decodeImage(new Blob([file]))).rejects.toMatchObject({
      code: 'tooLarge',
      message: expect.stringContaining('20001 x 1') as string,
    });
  });

  it('malformed image data fails closed, with a next step for unknown files', async () => {
    const open = (...bytes: number[]) => decodeImage(new Blob([Uint8Array.from(bytes)]));
    await expect(open(0x89, 0x50, 0x4e, 0x47)).rejects.toMatchObject({ code: 'unreadable' });
    await expect(open(1, 2, 3)).rejects.toMatchObject({
      code: 'unsupported',
      message: expect.stringContaining('Try PNG') as string,
    });
    await expect(open()).rejects.toMatchObject({ code: 'unsupported' });
    await expect(open(0x50, 0x4b, 3, 4)).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('a file over the size limit is not even read', async () => {
    const file = {
      size: 257 * 1024 * 1024,
      arrayBuffer: () => Promise.reject(new Error('It was read.')),
    } as unknown as Blob;
    await expect(decodeImage(file)).rejects.toMatchObject({ code: 'tooLarge' });
  });
});

describe('what a file is', () => {
  it.each([
    ['rgb.png', 'png'],
    ['photo.jpg', 'jpeg'],
    ['two-frames.gif', 'gif'],
    ['lossy.webp', 'webp'],
    ['rgb.bmp', 'bmp'],
    ['raw.tiff', 'tiff'],
    ['png.ico', 'ico'],
  ])('%s', (name, kind) => {
    expect(sniff(p.fixture(name))).toBe(kind);
  });

  it('AVIF, HEIC and PDF', () => {
    expect(sniff(sampleOf(AVIF_SAMPLE))).toBe('avif');
    expect(sniff(sampleOf(HEIC_SAMPLE))).toBe('heic');
    expect(sniff(Buffer.from('junk\n%PDF-1.7'))).toBe('pdf');
    expect(sniff(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
  });
});

describe('sizes read before the browser decodes', () => {
  const cases = [
    ['photo.jpg', checkJpegSize],
    ['progressive.jpg', checkJpegSize],
    ['two-frames.gif', checkGifSize],
    ['lossy.webp', checkWebpSize],
    ['lossless.webp', checkWebpSize],
    ['alpha.webp', checkWebpSize],
  ] as const;
  it.each(cases)('%s passes', async (name, check) => {
    expect(await p.failure(() => check(p.fixture(name)))).toBe('no failure');
  });

  /** The size fields of each file, found by their value and set to something huge. */
  const claim = (bytes: Uint8Array, from: number[], to: number[], last = false) => {
    const file = Buffer.from(bytes);
    const at = last ? file.lastIndexOf(Buffer.from(from)) : file.indexOf(Buffer.from(from));
    expect(at).toBeGreaterThan(0);
    file.set(to, at);
    return new Uint8Array(file);
  };

  it('refuses each when it claims to be huge', async () => {
    const [w, h] = [p.WIDTH, p.HEIGHT];
    const refuse = (check: (bytes: Uint8Array) => void, bytes: Uint8Array) =>
      p.failure(() => check(bytes));
    for (const name of ['photo.jpg', 'progressive.jpg'])
      expect(
        await refuse(checkJpegSize, claim(p.fixture(name), [0, h, 0, w], [0xff, 0xff, 0xff, 0xff])),
      ).toBe('tooLarge');
    const gif = p.fixture('two-frames.gif');
    expect(await refuse(checkGifSize, claim(gif, [w, 0, h, 0], [0xff, 0xff, 0xff, 0xff]))).toBe(
      'tooLarge',
    );
    // The screen is small, the frame on it is not.
    expect(
      await refuse(
        checkGifSize,
        claim(gif, [0x2c, 0, 0, 0, 0, w, 0, h, 0], [0x2c, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff]),
      ),
    ).toBe('tooLarge');
    expect(
      await refuse(
        checkWebpSize,
        claim(p.fixture('lossy.webp'), [w, 0, h, 0], [0xff, 0x3f, 0xff, 0x3f]),
      ),
    ).toBe('tooLarge');
    const lossless = p.fixture('lossless.webp').slice();
    lossless.set([0xff, 0xff, 0xff, 0x0f], 21);
    expect(await refuse(checkWebpSize, lossless)).toBe('tooLarge');
    for (const sample of [AVIF_SAMPLE, HEIC_SAMPLE])
      expect(
        await refuse(
          checkHeifSize,
          claim(sampleOf(sample), [0, 0, 0, 64, 0, 0, 0, 64], [0, 1, 0, 0, 0, 1, 0, 0]),
        ),
      ).toBe('tooLarge');
  });

  it('refuses a HEIF file that states no size', async () => {
    const hidden = claim(sampleOf(AVIF_SAMPLE), [...Buffer.from('ispe')], [...Buffer.from('free')]);
    expect(await p.failure(() => checkHeifSize(hidden))).toBe('unreadable');
  });
});

/** Just enough of a GIF reader to check our own files: one frame, global palette. */
function readGif(bytes: Uint8Array): { palette: number[]; clear: number | null; bytes: number } {
  const colours = 2 << (bytes[10]! & 7);
  const palette = [...bytes.subarray(13, 13 + 3 * colours)];
  const control = Buffer.from(bytes).indexOf(Buffer.from([0x21, 0xf9, 4]));
  return {
    palette,
    clear: bytes[control + 3]! & 1 ? bytes[control + 6]! : null,
    bytes: bytes.length,
  };
}

describe('GIF', () => {
  it('keeps up to 256 colors exactly', async () => {
    const { palette, clear } = readGif(await encodeGif(p.indexed));
    expect(clear).toBeNull();
    for (const entry of p.PALETTE) expect(palette.join().includes(entry.join())).toBe(true);
    const ramp = p.picture((x, y) => [y * 16 + x, 0, 0], 16, 16);
    expect(readGif(await encodeGif(ramp)).palette.filter((_, i) => i % 3 === 0)).toEqual(
      Array.from({ length: 256 }, (_, i) => i),
    );
  });

  it('gives clear pixels a place of their own', async () => {
    const half = p.picture((x) => [9, 9, 9, x < 3 ? 0 : 255], 7, 1);
    expect(readGif(await encodeGif(half)).clear).toBe(1);
  });

  it('writes a picture of every color in a reasonable time', async () => {
    const rnd = p.random(5);
    const noise = p.picture(() => [rnd(256), rnd(256), rnd(256)], 640, 480);
    const { palette } = readGif(await encodeGif(noise));
    expect(palette).toHaveLength(768);
  });
});
