import type { Page } from '@playwright/test';
import { Bitmap } from '@app/engine';
import {
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRef,
  PDFString,
  StandardFonts,
  degrees,
  rgb,
} from 'pdf-lib';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createDeflate, deflateSync } from 'node:zlib';
import { MAXIMUM_PDF_PAGES } from '../src/pdfGuard.ts';
import { PICTURES, ordinaryPdfs } from '../test/ordinary.ts';
import * as p from '../test/patterns.ts';
import { b64, expect, file, seen, test } from './support.ts';

const name = (text: string) => PDFName.of(text);

/** Letter pages with "Page n" on them, in a font the file does not carry. */
async function sample(pages: number, change?: (document: PDFDocument) => unknown): Promise<string> {
  const document = await PDFDocument.create({ updateMetadata: false });
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) {
    document.addPage([612, 792]).drawText(`Page ${i}`, { x: 72, y: 672, size: 36, font });
  }
  await change?.(document);
  return b64(await document.save({ useObjectStreams: false }));
}

interface Opened {
  readonly bitmap: Bitmap;
  readonly pageIndex: number;
  readonly pageCount: number;
  readonly pageSize: { width: number; height: number };
  readonly renderScale: number;
  readonly missingPictures: number;
}

const open = async (page: Page, data: string, index = 0): Promise<Opened> => {
  const { picture, ...rest } = await page.evaluate(
    async ([data, index]) => {
      const h = window.harness;
      const { bitmap, source, missingPictures } = await h.client.openPdf([h.bytes(data), index]);
      const { pageIndex, pageCount, pageSize, renderScale } = source;
      return {
        picture: h.picture(bitmap),
        pageIndex,
        pageCount,
        pageSize,
        renderScale,
        missingPictures,
      };
    },
    [data, index] as const,
  );
  const bytes = Uint8Array.from(Buffer.from(picture.data, 'base64'));
  return { bitmap: Bitmap.fromBuffer(picture.width, picture.height, bytes.buffer), ...rest };
};
const refusal = (page: Page, data: string) =>
  page.evaluate((data) => {
    const h = window.harness;
    return h.failure(h.client.openPdf([h.bytes(data), 0]));
  }, data);

const words = (page: Page, data: string) =>
  page.evaluate((data) => {
    const h = window.harness;
    return h.client.openPdf([h.bytes(data), 0]).then(
      () => 'opened',
      (error: Error) => error.message,
    );
  }, data);

/** Dark pixels inside an area given as fractions of the picture. */
function ink(b: Bitmap, left = 0, top = 0, right = 1, bottom = 1): number {
  let count = 0;
  for (let y = Math.floor(top * b.height); y < bottom * b.height; y++)
    for (let x = Math.floor(left * b.width); x < right * b.width; x++)
      if ((b.pixelAt(x, y)! & 255) < 96) count++;
  return count;
}
const RED = 0xff0000ff;
const WHITE = 0xffffffff;

test('a page opens at twice its size, as ink on white paper', async ({ codecs }) => {
  const { bitmap, ...source } = await open(codecs, await sample(5));
  expect([bitmap.width, bitmap.height]).toEqual([1224, 1584]);
  expect(source).toEqual({
    pageIndex: 0,
    pageCount: 5,
    pageSize: { width: 612, height: 792 },
    renderScale: 2,
    missingPictures: 0,
  });
  expect(bitmap.pixelAt(0, 0)).toBe(WHITE);
  // "Page 1" stands from 72 points in and 120 down, and nowhere else.
  expect(ink(bitmap, 0.1, 0.1, 0.35, 0.18)).toBeGreaterThan(1500);
  expect(ink(bitmap, 0, 0.2)).toBe(0);
});

test('text in a font the file does not carry is drawn from our own files', async ({
  codecs,
  request,
}) => {
  const page = await PDFDocument.create();
  const fonts = [StandardFonts.Helvetica, StandardFonts.TimesRoman, StandardFonts.Courier];
  const paper = page.addPage([200, 200]);
  for (const [i, font] of fonts.entries())
    paper.drawText('Sample', {
      x: 10,
      y: 150 - i * 60,
      size: 40,
      font: await page.embedFont(font),
    });
  const { bitmap } = await open(codecs, b64(await page.save()));
  for (const row of [0, 1, 2])
    expect(ink(bitmap, 0, row * 0.3, 1, row * 0.3 + 0.3)).toBeGreaterThan(800);
  const fetched = (await seen(request)).filter(({ path }) => /\.(pfb|ttf)$/.test(path));
  expect(fetched.length).toBe(3);
  // The shared fixture checks the rest: every request a GET for a file of the build.
});

test('a character table and a scanner format load from our own files', async ({
  codecs,
  request,
  browserName,
}) => {
  const data = await sample(1, (document) => {
    const { context } = document;
    const cid = context.obj({
      Type: 'Font',
      Subtype: 'CIDFontType0',
      BaseFont: 'Unknown',
      CIDSystemInfo: {
        Registry: PDFString.of('Adobe'),
        Ordering: PDFString.of('Japan1'),
        Supplement: 2,
      },
      FontDescriptor: context.register(
        context.obj({
          Type: 'FontDescriptor',
          FontName: 'Unknown',
          Flags: 4,
          FontBBox: [0, 0, 1000, 1000],
          ItalicAngle: 0,
          Ascent: 800,
          Descent: -200,
          CapHeight: 700,
          StemV: 80,
        }),
      ),
    });
    const font = context.obj({
      Type: 'Font',
      Subtype: 'Type0',
      BaseFont: 'Unknown',
      Encoding: 'EUC-H',
      DescendantFonts: [context.register(cid)],
    });
    const jp2 = context.stream(Buffer.from(file('photo.jp2'), 'base64'), {
      Type: 'XObject',
      Subtype: 'Image',
      Width: p.WIDTH,
      Height: p.HEIGHT,
      Filter: 'JPXDecode',
    });
    const page = document.getPage(0);
    page.node.setFontDictionary(name('Far'), context.register(font));
    page.node.setXObject(name('Scan'), context.register(jp2));
    page.node.addContentStream(
      context.register(
        context.stream('q 200 0 0 200 100 100 cm /Scan Do Q BT /Far 20 Tf 50 400 Td <B4C1> Tj ET'),
      ),
    );
  });
  const { bitmap, missingPictures } = await open(codecs, data);
  const paths = (await seen(request)).map(({ path }) => path).join(' ');
  expect(paths).toMatch(/EUC-H.*\.bcmap/);
  expect(paths).toMatch(/openjpeg.*\.wasm/);
  // The decoder uses the vector instructions of WebAssembly, which the WebKit build
  // for tests lacks. There the page has a hole, and has to say so.
  const vectors = await codecs.evaluate(() =>
    WebAssembly.validate(
      Uint8Array.of(
        0,
        97,
        115,
        109,
        1,
        0,
        0,
        0,
        1,
        5,
        1,
        96,
        0,
        1,
        0x7b,
        3,
        2,
        1,
        0,
        10,
        10,
        1,
        8,
        0,
        65,
        0,
        0xfd,
        15,
        0xfd,
        98,
        11,
      ),
    ),
  );
  if (browserName !== 'webkit') expect(vectors).toBe(true);
  expect(missingPictures).toBe(vectors ? 0 : 1);
  expect(bitmap.pixelAt(400, 1584 - 400) === WHITE).toBe(!vectors);
});

