import { performance } from 'node:perf_hooks';
import {
  Bitmap,
  DEFAULT_TEXT_STYLE,
  STANDARD_PALETTE,
  COLOUR_BLACK,
  COLOUR_WHITE,
} from '@app/engine';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeBmp } from '../src/bmp.ts';
import { checkGifSize, checkHeifSize, checkJpegSize, checkWebpSize } from '../src/dimensions.ts';
import { readDocument, writeDocument } from '../src/document.ts';
import { CodecError } from '../src/errors.ts';
import { decodeFax } from '../src/fax.ts';
import { decodeIco } from '../src/ico.ts';
import { decodeLzw, decodePackBits } from '../src/lzw.ts';
import { writePdf } from '../src/pdf.ts';
import { checkPdfStreams } from '../src/pdfGuard.ts';
import { crc32, decodePng } from '../src/png.ts';
import { AVIF_SAMPLE, HEIC_SAMPLE } from '../src/samples.ts';
import { sniff } from '../src/sniff.ts';
import { decodeTiff } from '../src/tiff.ts';
import * as p from './patterns.ts';

// Damaged files, the same ones every run. Each decoder has to end in a picture or a
// CodecError, soon. Set FUZZ_ROUNDS for a longer hunt.

const ROUNDS = Number(process.env['FUZZ_ROUNDS'] ?? 150);
const SLOWEST_MS = 3000;

/** One to eight changes of the kinds that find bugs: bits, extreme numbers, moved and missing parts. */
function damage(file: Uint8Array, rnd: (limit: number) => number): Uint8Array<ArrayBuffer> {
  let bytes = Uint8Array.from(file);
  for (let n = 1 + rnd(8); n > 0 && bytes.length > 0; n--) {
    // Headers sit at the start, and most of what can go wrong is in them.
    const at = rnd(2) ? rnd(Math.min(bytes.length, 120)) : rnd(bytes.length);
    switch (rnd(6)) {
      case 0:
        bytes[at]! ^= 1 << rnd(8);
        break;
      case 1:
        bytes[at] = rnd(256);
        break;
      case 2:
        bytes.fill([0, 0xff, 0x7f, 0x80][rnd(4)]!, at, at + 1 + rnd(4));
        break;
      case 3:
        bytes = bytes.slice(0, rnd(4) ? at + 1 : bytes.length);
        break;
      case 4:
        bytes.copyWithin(at, rnd(bytes.length), rnd(bytes.length));
        break;
      default:
        bytes = p.joined(bytes.subarray(0, at), bytes.subarray(rnd(bytes.length)));
    }
  }
  return bytes;
}

/** Chunk checksums would stop nearly every damaged PNG at the door. */
function repairPng(bytes: Uint8Array<ArrayBuffer>): Uint8Array {
  const view = new DataView(bytes.buffer);
  for (let at = 8; at + 12 <= bytes.length;) {
    const end = at + 8 + view.getUint32(at);
    if (end + 4 > bytes.length) break;
    view.setUint32(end, crc32([bytes.subarray(at + 4, end)]));
    at = end + 4;
  }
  return bytes;
}

async function hunt(
  seeds: readonly Uint8Array[],
  decode: (bytes: Uint8Array) => unknown,
  rounds = ROUNDS,
): Promise<{ opened: number; refused: number }> {
  let [opened, refused] = [0, 0];
  for (const [which, seed] of seeds.entries()) {
    const rnd = p.random(0xc0dec + which);
    for (let round = 0; round < rounds; round++) {
      // A tenth is noise with nothing of a real file but its first bytes.
      const bytes =
        round % 10 === 9
          ? p.joined(
              seed.subarray(0, 8),
              Array.from({ length: rnd(600) }, () => rnd(256)),
            )
          : damage(seed, rnd);
      const started = performance.now();
      try {
        await decode(bytes);
        opened++;
      } catch (error) {
        if (!(error instanceof CodecError)) {
          throw new Error(`file ${which}, round ${round}: not a CodecError`, { cause: error });
        }
        refused++;
      }
      const took = performance.now() - started;
      if (took > SLOWEST_MS) throw new Error(`file ${which}, round ${round}: ${took} ms`);
    }
  }
  return { opened, refused };
}

const TIMEOUT = 120_000 + ROUNDS * 200;
const files = (...names: string[]) => names.map(p.fixture);

