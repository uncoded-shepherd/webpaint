import type { Page } from '@playwright/test';
import { Bitmap } from '@app/engine';
import * as p from '../test/patterns.ts';
import { AVIF_SAMPLE, HEIC_SAMPLE } from '../src/samples.ts';
import { sniff } from '../src/sniff.ts';
import type { ExportFormat } from '../src/index.ts';
import { b64, expect, file, seen, test } from './support.ts';

interface Picture {
  width: number;
  height: number;
  data: string;
}
const bitmap = ({ width, height, data }: Picture): Bitmap => {
  const bytes = Uint8Array.from(Buffer.from(data, 'base64'));
  return Bitmap.fromBuffer(width, height, bytes.buffer);
};
const open = async (page: Page, data: string): Promise<Bitmap> =>
  bitmap(
    await page.evaluate(async (data) => {
      const h = window.harness;
      return h.picture(await h.client.decodeImage([new Blob([h.bytes(data)])]));
    }, data),
  );

/** Encode one of our bitmaps in the browser. */
const save = async (page: Page, source: Bitmap, format: ExportFormat): Promise<string> =>
  page.evaluate(
    async ([data, width, height, format]) => {
      const h = window.harness;
      const picture = h.engine.Bitmap.fromBuffer(width, height, h.bytes(data).buffer);
      const matte = h.engine.COLOUR_WHITE;
      const blob = await h.client.encodeImage([picture, format as 'png', { matte }]);
      return h.base64(new Uint8Array(await blob.arrayBuffer()));
    },
    [b64(new Uint8Array(source.words.buffer)), source.width, source.height, format] as const,
  );

/** Mean difference per channel: what "looks the same" means for a lossy format. */
function drift(a: Bitmap, b: Bitmap): number {
  if (a.width !== b.width || a.height !== b.height) return Infinity;
  const [left, right] = [new Uint8Array(a.words.buffer), new Uint8Array(b.words.buffer)];
  return left.reduce((sum, value, i) => sum + Math.abs(value - right[i]!), 0) / left.length;
}

const probe = (page: Page) => page.evaluate(() => window.harness.client.probeCapabilities([]));

test('offers only formats that really encode', async ({ codecs }) => {
  const { encode } = await probe(codecs);
  expect(encode).toEqual(
    expect.arrayContaining(['png', 'jpeg', 'avif', 'gif', 'tiff', 'bmp', 'ico', 'pdf']),
  );
  for (const format of encode.filter((f) => f !== 'pdf')) {
    const bytes = Buffer.from(await save(codecs, p.rgba, format), 'base64');
    expect(sniff(bytes)).toBe(format);
  }
  if (!encode.includes('webp')) {
    const code = await codecs.evaluate(() => {
      const { client, engine, failure } = window.harness;
      const picture = new engine.Bitmap(4, 4);
      return failure(client.encodeImage([picture, 'webp', { matte: engine.COLOUR_WHITE }]));
    });
    expect(code).toBe('encodeFailed');
  }
});

test('opens JPEG, WebP and GIF, the first frame only', async ({ codecs }) => {
  expect(drift(await open(codecs, file('photo.jpg')), p.rgb)).toBeLessThan(6);
  expect(drift(await open(codecs, file('progressive.jpg')), p.rgb)).toBeLessThan(6);
  expect(drift(await open(codecs, file('lossy.webp')), p.rgb)).toBeLessThan(12);
  expect(p.distance(await open(codecs, file('lossless.webp')), p.rgb)).toBe(0);
  expect(p.distance(await open(codecs, file('two-frames.gif')), p.indexed)).toBe(0);
  // Alpha goes through the browser's premultiplied canvas and may round once.
  expect(p.distance(await open(codecs, file('alpha.webp')), p.rgba)).toBeLessThanOrEqual(2);
});

test('turns a photo the way its EXIF says', async ({ codecs }) => {
  const turned = await open(codecs, file('turned.jpg'));
  expect([turned.width, turned.height]).toEqual([p.HEIGHT, p.WIDTH]);
  const upright = p.picture((x, y) => p.colour(y, p.HEIGHT - 1 - x), p.HEIGHT, p.WIDTH);
  expect(drift(turned, upright)).toBeLessThan(6);
});

test('opens our own formats the same as in Node', async ({ codecs }) => {
  for (const name of ['rgb.png', 'rgb.bmp', 'lzw.tiff'])
    expect((await open(codecs, file(name))).equals(p.rgb)).toBe(true);
  expect((await open(codecs, file('rgba.png'))).equals(p.rgba)).toBe(true);
});