test('a PDF that names other places makes no request', async ({ page, request }) => {
  const away = 'http://127.0.0.1:4184/';
  const data = await sample(1, (document) => {
    const { context, catalog } = document;
    const js = {
      S: 'JavaScript',
      JS: PDFString.of(`fetch("${away}js"); app.launchURL("${away}app")`),
    };
    const url = (path: string) => ({ FS: 'URL', F: PDFString.of(away + path) });
    catalog.set(
      name('OpenAction'),
      context.obj({ ...js, Next: { S: 'URI', URI: PDFString.of(`${away}open`) } }),
    );
    catalog.set(name('AA'), context.obj({ WC: js }));
    catalog.set(name('Names'), context.obj({ JavaScript: { Names: [PDFString.of('a'), js] } }));
    const xfa = context.register(
      context.stream(
        `<template xmlns="http://www.xfa.org/schema/xfa-template/3.0/"><subform><draw><value><image href="${away}xfa"/></value></draw></subform></template>`,
      ),
    );
    catalog.set(name('AcroForm'), context.obj({ Fields: [], XFA: xfa }));
    const first = document.getPage(0);
    first.node.set(name('AA'), context.obj({ O: { S: 'SubmitForm', F: url('submit') } }));
    first.node.set(
      name('Annots'),
      context.obj([
        {
          Type: 'Annot',
          Subtype: 'Link',
          Rect: [0, 0, 612, 792],
          A: { S: 'URI', URI: PDFString.of(`${away}link`) },
        },
        {
          Type: 'Annot',
          Subtype: 'Screen',
          Rect: [0, 0, 612, 792],
          A: { S: 'Launch', F: url('launch') },
        },
      ]),
    );
    // A picture whose bytes are elsewhere, a reference to a page elsewhere, and a
    // font and a character table that carry an address for a name.
    const outside = context.stream('', {
      Type: 'XObject',
      Subtype: 'Image',
      Width: 1,
      Height: 1,
      BitsPerComponent: 8,
      ColorSpace: 'DeviceRGB',
      F: url('image'),
    });
    const form = context.stream('', {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 9, 9],
      Ref: { F: url('ref'), Page: 0 },
    });
    first.node.setXObject(name('Out'), context.register(outside));
    first.node.setXObject(name('Ref'), context.register(form));
    const font = context.obj({
      Type: 'Font',
      Subtype: 'Type0',
      BaseFont: `${away}font`,
      Encoding: `${away}cmap`,
      DescendantFonts: [
        {
          Type: 'Font',
          Subtype: 'CIDFontType2',
          BaseFont: `${away}font`,
          CIDSystemInfo: {
            Registry: PDFString.of(`${away}`),
            Ordering: PDFString.of('registry'),
            Supplement: 0,
          },
          FontDescriptor: {
            Type: 'FontDescriptor',
            FontName: `${away}font`,
            Flags: 4,
            FontFile2: context.register(context.stream('', { F: url('fontfile') })),
          },
        },
      ],
    });
    first.node.setFontDictionary(name('Bad'), context.register(font));
    first.node.addContentStream(
      context.register(context.stream('/Out Do /Ref Do BT /Bad 20 Tf 50 400 Td <0041> Tj ET')),
    );
  });
  // Once under the app's policy, and once without it, where a request would succeed.
  for (const start of ['/', '/open/']) {
    await request.delete('/__requests');
    await page.goto(start);
    await page.waitForFunction(() => document.title === 'Ready');
    const { bitmap } = await open(page, data);
    expect(ink(bitmap)).toBeGreaterThan(1500);
    const written = await page.evaluate(async (data) => {
      const h = window.harness;
      const { bitmap, source } = await h.client.openPdf([h.bytes(data), 0]);
      return h.base64(await h.client.writePdf([bitmap, source]));
    }, data);
    expect(ink((await open(page, written)).bitmap)).toBeGreaterThan(1500);
    const asked = await seen(request);
    expect(asked.length).toBeGreaterThan(3);
    expect(asked.filter((r) => r.server !== 'own' || r.method !== 'GET' || !r.known)).toEqual([]);
  }
  // The witness works: a request to that place is seen when somebody makes one.
  await request.get(`${away}witness`);
  expect((await seen(request)).filter((r) => r.server === 'foreign').map((r) => r.path)).toEqual([
    '/witness',
  ]);
});

test('signing page 2 keeps all five pages, and the page beside it clean', async ({ codecs }) => {
  const signed = await codecs.evaluate(
    async (data) => {
      const h = window.harness;
      const { bitmap, source } = await h.client.openPdf([h.bytes(data), 1]);
      bitmap.fill({ x: 200, y: 1200, width: 400, height: 60 }, h.engine.rgba8(255, 0, 0));
      return h.base64(await h.client.writePdf([bitmap, source]));
    },
    await sample(5),
  );
  const second = await open(codecs, signed, 1);
  expect([second.pageCount, second.pageSize]).toEqual([5, { width: 612, height: 792 }]);
  expect(second.bitmap.pixelAt(400, 1230)).toBe(RED);
  expect(ink(second.bitmap, 0.1, 0.1, 0.35, 0.18)).toBeGreaterThan(1500);
  const third = await open(codecs, signed, 2);
  expect(third.bitmap.pixelAt(400, 1230)).toBe(WHITE);
  expect(ink(third.bitmap, 0.1, 0.1, 0.35, 0.18)).toBeGreaterThan(1500);
});

test('page numbers past the end land on the last page', async ({ codecs }) => {
  expect((await open(codecs, await sample(2), 99)).pageIndex).toBe(1);
  expect((await open(codecs, await sample(2), -4)).pageIndex).toBe(0);
});

test('a turned page opens the way it is read, and is written back that way', async ({ codecs }) => {
  const data = await sample(1, (document) => {
    const page = document.getPage(0);
    // The top left of the sheet, which a quarter turn right moves to the top right.
    page.drawRectangle({ x: 0, y: 742, width: 50, height: 50, color: rgb(1, 0, 0) });
    page.setRotation(degrees(90));
  });
  const first = await open(codecs, data);
  expect([first.bitmap.width, first.bitmap.height]).toEqual([1584, 1224]);
  expect(first.bitmap.pixelAt(1560, 20)).toBe(RED);
  const again = await codecs.evaluate(async (data) => {
    const h = window.harness;
    const { bitmap, source } = await h.client.openPdf([h.bytes(data), 0]);
    return h.base64(await h.client.writePdf([bitmap, source]));
  }, data);
  const second = await open(codecs, again);
  expect(second.pageSize).toEqual({ width: 792, height: 612 });
  expect(second.bitmap.pixelAt(1560, 20)).toBe(RED);
  expect(second.bitmap.pixelAt(20, 20)).toBe(WHITE);
});

test('a wall-sized page opens smaller, and one past every limit is refused', async ({ codecs }) => {
  const paper = async (width: number, height: number) =>
    sample(1, (document) => document.getPage(0).setSize(width, height));
  const wall = await open(codecs, await paper(5000, 4000));
  expect([wall.renderScale, wall.bitmap.width]).toEqual([1, 5000]);
  expect(await refusal(codecs, await paper(14_000_000, 14_000_000))).toBe('tooLarge');
});