describe('damaged files end in a picture or a CodecError', () => {
  it('PNG', { timeout: TIMEOUT }, async () => {
    const seeds = files(
      'rgb.png',
      'rgba.png',
      'gray16.png',
      'indexed4.png',
      'indexed-clear.png',
      'bilevel.png',
    );
    const result = await hunt(seeds, (bytes) => decodePng(repairPng(Uint8Array.from(bytes))));
    // Both ends are reached, or the damage is too much or too little to test anything.
    expect(result.opened).toBeGreaterThan(0);
    expect(result.refused).toBeGreaterThan(0);
  });

  it('BMP', { timeout: TIMEOUT }, async () => {
    const result = await hunt(files('rgb.bmp', 'indexed.bmp', 'bilevel.bmp'), decodeBmp);
    expect(result.opened).toBeGreaterThan(0);
    expect(result.refused).toBeGreaterThan(0);
  });

  it('ICO', { timeout: TIMEOUT }, async () => {
    const result = await hunt(files('dib.ico', 'png.ico'), decodeIco);
    expect(result.opened).toBeGreaterThan(0);
    expect(result.refused).toBeGreaterThan(0);
  });

  it('TIFF', { timeout: TIMEOUT }, async () => {
    const result = await hunt(
      files(
        'raw.tiff',
        'lzw-predictor.tiff',
        'deflate-alpha.tiff',
        'packbits.tiff',
        'cmyk.tiff',
        'fax-group3.tiff',
        'fax-group4.tiff',
        'fax-rle.tiff',
      ),
      decodeTiff,
    );
    expect(result.opened).toBeGreaterThan(0);
    expect(result.refused).toBeGreaterThan(0);
  });

  it('the unpackers under them', { timeout: TIMEOUT }, async () => {
    await hunt([new Uint8Array(300)], (bytes) => {
      decodeLzw(bytes, new Uint8Array(5000));
      decodePackBits(bytes, new Uint8Array(5000));
      for (const compression of [2, 3, 4] as const)
        for (const twoDimensional of [false, true])
          decodeFax(bytes, 100, 50, { compression, twoDimensional });
    });
  });

  it('JPEG, GIF, WebP, AVIF and HEIC headers', { timeout: TIMEOUT }, async () => {
    await hunt(files('photo.jpg', 'progressive.jpg'), checkJpegSize);
    await hunt(files('two-frames.gif'), checkGifSize);
    await hunt(files('lossy.webp', 'lossless.webp', 'alpha.webp'), checkWebpSize);
    const samples = [AVIF_SAMPLE, HEIC_SAMPLE].map((s) => new Uint8Array(Buffer.from(s, 'base64')));
    await hunt(samples, checkHeifSize);
    await hunt([...files('rgb.png', 'photo.jpg'), ...samples], sniff);
  });

  it('document', { timeout: TIMEOUT }, async () => {
    const file = await writeDocument({
      base: new Bitmap(p.WIDTH, p.HEIGHT),
      rendered: p.indexed,
      foreground: COLOUR_BLACK,
      background: COLOUR_WHITE,
      palette: STANDARD_PALETTE,
      textObjects: [
        {
          id: 'a',
          frame: { x: 1, y: 1, width: 9, height: 9 },
          runs: [{ text: 'x', style: DEFAULT_TEXT_STYLE }],
        },
      ],
    });
    const { opened, refused } = await hunt([file], readDocument, ROUNDS * 3);
    expect(opened).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
  });

  describe('PDF', () => {
    let file: Uint8Array;
    beforeAll(async () => {
      const document = await PDFDocument.create({ updateMetadata: false });
      const font = await document.embedFont(StandardFonts.Helvetica);
      for (let i = 0; i < 3; i++) document.addPage([200, 100]).drawText('Hi', { font, x: 9, y: 9 });
      file = await document.save();
    });
    // pdf-lib tells the console about every repair it makes.
    beforeAll(() => void vi.spyOn(console, 'warn').mockImplementation(() => undefined));
    it('is checked, and written back to, without harm', { timeout: TIMEOUT }, async () => {
      await hunt([file], checkPdfStreams, ROUNDS * 3);
      const source = {
        pageIndex: 1,
        pageCount: 3,
        pageSize: { width: 200, height: 100 },
        renderScale: 1,
      };
      const dot = new Bitmap(4, 4);
      await hunt([file], (data) => writePdf(dot, { ...source, data }), ROUNDS * 3);
    });
  });
});