test('a PNG that names another color space goes through the browser', async ({
  codecs,
  browserName,
}) => {
  // The same pixels, tagged as linear light: they have to come out brighter.
  const plain = Buffer.from(p.fixture('rgb.png'));
  const { crc32 } = await import('../src/png.ts');
  const chunk = (kind: string, values: number[]) => {
    const out = Buffer.alloc(12 + values.length * 4);
    out.writeUInt32BE(values.length * 4, 0);
    out.write(kind, 4, 'latin1');
    values.forEach((value, i) => out.writeUInt32BE(value, 8 + i * 4));
    out.writeUInt32BE(crc32([out.subarray(4, -4)]), out.length - 4);
    return out;
  };
  const tags = Buffer.concat([
    chunk('gAMA', [100_000]),
    chunk('cHRM', [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000]),
  ]);
  const linear = await open(
    codecs,
    b64(Buffer.concat([plain.subarray(0, 33), tags, plain.subarray(33)])),
  );
  expect([linear.width, linear.height]).toEqual([p.WIDTH, p.HEIGHT]);
  const middle = (b: Bitmap) => b.pixelAt(10, 2)! & 255;
  // Firefox does not convert pictures it decodes for a canvas.
  if (browserName === 'firefox') expect(middle(linear)).toBe(middle(p.rgb));
  else expect(middle(linear)).toBeGreaterThan(middle(p.rgb) + 30);
});

test('AVIF and HEIC open, or say plainly that they cannot', async ({ codecs, browserName }) => {
  const can = await probe(codecs);
  // Every browser of the last years has AVIF.
  expect(can.decodesAvif).toBe(true);
  for (const [sample, works] of [
    [AVIF_SAMPLE, can.decodesAvif],
    [HEIC_SAMPLE, can.decodesHeic],
  ] as const) {
    if (works) {
      const red = await open(codecs, sample);
      expect([red.width, red.height]).toEqual([64, 64]);
      expect(
        drift(
          red,
          p.picture(() => [200, 30, 30], 64, 64),
        ),
      ).toBeLessThan(6);
    } else {
      const message = await codecs.evaluate(async (data) => {
        const h = window.harness;
        return h.client
          .decodeImage([new Blob([h.bytes(data)])])
          .then(String, (e: Error & { code: string }) => `${e.code}: ${e.message}`);
      }, sample);
      expect(message).toContain('unsupported: This browser cannot open this HEIC image');
    }
  }
  test.info().annotations.push({ type: 'heic', description: `${browserName}: ${can.decodesHeic}` });
});

test('what is saved opens again as it was', async ({ codecs }) => {
  const { encode } = await probe(codecs);
  const again = async (source: Bitmap, format: ExportFormat) =>
    open(codecs, await save(codecs, source, format));
  for (const format of ['png', 'tiff'] as const)
    expect((await again(p.rgba, format)).equals(p.rgba)).toBe(true);
  expect((await again(p.rgb, 'bmp')).equals(p.rgb)).toBe(true);
  expect(p.distance(await again(p.indexed, 'gif'), p.indexed)).toBe(0);
  // Noise like this pattern is the worst case for lossy formats.
  expect(drift(await again(p.rgb, 'jpeg'), p.rgb)).toBeLessThan(15);
  expect(drift(await again(p.rgb, 'avif'), p.rgb)).toBeLessThan(15);
  expect(drift(await again(p.rgba, 'avif'), p.rgba)).toBeLessThan(15);
  if (encode.includes('webp')) expect(drift(await again(p.rgba, 'webp'), p.rgba)).toBeLessThan(20);
});

test('formats without alpha are flattened onto the matte, not blackened', async ({ codecs }) => {
  const clear = new Bitmap(16, 16, 0);
  clear.fill({ x: 4, y: 4, width: 8, height: 8 }, 0xff000000);
  for (const format of ['jpeg', 'bmp'] as const) {
    const restored = await open(codecs, await save(codecs, clear, format));
    for (const shift of [0, 8, 16])
      expect((restored.pixelAt(0, 0)! >> shift) & 255).toBeGreaterThan(240);
    expect(restored.pixelAt(8, 8)! & 255).toBeLessThan(16);
  }
  const gif = await open(codecs, await save(codecs, clear, 'gif'));
  expect(gif.pixelAt(0, 0)).toBe(0);
  expect(gif.pixelAt(8, 8)).toBe(0xff000000);
});

test('the AVIF encoder is loaded only by the first AVIF export', async ({ codecs, request }) => {
  const loads = async () =>
    (await seen(request)).filter(({ path }) => path.includes('avif_enc')).length;
  await probe(codecs);
  await save(codecs, p.rgb, 'png');
  await open(codecs, AVIF_SAMPLE);
  expect(await loads()).toBe(0);
  await save(codecs, p.rgb, 'avif');
  expect(await loads()).toBeGreaterThan(0);
});