test('locked, protected, damaged and empty files say which they are', async ({ codecs }) => {
  expect(await refusal(codecs, file('locked.pdf'))).toBe('locked');
  expect(await refusal(codecs, b64(Buffer.from('%PDF-1.7\nThis is not one.')))).toBe('unreadable');
  expect(await refusal(codecs, b64(Buffer.from('rubbish')))).toBe('unreadable');
  // Protected against changes only, with no password to ask for. It is encrypted all
  // the same, so what it unpacks to cannot be checked before it is read.
  expect(await refusal(codecs, file('protected.pdf'))).toBe('locked');
});

test('ordinary files of every kind still open', async ({ codecs, browserName }) => {
  for (const [kind, data] of Object.entries(await ordinaryPdfs())) {
    const { bitmap, missingPictures } = await open(codecs, b64(data));
    // The heading, near the top of the page.
    expect([kind, ink(bitmap, 0, 0, 1, 0.2) > 0]).toEqual([kind, true]);
    if (!(PICTURES as readonly string[]).includes(kind)) continue;
    // The WebKit build for tests lacks what two of the decoders need. A hole is
    // counted there, as it has to be.
    if (browserName !== 'webkit') expect([kind, missingPictures]).toEqual([kind, 0]);
    if (missingPictures === 0) {
      expect([kind, ink(bitmap, 0.17, 0.34, 0.76, 0.62) > 0]).toEqual([kind, true]);
    }
  }
});

/** See-through layers the size of the page, each drawn inside the one before. */
const layers = (count: number) =>
  sample(1, (document) => {
    const { context } = document;
    const page = document.getPage(0);
    page.setSize(3000, 3000);
    const layer = (inside?: ReturnType<typeof context.register>) =>
      context.register(
        context.stream(`0.5 g 0 0 3000 3000 re f${inside ? ' /In Do' : ''}`, {
          Type: 'XObject',
          Subtype: 'Form',
          BBox: [0, 0, 3000, 3000],
          // A knockout group is always drawn on canvases of its own.
          Group: { S: 'Transparency', I: true, K: true },
          ...(inside && { Resources: { XObject: { In: inside } } }),
        }),
      );
    let inner = layer();
    for (let i = 1; i < count; i++) inner = layer(inner);
    page.node.setXObject(name('Layers'), inner);
    page.node.addContentStream(context.register(context.stream('/Layers Do')));
  });

test('layers inside layers are refused before they take the memory', async ({ codecs }) => {
  // Each level holds a canvas of its own until the ones inside it are done.
  expect(await refusal(codecs, await layers(40))).toBe('tooLarge');
  // A few are ordinary, and the next file opens.
  expect((await open(codecs, await layers(3))).pageCount).toBe(1);
});

/** That many zero bytes, packed, without ever holding them. */
async function packedZeros(bytes: number): Promise<Buffer> {
  const packer = createDeflate();
  const pieces: Buffer[] = [];
  packer.on('data', (piece: Buffer) => pieces.push(piece));
  const block = Buffer.alloc(16 * 1024 * 1024);
  for (let left = bytes; left > 0; left -= block.length) {
    if (!packer.write(block.subarray(0, Math.min(left, block.length)))) await once(packer, 'drain');
  }
  packer.end();
  await once(packer, 'end');
  return Buffer.concat(pieces);
}

/** Pictures written into the drawing commands, each packed once more inside the page's own packing. */
const inlinePictures = async (count: number, size: string, bytes: number) => {
  const one = Buffer.concat([
    Buffer.from(`q 90 0 0 90 72 72 cm BI ${size} /F /Fl ID `),
    await packedZeros(bytes),
    Buffer.from('\nEI Q\n'),
  ]);
  const data = await sample(1, (document) => {
    const { context } = document;
    const content = context.flateStream(Buffer.concat(Array.from({ length: count }, () => one)));
    document.getPage(0).node.addContentStream(context.register(content));
  });
  // A few kilobytes, whatever it unpacks to.
  expect(Buffer.from(data, 'base64').length).toBeLessThan(40_000);
  return data;
};

test('pictures packed inside the drawing commands are counted as they unpack', async ({
  codecs,
}) => {
  // A small picture with 6 GB of data behind it. pdf.js unpacks to the end of it.
  const long = await inlinePictures(1, '/W 200 /H 200 /BPC 8 /CS /G', 6_000_000_000);
  expect(await refusal(codecs, long)).toBe('tooLarge');
  expect((await open(codecs, await sample(1))).pageCount).toBe(1);
  // And 6 GB as 48 pictures that each are what they say.
  const many = await inlinePictures(48, '/W 4000 /H 4000 /BPC 16 /CS /CMYK', 4000 * 4000 * 8);
  expect(await refusal(codecs, many)).toBe('tooLarge');
  // An honest one opens, and is on the page.
  const honest = await inlinePictures(2, '/W 600 /H 600 /BPC 8 /CS /G', 600 * 600);
  const { bitmap, missingPictures } = await open(codecs, honest);
  expect(missingPictures).toBe(0);
  expect(ink(bitmap, 0.15, 0.8, 0.25, 0.9)).toBeGreaterThan(1000);
});

test('a table sized by its own numbers is refused, not filled', async ({ codecs }) => {
  // A blend whose colors come from a table of 900 million rows that are not there.
  const data = await sample(1, (document) => {
    const { context } = document;
    const table = context.stream(new Uint8Array(64), {
      FunctionType: 0,
      Domain: [0, 1],
      Range: [0, 1, 0, 1, 0, 1],
      Size: [900_000_000],
      BitsPerSample: 8,
    });
    const blend = context.obj({
      ShadingType: 2,
      ColorSpace: 'DeviceRGB',
      Coords: [0, 0, 612, 0],
      Function: context.register(table),
    });
    const page = document.getPage(0);
    page.node.Resources()!.set(name('Shading'), context.obj({ Blend: blend }));
    page.node.addContentStream(context.register(context.stream('/Blend sh')));
  });
  const start = Date.now();
  expect(await refusal(codecs, data)).toBe('tooLarge');
  expect(Date.now() - start).toBeLessThan(15_000);
  expect((await open(codecs, await sample(1))).pageCount).toBe(1);
});

/** A page of photos, each one different, as large as a phone's: 36 MB unpacked. */
const photos = (count: number, [width, height] = [4032, 3024]) =>
  sample(1, (document) => {
    const { context } = document;
    const page = document.getPage(0);
    // Black, so that the count below sees nothing but the photos.
    for (let k = 0; k < count; k++) {
      const pixels = Buffer.alloc(width * height * 3, 40 + k);
      const photo = context.flateStream(pixels, {
        Type: 'XObject',
        Subtype: 'Image',
        Width: width,
        Height: height,
        ColorSpace: 'DeviceRGB',
        BitsPerComponent: 8,
      });
      page.node.setXObject(name(`P${k}`), context.register(photo));
      const [x, y] = [36 + (k % 6) * 90, 36 + Math.floor(k / 6) * 70];
      page.node.addContentStream(
        context.register(context.stream(`q 80 0 0 60 ${x} ${y} cm /P${k} Do Q`)),
      );
    }
  });

/** Photos of 3 megapixels: 32 of them are more than a page may hold. */
const TOO_MANY: [number, number] = [2016, 1512];

test('a page of six large photos opens, and one with too many says so', async ({ codecs }) => {
  const { bitmap, missingPictures } = await open(codecs, await photos(6));
  expect(missingPictures).toBe(0);
  expect(ink(bitmap, 0.05, 0.78, 0.95, 0.96)).toBeGreaterThan(110_000);
  // Photos larger than the page shows are read smaller, so these are of 3 megapixels.
  expect(await refusal(codecs, await photos(32, TOO_MANY))).toBe('tooLarge');
  expect((await open(codecs, await sample(1))).pageCount).toBe(1);
});

/** A page with one gray picture of 8000 pixels by so many. */
const largePicture = (height: number) =>
  sample(1, (document) => {
    const { context } = document;
    const picture = context.flateStream(Buffer.alloc(8000 * height, 99), {
      Type: 'XObject',
      Subtype: 'Image',
      Width: 8000,
      Height: height,
      BitsPerComponent: 8,
      ColorSpace: 'DeviceGray',
    });
    const { node } = document.getPage(0);
    node.setXObject(name('Large'), context.register(picture));
    node.addContentStream(context.register(context.stream('q 400 0 0 400 50 50 cm /Large Do Q')));
  });

/** A page out of a scanner, black and white or gray, at 600 dots an inch. */
const scan = ([width, height]: readonly [number, number], bits: 1 | 8) =>
  sample(1, (document) => {
    const { context } = document;
    const row = Buffer.alloc(Math.ceil((width * bits) / 8), 0x5a);
    const picture = context.flateStream(Buffer.concat(Array.from({ length: height }, () => row)), {
      Type: 'XObject',
      Subtype: 'Image',
      Width: width,
      Height: height,
      BitsPerComponent: bits,
      ColorSpace: 'DeviceGray',
    });
    const { node } = document.getPage(0);
    node.setXObject(name('Scan'), context.register(picture));
    node.addContentStream(context.register(context.stream('q 612 0 0 792 0 0 cm /Scan Do Q')));
  });

/** Rows stored as differences to the row above, as PNG does and most programs that write PDFs. */
const byRows = (width: number, height: number, shade: number) => {
  const row = Buffer.alloc(1 + width * 3);
  row[0] = 2;
  const first = Buffer.alloc(row.length, shade);
  first[0] = 2;
  return {
    data: Buffer.concat([first, ...Array.from({ length: height - 1 }, () => row)]),
    dictionary: {
      Type: 'XObject',
      Subtype: 'Image',
      Width: width,
      Height: height,
      BitsPerComponent: 8,
      ColorSpace: 'DeviceRGB',
      DecodeParms: { Predictor: 15, Colors: 3, BitsPerComponent: 8, Columns: width },
    },
  };
};

test('pictures packed the way PNG does it open in every browser', async ({ codecs }) => {
  test.slow();
  const pages = {
    'a color scan at 600 dots an inch': [1, 5100, 6600],
    'the same in strips': [20, 5100, 330],
    'six photos': [6, 4032, 3024],
    'many smaller ones': [24, 2016, 1512],
  } as const;
  for (const [what, [count, width, height]] of Object.entries(pages)) {
    const data = await sample(1, (document) => {
      const { context } = document;
      const { node } = document.getPage(0);
      for (let k = 0; k < count; k++) {
        const { data, dictionary } = byRows(width, height, 60 + k);
        node.setXObject(name(`P${k}`), context.register(context.flateStream(data, dictionary)));
        const [x, y] = [36 + (k % 6) * 90, 36 + Math.floor(k / 6) * 70];
        const draw = `q 80 0 0 60 ${x} ${y} cm /P${k} Do Q`;
        node.addContentStream(context.register(context.stream(draw)));
      }
    });
    const { bitmap, missingPictures } = await open(codecs, data);
    expect(missingPictures, what).toBe(0);
    // In the middle of the first one, at two pixels a point.
    expect(bitmap.pixelAt(152, 1452), what).toBe(0xff3c3c3c);
  }
});

test('two very large pictures packed the way PNG does it open, one read after the other', async ({
  codecs,
}) => {
  test.slow();
  // As a program packs them that packs fast: many small changes, so the packed parts are long.
  const data = await sample(1, (document) => {
    const { context } = document;
    const { node } = document.getPage(0);
    for (let k = 0; k < 2; k++) {
      const [width, height] = [5100, 6600];
      const row = 1 + width * 3;
      const rows = Buffer.alloc(row * height, 60 + k);
      for (let i = 0; i < rows.length; i += 97) rows[i] = (i * 31 + k) & 255;
      for (let y = 0; y < height; y++) rows[y * row] = 2;
      const { dictionary } = byRows(width, height, 0);
      const packed = context.stream(deflateSync(rows, { level: 1 }), {
        ...dictionary,
        Filter: 'FlateDecode',
      });
      node.setXObject(name(`P${k}`), context.register(packed));
      const draw = `q 80 0 0 60 ${36 + k * 90} 36 cm /P${k} Do Q`;
      node.addContentStream(context.register(context.stream(draw)));
    }
  });
  const { missingPictures } = await open(codecs, data);
  expect(missingPictures).toBe(0);
});

test('four very large pictures are read at the size they are drawn at', async ({ codecs }) => {
  test.slow();
  // At full size each would be 144 MB, and the four 576 MB, more than a page may hold.
  const [width, height] = [6000, 8000];
  const packed = deflateSync(byRows(width, height, 90).data, { level: 1 });
  const data = await sample(1, (document) => {
    const { context } = document;
    const { node } = document.getPage(0);
    const { dictionary } = byRows(width, height, 0);
    for (let k = 0; k < 4; k++) {
      const stream = context.stream(packed, { ...dictionary, Filter: 'FlateDecode' });
      node.setXObject(name(`P${k}`), context.register(stream));
      const draw = `q 260 0 0 330 ${36 + (k % 2) * 280} ${36 + (k >> 1) * 360} cm /P${k} Do Q`;
      node.addContentStream(context.register(context.stream(draw)));
    }
  });
  const { bitmap, missingPictures } = await open(codecs, data);
  expect(missingPictures).toBe(0);
  for (const [x, y] of [
    [300, 1200],
    [860, 1200],
    [300, 400],
    [860, 400],
  ] as const) {
    // Every row is the one above it: one that is lost shows here.
    expect(bitmap.pixelAt(x, y), `${x}, ${y}`).toBe(0xff5a5a5a);
  }
});