test('damaged photos end in a picture or a CodecError', async ({ codecs }) => {
  const rnd = p.random(77);
  for (const seed of [
    'photo.jpg',
    'two-frames.gif',
    'lossy.webp',
    'alpha.webp',
    'avif',
    'heic',
    'rgb.png',
  ]) {
    const whole =
      seed === 'avif' || seed === 'heic'
        ? Buffer.from(seed === 'avif' ? AVIF_SAMPLE : HEIC_SAMPLE, 'base64')
        : Buffer.from(p.fixture(seed));
    const files = Array.from({ length: 25 }, (_, i) => {
      const bytes = Buffer.from(whole);
      for (let n = 0; n <= rnd(5); n++) bytes[12 + rnd(bytes.length - 12)] = rnd(256);
      return b64(i % 3 === 0 ? bytes.subarray(0, rnd(bytes.length)) : bytes);
    });
    const results = await codecs.evaluate(async (files) => {
      const h = window.harness;
      const out: string[] = [];
      for (const data of files)
        out.push(await h.failure(h.client.decodeImage([new Blob([h.bytes(data)])])));
      return out;
    }, files);
    expect(
      results.filter((r) => !['no failure', 'unreadable', 'unsupported', 'tooLarge'].includes(r)),
    ).toEqual([]);
  }
});

test('a photo that claims to be huge is refused from its header', async ({ codecs }) => {
  const jpeg = Buffer.from(p.fixture('photo.jpg'));
  jpeg.set([0xff, 0xff, 0xff, 0xff], jpeg.indexOf(Buffer.from([0, p.HEIGHT, 0, p.WIDTH])));
  const code = await codecs.evaluate((data) => {
    const h = window.harness;
    return h.failure(h.client.decodeImage([new Blob([h.bytes(data)])]));
  }, b64(jpeg));
  expect(code).toBe('tooLarge');
});

test('a document travels through the worker and back', async ({ codecs }) => {
  const result = await codecs.evaluate(
    async ([data, width, height]) => {
      const { engine, client, bytes } = window.harness;
      const rendered = engine.Bitmap.fromBuffer(width, height, bytes(data).buffer);
      const base = new engine.Bitmap(width, height);
      const text = {
        id: 'one',
        frame: { x: 1, y: 1, width: 9, height: 9 },
        runs: [{ text: 'Hi 👋', style: engine.DEFAULT_TEXT_STYLE }],
      };
      const { foreground, background } = engine.DEFAULT_COLOURS;
      const palette = engine.STANDARD_PALETTE;
      const contents = { base, rendered, foreground, background, palette, textObjects: [text] };
      const opened = await client.readDocument([await client.writeDocument([contents])]);
      return {
        isBitmap: opened.canvas instanceof engine.Bitmap && opened.canvas.equals(base),
        // Sending a picture copies it: the caller still has its own.
        kept: rendered.words.length === width * height,
        text: engine.textObjectsEqual(opened.textObjects, [text]),
        version: opened.metadata?.formatVersion,
      };
    },
    [b64(new Uint8Array(p.rgb.words.buffer)), p.WIDTH, p.HEIGHT] as const,
  );
  expect(result).toEqual({ isBitmap: true, kept: true, text: true, version: 2 });
});

test('work that hangs is stopped, and the next call runs', async ({ codecs }) => {
  const result = await codecs.evaluate(async (data) => {
    const { bytes, failure, codecs, hangingWorker } = window.harness;
    const png = new Blob([bytes(data)]);
    let started = 0;
    const client = codecs.createCodecClient({
      deadlineMs: 15_000,
      // The first two never answer, then the real one.
      startWorker: () => (++started <= 2 ? hangingWorker() : window.harness.realWorker()),
    });
    const giveUp = new AbortController();
    const first = client
      .decodeImage([png], { signal: giveUp.signal })
      .then(String, (e: Error) => e.name);
    const never = client
      .decodeImage([png], { signal: AbortSignal.abort() })
      .then(String, (e: Error) => e.name);
    const second = failure(client.decodeImage([png]));
    const third = client.decodeImage([png]);
    setTimeout(() => giveUp.abort(), 200);
    const results = [await first, await never, await second, (await third).width];
    client.dispose();
    return { results, started };
  }, file('rgb.png'));
  expect(result).toEqual({
    results: ['AbortError', 'AbortError', 'unreadable', p.WIDTH],
    started: 3,
  });
});

test('a large picture stays exact and does not take forever', async ({ codecs, browserName }) => {
  const took = await codecs.evaluate(async () => {
    const { client, engine } = window.harness;
    const big = new engine.Bitmap(3840, 2160);
    for (let i = 0; i < big.words.length; i++)
      big.words[i] = 0xff000000 | (((i * 2654435761) >>> 12) & 0x3f3f3f);
    const matte = engine.COLOUR_WHITE;
    const times: Record<string, number> = {};
    for (const format of ['png', 'jpeg', 'tiff', 'gif', 'avif'] as const) {
      const start = performance.now();
      const blob = await client.encodeImage([big, format, { matte }]);
      times[format] = Math.round(performance.now() - start);
      if (format === 'png' && !(await client.decodeImage([blob])).equals(big))
        throw new Error('Not the same.');
    }
    return times;
  });
  test
    .info()
    .annotations.push({ type: '4K, ms', description: `${browserName} ${JSON.stringify(took)}` });
});