test('three scans of 600 dots an inch packed as JPEG open on one page', async ({ codecs }) => {
  test.slow();
  // Just under the size pdf.js makes smaller by itself: at full size the three are 400 MB.
  const jpeg = await codecs.evaluate(async () => {
    const canvas = new OffscreenCanvas(5000, 6600);
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#f4efe4';
    context.fillRect(0, 0, 5000, 6600);
    context.fillStyle = '#26221d';
    for (let y = 400; y < 6200; y += 60) context.fillRect(400, y, 4200, 24);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  const data = await sample(1, async (document) => {
    const { node } = document.getPage(0);
    const { context } = document;
    for (let k = 0; k < 3; k++) {
      // Each of its own: one picture used three times is read once.
      const picture = await document.embedJpg(Uint8Array.from(jpeg));
      node.setXObject(name(`J${k}`), picture.ref);
      const draw = `q 180 0 0 240 ${36 + k * 190} 36 cm /J${k} Do Q`;
      node.addContentStream(context.register(context.stream(draw)));
    }
  });
  const { bitmap, missingPictures } = await open(codecs, data);
  expect(missingPictures).toBe(0);
  expect(bitmap.pixelAt(180, 1300)).not.toBe(WHITE);
});

test('a page scanned at 600 dots an inch opens', async ({ codecs }) => {
  test.slow();
  const sizes = { letter: [5100, 6600], a4: [4960, 7016], legal: [5100, 8400] } as const;
  for (const [paper, size] of Object.entries(sizes)) {
    for (const bits of [1, 8] as const) {
      const { bitmap, missingPictures } = await open(codecs, await scan(size, bits));
      expect(missingPictures, `${paper}, ${bits}`).toBe(0);
      expect(bitmap.pixelAt(600, 800), `${paper}, ${bits}`).not.toBe(WHITE);
    }
  }
});

test('a picture past the limit is refused with a reason, and never just left out', async ({
  codecs,
}) => {
  test.slow();
  const { bitmap, missingPictures } = await open(codecs, await largePicture(8000));
  expect(missingPictures).toBe(0);
  expect(bitmap.pixelAt(400, 1200)).not.toBe(WHITE);
  expect(await words(codecs, await largePicture(9000))).toBe(
    'This PDF page needs too much memory to open. Save it with smaller pictures, then open that.',
  );
  expect((await open(codecs, await sample(1))).pageCount).toBe(1);
});

test('Safari takes more memory for the same page, so it is refused earlier there', async ({
  codecs,
  browserName,
}) => {
  test.slow();
  // A picture for a printer: four inks of 16 bits. pdf.js holds it three times over.
  const data = await sample(1, (document) => {
    const { context } = document;
    const picture = context.flateStream(Buffer.alloc(4000 * 6000 * 8, 99), {
      Type: 'XObject',
      Subtype: 'Image',
      Width: 4000,
      Height: 6000,
      BitsPerComponent: 16,
      ColorSpace: 'DeviceCMYK',
    });
    const { node } = document.getPage(0);
    node.setXObject(name('Large'), context.register(picture));
    node.addContentStream(context.register(context.stream('q 400 0 0 400 50 50 cm /Large Do Q')));
  });
  if (browserName === 'webkit') expect(await refusal(codecs, data)).toBe('tooLarge');
  else expect((await open(codecs, data)).missingPictures).toBe(0);
});

/** Page 1 with a letter in each of these fonts. */
const withFonts = (make: (context: PDFDocument['context']) => PDFRef[]) =>
  sample(1, (document) => {
    const { context } = document;
    const page = document.getPage(0);
    const fonts = make(context);
    fonts.forEach((font, i) => page.node.setFontDictionary(name(`Own${i}`), font));
    const words = fonts.map((_, i) => `/Own${i} 12 Tf <0001> Tj`).join(' ');
    page.node.addContentStream(context.register(context.stream(`BT ${words} ET`)));
  });

const wideFont = (
  context: PDFDocument['context'],
  { font = {}, glyphs = {} }: { font?: Record<string, PDFRef>; glyphs?: Record<string, number[]> },
) =>
  context.register(
    context.obj({
      Type: 'Font',
      Subtype: 'Type0',
      BaseFont: 'X',
      Encoding: 'Identity-H',
      ...font,
      DescendantFonts: [
        {
          Type: 'Font',
          Subtype: 'CIDFontType2',
          BaseFont: 'X',
          ...glyphs,
          CIDSystemInfo: {
            Registry: PDFString.of('Adobe'),
            Ordering: PDFString.of('Identity'),
            Supplement: 0,
          },
          FontDescriptor: { Type: 'FontDescriptor', FontName: 'X', Flags: 4 },
        },
      ],
    }),
  );

const characterMap = (context: PDFDocument['context'], body: string) =>
  context.register(
    context.flateStream(
      `/CMapName /x def\nbegincmap\n1 begincodespacerange\n<00000000> <ffffffff>\nendcodespacerange\n${body}\nendcmap\n`,
      { Type: 'CMap', CMapName: 'x' },
    ),
  );

/** `start`, then the same few bytes over and over, then `end`, as the drawing commands. */
const longContent = (start: string, bytes: number, again: string, end: string, font?: object) =>
  sample(1, (document) => {
    const { context } = document;
    const content = [Buffer.from(start), Buffer.alloc(bytes, again), Buffer.from(end)];
    const { node } = document.getPage(0);
    if (font) node.setFontDictionary(name('Own'), context.register(context.obj({ ...font })));
    node.addContentStream(context.register(context.flateStream(Buffer.concat(content))));
  });

/** A font whose own table gives the same 65,535 characters 8,000 times. */
const crowdedFont = () => {
  const font = readFileSync(new URL('../fonts/LiberationSans-Regular.ttf', import.meta.url));
  const numbers = (...values: number[]) => {
    const bytes = Buffer.alloc(values.length * 2);
    values.forEach((value, i) => bytes.writeUInt16BE(value, i * 2));
    return bytes;
  };
  const parts = 8000;
  const all = (value: number) => numbers(...Array<number>(parts).fill(value));
  const table = Buffer.concat([
    numbers(0, 1, 3, 1, 0, 12),
    numbers(4, 16 + parts * 8, 0, parts * 2, 0, 0, 0),
    ...[all(0xfffe), numbers(0), all(0), all(1), all(0)],
  ]);
  for (let at = 12; at < 12 + font.readUInt16BE(4) * 16; at += 16) {
    if (font.toString('latin1', at, at + 4) !== 'cmap') continue;
    font.writeUInt32BE(font.length, at + 8);
    font.writeUInt32BE(table.length, at + 12);
  }
  return Buffer.concat([font, table]);
};

const LETTERS = { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' } as const;
/** One long text in a font of ours. `mode` 7 keeps the outlines as a clip. */
const longText = (letters: number, mode: number) =>
  longContent(`BT ${mode} Tr /Own 9 Tf 50 50 Td (`, letters, '&', ') Tj ET 0 0 9 9 re f', LETTERS);

/** One annotation, named again and again. */
const annotations = (count: number, change = {}) =>
  sample(1, (document) => {
    const { context } = document;
    const square = { Type: 'Annot', Subtype: 'Square', Rect: [0, 0, 9, 9], C: [1, 0, 0], F: 4 };
    const one = context.register(context.obj({ ...square, ...change }));
    const list = context.obj(Array<PDFRef>(count).fill(one));
    document.getPage(0).node.set(name('Annots'), context.register(list));
  });

// Each of these grows something in pdf.js one entry at a time, until the tab is gone.
const GROWING: Readonly<Record<string, () => Promise<string>>> = {
  'character codes in Maps': () =>
    withFonts((context) =>
      Array.from({ length: 12 }, () =>
        wideFont(context, {
          font: {
            Encoding: characterMap(
              context,
              '1 begincidrange\n<00010000> <00ffff00> 0\nendcidrange',
            ),
          },
        }),
      ),
    ),
  'a long text for each of many characters': () =>
    withFonts((context) => [
      wideFont(context, {
        font: {
          ToUnicode: characterMap(
            context,
            `1 beginbfrange\n<00010000> <00ffff00> <${'0041'.repeat(500_000)}>\nendbfrange`,
          ),
        },
      }),
    ]),
  'widths for characters that are not there': () =>
    withFonts((context) => [wideFont(context, { glyphs: { W: [0, 400_000_000, 500] } })]),
  'the same characters again and again in a font': () =>
    withFonts((context) => [
      context.register(
        context.obj({
          Type: 'Font',
          Subtype: 'TrueType',
          BaseFont: 'X',
          FirstChar: 0,
          LastChar: 1,
          Widths: [500, 500],
          FontDescriptor: {
            Type: 'FontDescriptor',
            FontName: 'X',
            Flags: 32,
            FontFile2: context.register(context.flateStream(crowdedFont())),
          },
        }),
      ),
    ]),
  'a list without end': () => longContent('BT [', 240_000_000, '(ab)', '] TJ ET'),
  'a text without end': () => longContent('BT (', 200_000_000, 'A', ') Tj ET'),
  'dictionaries without end': () => longContent('[', 200_000_000, '<<>>', '] 0 d'),
  // The one file here that grows Maps and no list.
  'one dictionary with millions of keys': () => {
    const keys = Buffer.alloc(5_000_000 * 9);
    for (let i = 0; i < keys.length / 9; i++) {
      keys.write(`/${(i + 36 ** 5).toString(36)} 0`, i * 9, 'latin1');
    }
    return sample(1, (document) => {
      const { context } = document;
      const content = Buffer.concat([Buffer.from('/X <<'), keys, Buffer.from('>> DP')]);
      document.getPage(0).node.addContentStream(context.register(context.flateStream(content)));
    });
  },
  'a table of objects that are not there': async () => {
    const table = deflateSync(Buffer.alloc(200_000_000));
    const start = '%PDF-1.5\n';
    return b64(
      Buffer.concat([
        Buffer.from(
          `${start}1 0 obj\n<</Type/XRef/W[0 1 0]/Size 200000000/Root 2 0 R/Filter/FlateDecode/Length ${table.length}>>\nstream\n`,
        ),
        table,
        Buffer.from(`\nendstream\nendobj\nstartxref\n${start.length}\n%%EOF\n`),
      ]),
    );
  },
  // The rest name one small thing millions of times, and pdf.js makes it anew each time.
  'one annotation, three million times': () => annotations(3_000_000),
  'one layer, two million times': () =>
    sample(1, ({ context, catalog }) => {
      const { objectNumber } = context.register(context.obj({ Type: 'OCG', Name: name('a') }));
      const named = Array.from({ length: 2_000_000 }, (_, i) => PDFRef.of(objectNumber, i));
      const layers = context.obj({ OCGs: named, D: { ON: [] } });
      catalog.set(name('OCProperties'), context.register(layers));
    }),
  // With so much data the picture is not looked up by its own text first.
  'one filter, two million times': () =>
    longContent('BI /W 1/H 1/F[', 10_000_000, '/A85 ', `] ID ${' '.repeat(1000)}~> EI`),
  'three million letters kept as a clip': () => longText(3_000_000, 7),
  'a description with a name without end': () =>
    sample(1, ({ context, catalog }) => {
      const words = Buffer.concat([Buffer.from('<a '), Buffer.alloc(200_000_000, 'b')]);
      const description = context.flateStream(words, { Type: 'Metadata', Subtype: 'XML' });
      catalog.set(name('Metadata'), context.register(description));
    }),
};

for (const [what, make] of Object.entries(GROWING)) {
  test(`refused before it takes the memory: ${what}`, async ({ codecs }) => {
    test.slow();
    expect(await refusal(codecs, await make())).toBe('tooLarge');
    // And the next file opens, in the same tab.
    expect((await open(codecs, await sample(1))).pageCount).toBe(1);
  });
}

test('many letters and annotations that a page may well have open', async ({ codecs }) => {
  test.slow();
  // A page of small print has 10,000 letters.
  for (const make of [longText(400_000, 0), longText(40_000, 7), annotations(5000)]) {
    expect((await open(codecs, await make)).pageCount).toBe(1);
  }
});

// Few steps, and each of them slow: a page-sized fill to see through, and long dashed lines.
const SLOW = {
  fills: ['/A gs ', '0 0 2896 2896 re f '],
  dashes: ['0.01 w [0.02 0.02] 0 d ', '0 0 m 2896 2896 l 0 2896 l 2896 0 l S '],
} as const;
for (const [what, [start, again]] of Object.entries(SLOW)) {
  test(`a page that draws too slowly ends after 30 seconds: ${what}`, async ({ codecs }) => {
    test.slow();
    const data = await sample(1, (document) => {
      const { context } = document;
      const page = document.getPage(0);
      page.setSize(2896, 2896);
      page.node.Resources()!.set(name('ExtGState'), context.obj({ A: { ca: 0.5 } }));
      const content = start + again.repeat(900_000);
      page.node.addContentStream(context.register(context.flateStream(content)));
    });
    const before = Date.now();
    expect(await words(codecs, data)).toBe('This PDF page takes too long to draw.');
    // Chromium puts lines off until it has many of them, and is ended from outside.
    expect(Date.now() - before).toBeLessThan(50_000);
    expect((await open(codecs, await sample(1))).pageCount).toBe(1);
  });
}

/** The triangles of a mesh, as corners at any of 65,536 places across a letter page. */
const meshOf = (context: PDFDocument['context'], corners: readonly (readonly number[])[]) =>
  context.register(
    context.flateStream(
      Buffer.concat(
        corners.map(([x, y], i) => {
          const corner = Buffer.from([0, 0, 0, 0, 0, i & 255, 99, 200]);
          corner.writeUInt16BE(x!, 1);
          corner.writeUInt16BE(y!, 3);
          return corner;
        }),
      ),
      {
        ShadingType: 4,
        ColorSpace: 'DeviceRGB',
        BitsPerCoordinate: 16,
        BitsPerComponent: 8,
        BitsPerFlag: 8,
        Decode: [0, 612, 0, 792, 0, 1, 0, 1, 0, 1],
      },
    ),
  );
const pageMesh = (count: number) =>
  Array.from({ length: count }, (_, i) => [
    [0, 0],
    [65535, i % 7],
    [i % 5, 65535],
  ]).flat();
const withMesh = (content: string, corners: readonly (readonly number[])[]) =>
  sample(1, (document) => {
    const { context } = document;
    const mesh = meshOf(context, corners);
    const resources = document.getPage(0).node.Resources()!;
    resources.set(name('Shading'), context.obj({ S: mesh }));
    resources.set(name('Pattern'), context.obj({ P: { PatternType: 2, Shading: mesh } }));
    document.getPage(0).node.addContentStream(context.register(context.flateStream(content)));
  });
/** One outline of lines from top to bottom, across the whole page. */
const zigzag = (lines: number): string =>
  Array.from({ length: lines }, (_, i) => `${(i * 7919) % 612} ${i % 2 ? 0 : 792} l`).join('\n');

/** Short lines on top of each other. */
const pile = (count: number) =>
  Array.from(
    { length: count },
    (_, i) => `${300 + ((i * 79) % 200) / 100} ${390 + ((i * 131) % 200) / 100} l`,
  ).join('\n');

// Nothing can stop a step that has begun, and ending the worker in the middle of one can
// take the whole tab along in Safari. So each of these is refused before it is drawn.
const LONG_STEPS: Readonly<Record<string, () => Promise<string>>> = {
  'a mesh of 20,000 triangles as large as the page': () => withMesh('/S sh', pageMesh(20_000)),
  'the same mesh as the color of an area': () =>
    withMesh('/Pattern cs /P scn 0 0 612 792 re f', pageMesh(20_000)),
  'an area with 40,000 crossing sides': () => withMesh(`0 0 m ${zigzag(40_000)} f*`, []),
  'the same as a clip': () => withMesh(`0 0 m ${zigzag(40_000)} W* n 0 0 612 792 re f`, []),
  'a wide line of 300,000 corners': () => withMesh(`9 w 0 0 m ${zigzag(300_000)} S`, []),
  'a line as wide as the page, of 300,000 tiny pieces': () =>
    withMesh(`600 w 1 j 300 390 m ${pile(300_000)} S`, []),
  'the same with sharp corners': () => withMesh(`600 w 0 j 300 390 m ${pile(300_000)} S`, []),
  'the same in fewer pieces, and not as wide': () =>
    withMesh(`8 w 300 390 m ${pile(50_000)} S`, []),
  'an area of 300,000 tiny pieces in one place': () => withMesh(`300 390 m ${pile(300_000)} f`, []),
  'dashes as wide as the page': () => withMesh('600 w [0.03] 0 d 0 390 m 612 390 l S', []),
  'one line in 90 million dashes': () =>
    withMesh(`0.01 w [0.02 0.02] 0 d 0 0 m ${zigzag(5000)} S`, []),
  'a curve in short dashes': () =>
    withMesh(
      `2 w [0.01] 0 d 0 0 m ${'0 300 300 -300 612 792 c 600 0 9 700 0 0 c '.repeat(50)} S`,
      [],
    ),
};
for (const [what, make] of Object.entries(LONG_STEPS)) {
  test(`refused before it is drawn: ${what}`, async ({ codecs }) => {
    const data = await make();
    const start = Date.now();
    expect(await words(codecs, data)).toBe(
      'This PDF page has too many parts to open. Save it as a picture, then open that.',
    );
    expect(Date.now() - start).toBeLessThan(5000);
    expect((await open(codecs, await sample(1))).pageCount).toBe(1);
  });
}

test('a colored surface, a plan and a map open, and are on the page', async ({ codecs }) => {
  // 20,000 small triangles, as a plotting program writes them.
  const surface = Array.from({ length: 10_000 }, (_, i) => {
    const [x, y] = [(i % 100) * 500 + 5000, Math.floor(i / 100) * 200 + 5000];
    return [
      [x, y],
      [x + 500, y],
      [x, y + 200],
      [x + 500, y],
      [x, y + 200],
      [x + 500, y + 200],
    ];
  }).flat();
  const shaded = await open(codecs, await withMesh('/S sh', surface));
  expect(shaded.bitmap.pixelAt(300, 1300)).not.toBe(WHITE);
  const short = Array.from({ length: 200_000 }, (_, i) => {
    const angle = (i / 200_000) * 400 * Math.PI;
    const way = 50 + (i / 200_000) * 200;
    return `${(306 + way * Math.cos(angle)).toFixed(2)} ${(396 + way * Math.sin(angle)).toFixed(2)} l`;
  }).join('\n');
  for (const paint of ['0.5 w [3 2] 0 d S', '2 w S', 'f']) {
    const { bitmap } = await open(codecs, await withMesh(`306 396 m ${short} ${paint}`, []));
    expect(ink(bitmap, 0.3, 0.3, 0.7, 0.7)).toBeGreaterThan(5000);
  }
});

/** Small closed squares in a grid over the page, as one outline. */
const squares = (count: number, paint: string) => {
  const across = Math.ceil(Math.sqrt(count * (552 / 732)));
  const step = Math.min(552 / across, 732 / Math.ceil(count / across));
  const side = step / 2;
  const shapes = Array.from({ length: count }, (_, i) => {
    const [x, y] = [30 + (i % across) * step, 30 + Math.floor(i / across) * step];
    const [l, r, b, t] = [x, x + side, y, y + side].map((v) => v.toFixed(2));
    return `${l} ${b} m ${r} ${b} l ${r} ${t} l ${l} ${t} l h`;
  });
  return withMesh(`${shapes.join('\n')} ${paint}`, []);
};

test('many small closed shapes open quickly, and look as they would in one piece', async ({
  codecs,
}) => {
  test.slow();
  // Chromium took 9 to 12 s for 50,000, and as long for a line around each.
  for (const paint of ['f', '1 w S', 'W n 0 0 612 792 re f']) {
    const start = Date.now();
    const { bitmap } = await open(codecs, await squares(50_000, paint));
    expect(Date.now() - start, paint).toBeLessThan(5000);
    expect(ink(bitmap, 0.1, 0.1, 0.9, 0.9), paint).toBeGreaterThan(100_000);
  }
  // Built in pieces, they are drawn as the browser's own outline draws them.
  const same = await codecs.evaluate(() => {
    const Counted = window.harness.countedPath();
    const draw = (Path: typeof Path2D, paint: string) => {
      const canvas = new OffscreenCanvas(1224, 1584);
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      const path = new Path();
      // Fewer than above: the browser's own takes 9 s for 50,000 in Chromium.
      for (let i = 0; i < 12_000; i++) {
        const [x, y] = [3.3 + (i % 220) * 5.5, 2.7 + Math.floor(i / 220) * 6.9];
        path.moveTo(x, y);
        path.lineTo(x + 3.1, y + 0.4);
        path.bezierCurveTo(x + 4, y + 1, x + 4, y + 3, x + 2.9, y + 3.6);
        path.closePath();
        // Without a move: a new subpath from where the last one began.
        if (i % 7 === 0) path.lineTo(x - 1.2, y + 2.5);
      }
      if (paint === 'fill') context.fill(new Path(path), 'evenodd');
      if (paint === 'stroke') {
        context.lineWidth = 1.5;
        context.stroke(path);
      }
      if (paint === 'clip') {
        const outer = new Path();
        outer.addPath(path, { a: 1, b: 0, c: 0, d: 1, e: 0.5, f: 0.25 });
        context.clip(outer);
        context.fillRect(0, 0, 1224, 1584);
      }
      return context.getImageData(0, 0, 1224, 1584).data;
    };
    return ['fill', 'stroke', 'clip'].map((paint) => {
      const [native, counted] = [draw(Path2D, paint), draw(Counted, paint)];
      return native.every((v, i) => v === counted[i]) && native.some((v) => v > 0);
    });
  });
  expect(same).toEqual([true, true, true]);
});

test('the reason a page is too heavy says what to do', async ({ codecs }) => {
  expect(await words(codecs, await photos(32, TOO_MANY))).toBe(
    'This PDF page needs too much memory to open. Save it with smaller pictures, then open that.',
  );
});

test('too many pages are refused', async ({ codecs }) => {
  const count = MAXIMUM_PDF_PAGES + 1;
  const numbers = Array.from({ length: count }, (_, i) => i + 3);
  const data = Buffer.from(
    [
      '%PDF-1.4\n1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj',
      `2 0 obj\n<</Type/Pages/Kids[${numbers.map((n) => `${n} 0 R`).join(' ')}]/Count ${count}>>\nendobj`,
      ...numbers.map((n) => `${n} 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 50 40]>>\nendobj`),
      `trailer\n<</Root 1 0 R/Size ${count + 3}>>\n%%EOF\n`,
    ].join('\n'),
  );
  expect(await refusal(codecs, b64(data))).toBe('tooLarge');
});

/** Forms inside forms, eight deep and thirty times each: 30^8 rectangles. */
const deepForm = (context: PDFDocument['context']): PDFRef => {
  let inner = context.register(
    context.stream('0 0 5 5 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 612, 792] }),
  );
  for (let i = 0; i < 8; i++) {
    inner = context.register(
      context.stream('/F Do '.repeat(30), {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, 612, 792],
        Resources: { XObject: { F: inner } },
      }),
    );
  }
  return inner;
};

/** A page painted with a pattern, or written in a font, whose one drawing is `drawing`. */
const inPattern = (drawing: string, forms: boolean, page: string) =>
  sample(1, (document) => {
    const { context } = document;
    const pattern = context.flateStream(drawing, {
      Type: 'Pattern',
      PatternType: 1,
      PaintType: 1,
      TilingType: 1,
      BBox: [0, 0, 99, 99],
      XStep: 99,
      YStep: 99,
      Resources: forms ? { XObject: { F: deepForm(context) } } : {},
    });
    const { node } = document.getPage(0);
    node.Resources()!.set(name('Pattern'), context.obj({ P: context.register(pattern) }));
    node.addContentStream(context.register(context.flateStream(`/Pattern cs /P scn ${page}`)));
  });
const inGlyph = (drawing: string, forms: boolean, text: string) =>
  sample(1, (document) => {
    const { context } = document;
    const glyph = context.register(context.flateStream(`1000 0 d0 ${drawing}`));
    const font = context.obj({
      Type: 'Font',
      Subtype: 'Type3',
      FontBBox: [0, 0, 1000, 1000],
      FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
      CharProcs: { a: glyph },
      Encoding: { Type: 'Encoding', Differences: [97, 'a'] },
      FirstChar: 97,
      LastChar: 97,
      Widths: [1000],
      Resources: forms ? { XObject: { F: deepForm(context) } } : {},
    });
    const { node } = document.getPage(0);
    node.setFontDictionary(name('Drawn'), context.register(font));
    node.addContentStream(
      context.register(context.flateStream(`BT /Drawn 20 Tf 50 50 Td (${text}) Tj ET`)),
    );
  });

test('a long list that every step brings again is refused', async ({ codecs }) => {
  // One dash of two million parts, set 900,000 times.
  const document = await PDFDocument.create({ updateMetadata: false });
  const { context } = document;
  const { node } = document.addPage([612, 792]);
  const dash = context.register(context.obj([Array<number>(2_000_000).fill(1), 0]));
  node.Resources()!.set(name('ExtGState'), context.obj({ G: { Type: 'ExtGState', D: dash } }));
  node.addContentStream(context.register(context.flateStream('/G gs '.repeat(900_000))));
  expect(await refusal(codecs, b64(await document.save()))).toBe('tooLarge');
  expect((await open(codecs, await sample(1))).pageCount).toBe(1);
});

const LINES = '0 0 m 9 9 l S ';
const DRAWN: Readonly<Record<string, () => Promise<string>>> = {
  'forms in a pattern': () => inPattern('/F Do', true, '0 0 612 792 re f'),
  'forms in a glyph': () => inGlyph('/F Do', true, 'a'),
  'one pattern painted many times': () =>
    inPattern(LINES.repeat(100_000), false, '0 0 612 792 re f '.repeat(100_000)),
  'one glyph written many times': () => inGlyph(LINES.repeat(100_000), false, 'a'.repeat(100_000)),
};
for (const [what, make] of Object.entries(DRAWN)) {
  test(`drawing steps are counted inside what they draw: ${what}`, async ({ codecs }) => {
    test.slow();
    const start = Date.now();
    expect(await refusal(codecs, await make())).toBe('tooLarge');
    expect(Date.now() - start).toBeLessThan(60_000);
    expect((await open(codecs, await sample(1))).pageCount).toBe(1);
  });
}

test('a pattern and a drawn font that are ordinary open, and are on the page', async ({
  codecs,
}) => {
  const box = '0 0 60 60 re f';
  const painted = await open(codecs, await inPattern(box, false, '0 0 612 99 re f '.repeat(20)));
  expect(ink(painted.bitmap, 0, 0.88, 1, 1)).toBeGreaterThan(50_000);
  const glyph = '0 0 800 800 re f';
  const written = await open(codecs, await inGlyph(glyph, false, 'a'.repeat(20)));
  expect(ink(written.bitmap, 0, 0.88, 1, 1)).toBeGreaterThan(10_000);
});

test('a page that would draw forever ends', async ({ codecs }) => {
  const data = await sample(1, (document) => {
    const { context } = document;
    const page = document.getPage(0);
    page.node.setXObject(name('Deep'), deepForm(context));
    page.node.addContentStream(context.register(context.stream('/Deep Do')));
  });
  const start = Date.now();
  // The limit on drawing steps ends it. On a slow machine the deadline may be first.
  expect(['tooLarge', 'unreadable']).toContain(await refusal(codecs, data));
  expect(Date.now() - start).toBeLessThan(60_000);
  // And the next file opens.
  expect((await open(codecs, await sample(1))).pageCount).toBe(1);
});

test('a picture exported as PDF opens as the same picture', async ({ codecs }) => {
  const [written, viaImage] = await codecs.evaluate(
    async ([data, width, height]) => {
      const h = window.harness;
      const art = h.engine.Bitmap.fromBuffer(width, height, h.bytes(data).buffer);
      const pdf = await h.client.writePdf([art]);
      const blob = new Blob([pdf as Uint8Array<ArrayBuffer>]);
      const bytes = h.base64(pdf);
      return [bytes, h.picture(await h.client.decodeImage([blob]))] as const;
    },
    [b64(new Uint8Array(p.rgb.words.buffer)), p.WIDTH, p.HEIGHT] as const,
  );
  const { bitmap, pageSize } = await open(codecs, written);
  expect(pageSize).toEqual({ width: p.WIDTH / 2, height: p.HEIGHT / 2 });
  expect([bitmap.width, bitmap.height], 'its own size').toEqual([p.WIDTH, p.HEIGHT]);
  expect([viaImage.width, viaImage.height]).toEqual([bitmap.width, bitmap.height]);
  for (const [x, y] of [
    [3, 3],
    [10, 7],
    [20, 12],
  ] as const) {
    const [got, want] = [bitmap.pixelAt(x, y)!, p.rgb.pixelAt(x, y)!];
    for (const shift of [0, 8, 16])
      expect(Math.abs(((got >> shift) & 255) - ((want >> shift) & 255))).toBeLessThan(3);
  }
});

test('damaged PDFs end in a page or a CodecError', async ({ codecs }) => {
  const rnd = p.random(4242);
  const whole = Buffer.from(
    await sample(2, (d) => d.setTitle(PDFHexString.of('00').decodeText())),
    'base64',
  );
  const files = Array.from({ length: 30 }, (_, i) => {
    const bytes = Buffer.from(whole);
    for (let n = 0; n <= rnd(20); n++) bytes[8 + rnd(bytes.length - 8)] = rnd(256);
    return b64(i % 4 === 0 ? bytes.subarray(0, rnd(bytes.length)) : bytes);
  });
  const results = await codecs.evaluate(async (files) => {
    const h = window.harness;
    const out: string[] = [];
    for (const data of files) out.push(await h.failure(h.client.openPdf([h.bytes(data), 0])));
    return out;
  }, files);
  expect(
    results.filter((r) => !['no failure', 'unreadable', 'empty', 'tooLarge', 'locked'].includes(r)),
  ).toEqual([]);
});
