import { inflateSync } from 'node:zlib';
import { Bitmap, rgba8 } from '@app/engine';
import {
  PDFArray,
  type PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  type PDFRef,
  PDFString,
  StandardFonts,
} from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import type { PdfSource } from '../src/pdf.ts';
import { pdfRenderScale, resampledPdf, writePdf } from '../src/pdf.ts';
import { checkPdfStreams } from '../src/pdfGuard.ts';
import * as p from './patterns.ts';

const name = (text: string) => PDFName.of(text);

async function sample(pages: number, change?: (document: PDFDocument) => void) {
  const document = await PDFDocument.create({ updateMetadata: false });
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) {
    document
      .addPage([612, 792])
      .drawText(`Page ${i} secret-${i}`, { x: 72, y: 672, size: 36, font });
  }
  change?.(document);
  return document.save({ useObjectStreams: false });
}

const source = (data: Uint8Array, pageIndex: number, pageCount: number): PdfSource => ({
  data,
  pageIndex,
  pageCount,
  pageSize: { width: 612, height: 792 },
  renderScale: 2,
});
const art = () => new Bitmap(1224, 1584, rgba8(255, 255, 255));
const load = (data: Uint8Array) => PDFDocument.load(data, { updateMetadata: false });
const sizes = async (data: Uint8Array) =>
  (await load(data)).getPages().map((page) => [page.getWidth(), page.getHeight()]);

/** A page's drawing commands, exactly as they are in the file. */
function contents(document: PDFDocument, page: number): Uint8Array {
  const found = document.getPage(page).node.lookup(name('Contents'));
  const stream = found instanceof PDFArray ? found.lookup(0) : found;
  return (stream as PDFRawStream).getContents();
}

/** Every stream of the file, unpacked, as one text to search. */
async function everything(data: Uint8Array): Promise<string> {
  const parts = [Buffer.from(data).toString('latin1')];
  for (const [, object] of (await load(data)).context.enumerateIndirectObjects()) {
    parts.push(String(object));
    if (object instanceof PDFRawStream) {
      try {
        parts.push(inflateSync(object.getContents()).toString('latin1'));
      } catch {
        parts.push(Buffer.from(object.getContents()).toString('latin1'));
      }
    }
  }
  // Text in drawing commands is written in hex.
  return (
    parts.join('\n') +
    parts
      .join('\n')
      .replace(/<([0-9A-F]+)>/g, (_, hex: string) => Buffer.from(hex, 'hex').toString('latin1'))
  );
}

describe('writing a page back', () => {
  it('keeps all pages and their size, and the other pages byte for byte', async () => {
    const original = await sample(5);
    const signed = await writePdf(art(), source(original, 1, 5));
    expect(await sizes(signed)).toEqual(Array(5).fill([612, 792]));
    const [before, after] = [await load(original), await load(signed)];
    for (const page of [0, 2, 3, 4]) expect(contents(after, page)).toEqual(contents(before, page));
    expect(contents(after, 1)).not.toEqual(contents(before, 1));
  });

  it('puts every pixel on the page', async () => {
    const pixels = p.picture((x, y) => p.colour(x, y), 100, 80);
    const written = await load(await writePdf(pixels));
    const image = (await load(await writePdf(pixels))).context
      .enumerateIndirectObjects()
      .map(([, object]) => object)
      .find(
        (object): object is PDFRawStream =>
          object instanceof PDFRawStream && object.dict.get(name('Subtype')) === name('Image'),
      )!;
    const rows = inflateSync(image.getContents());
    expect(rows.length).toBe(80 * 301);
    // The first row is not filtered against anything above it; undo the filters.
    const { decodePng } = await import('../src/png.ts');
    const { crc32 } = await import('../src/png.ts');
    const u32 = (v: number) => [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
    const chunk = (kind: string, data: Uint8Array) => {
      const body = p.joined(Buffer.from(kind), data);
      return p.joined(u32(data.length), body, u32(crc32([body])));
    };
    const png = p.joined(
      [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10],
      chunk('IHDR', p.joined(u32(100), u32(80), [8, 2, 0, 0, 0])),
      chunk('IDAT', image.getContents()),
      chunk('IEND', new Uint8Array(0)),
    );
    expect(decodePng(png).equals(pixels)).toBe(true);
    expect(written.getPageCount()).toBe(1);
  });

  it('leaves nothing of the covered page in the file', async () => {
    const original = await sample(3, (document) => {
      const { context, catalog } = document;
      const page = document.getPage(1);
      const field = context.register(
        context.obj({
          Type: 'Annot',
          Subtype: 'Widget',
          FT: 'Tx',
          T: PDFString.of('name'),
          V: PDFString.of('typed-secret'),
          P: page.ref,
        }),
      );
      const other = context.register(
        context.obj({ FT: 'Tx', T: PDFString.of('kept'), V: PDFString.of('typed-elsewhere') }),
      );
      page.node.set(name('Annots'), context.obj([field]));
      catalog.set(name('AcroForm'), context.obj({ Fields: [field, other] }));
      catalog.set(
        name('StructTreeRoot'),
        context.register(context.obj({ K: [{ Alt: PDFString.of('spoken-secret') }] })),
      );
    });
    expect(await everything(original)).toContain('secret-2');
    const text = await everything(await writePdf(art(), source(original, 1, 3)));
    for (const gone of ['secret-2', 'typed-secret', 'spoken-secret'])
      expect(text).not.toContain(gone);
    for (const kept of ['secret-1', 'secret-3', 'typed-elsewhere']) expect(text).toContain(kept);
  });

  it('a cropped page comes back smaller, not stretched', async () => {
    const written = await writePdf(new Bitmap(1224, 792), source(await sample(1), 0, 1));
    expect(await sizes(written)).toEqual([[612, 396]]);
  });

  it('exporting at 200% sharpens the page, it does not double its size', async () => {
    const doubled = resampledPdf(source(await sample(2), 0, 2), 2);
    const written = await writePdf(new Bitmap(2448, 3168), doubled);
    expect(await sizes(written)).toEqual([
      [612, 792],
      [612, 792],
    ]);
  });

  it('a page whose size is not whole pixels keeps it exactly', async () => {
    const a4 = { width: 595.28, height: 841.89 };
    const from = { ...source(await sample(1), 0, 1), pageSize: a4 };
    expect(await sizes(await writePdf(new Bitmap(1191, 1684), from))).toEqual([[595.28, 841.89]]);
  });

  it('a turned page is written upright', async () => {
    const original = await sample(1, (document) => {
      document.getPage(0).node.set(name('Rotate'), document.context.obj(90));
    });
    const from = { ...source(original, 0, 1), pageSize: { width: 792, height: 612 } };
    const written = await load(await writePdf(new Bitmap(1584, 1224), from));
    expect(written.getPage(0).getRotation().angle).toBe(0);
    expect(written.getPage(0).getWidth()).toBe(792);
  });

  it('a page used twice changes only where it was edited', async () => {
    const original = await sample(2, (document) => {
      const kids = document.catalog.Pages().Kids();
      kids.push(kids.get(0));
      document.catalog.Pages().set(name('Count'), document.context.obj(3));
    });
    const signed = await load(await writePdf(art(), source(original, 0, 3)));
    expect(contents(signed, 2)).toEqual(contents(await load(original), 0));
    expect(contents(signed, 0)).not.toEqual(contents(signed, 2));
  });

  it('turning the page keeps what was drawn on the page before it', async () => {
    const first = await writePdf(art(), source(await sample(3), 0, 3));
    const second = await writePdf(art(), source(first, 1, 3));
    const [once, twice] = [await load(first), await load(second)];
    expect(contents(twice, 0)).toEqual(contents(once, 0));
    expect(contents(twice, 2)).toEqual(contents(once, 2));
  });
});

describe('a page of its own', () => {
  it('is a point per pixel', async () => {
    expect(await sizes(await writePdf(new Bitmap(300, 200)))).toEqual([[300, 200]]);
  });

  it('keeps see-through pixels see-through', async () => {
    const written = await load(await writePdf(p.rgba));
    const images = written.context
      .enumerateIndirectObjects()
      .map(([, object]) => object)
      .filter((o): o is PDFRawStream => o instanceof PDFRawStream && o.dict.has(name('Width')));
    expect(images).toHaveLength(2);
    const mask = images.find((image) => !image.dict.has(name('SMask')))!;
    expect([...inflateSync(mask.getContents())]).toEqual([...p.rgba.words].map((w) => w >>> 24));
  });
});

// Making the bombs takes a while on a busy machine.
describe('hostile PDF', { timeout: 60_000 }, () => {
  const refuse = (data: Uint8Array, index = 0, count = 1) =>
    p.failure(() => writePdf(new Bitmap(4, 4), source(data, index, count)));

  it('with a page tree that loops or repeats without end is refused', async () => {
    const loop = await sample(1, (document) => {
      const pages = document.catalog.Pages();
      pages.Kids().push(document.catalog.get(name('Pages')) as PDFRef);
    });
    expect(await refuse(loop)).toBe('encodeFailed');
    // Each level lists the next one twice: 2 ** 40 pages in a few hundred bytes.
    const doubled = await sample(1, (document) => {
      let node = document.catalog.Pages().Kids().get(0);
      for (let i = 0; i < 40; i++)
        node = document.context.register(
          document.context.obj({ Type: 'Pages', Kids: [node, node] }),
        );
      document.catalog.set(name('Pages'), node);
    });
    expect(await refuse(doubled)).toBe('encodeFailed');
  });

  it('that the two readers count differently is refused', async () => {
    expect(await refuse(await sample(3), 0, 4)).toBe('encodeFailed');
  });

  it('that is locked against changes says so', async () => {
    const locked = await sample(1, (document) => {
      document.context.trailerInfo.Encrypt = document.context.register(
        document.context.obj({ Filter: 'Standard', V: 1, R: 2 }),
      );
    });
    expect(await refuse(locked)).toBe('locked');
  });

  const withStream = (dictionary: object, data: Uint8Array) =>
    sample(1, ({ context, catalog }) => {
      const dict = context.obj(dictionary as Record<string, never>);
      catalog.set(name('Extra'), context.register(PDFRawStream.of(dict as PDFDict, data)));
    });
  const { deflateSync } = process.getBuiltinModule('node:zlib');
  const zeros = deflateSync(Buffer.alloc(300_000_000));

  it('with a stream that unpacks to hundreds of megabytes is refused', async () => {
    const bomb = await withStream({ Filter: 'FlateDecode' }, zeros);
    expect(bomb.length).toBeLessThan(400_000);
    expect(await p.failure(() => checkPdfStreams(bomb))).toBe('tooLarge');
  });

  it.each([
    ['packed twice', { Filter: ['FlateDecode', 'FlateDecode'] }],
    ['packed twice in short names', { Filter: ['Fl', 'LZW'] }],
    ['packed with Brotli', { Filter: 'BrotliDecode' }],
  ])('with a stream %s is refused', async (_, dictionary) => {
    const data = await withStream(dictionary, Uint8Array.of(1, 2, 3));
    expect(await p.failure(() => checkPdfStreams(data))).toBe('unreadable');
  });

  it('that hides the packing behind escapes is refused', async () => {
    const data = await withStream({ Filter: ['FlateDecode', 'FlateDecode'] }, Uint8Array.of(1));
    const text = Buffer.from(data).toString('latin1').replace('/FlateDecode', '/#46lateDecode');
    expect(await p.failure(() => checkPdfStreams(Buffer.from(text, 'latin1')))).toBe('unreadable');
  });

  /** One object around the data, written out by hand. */
  const part = (dictionary: string, data: Uint8Array, keyword = 'stream\n') =>
    Buffer.concat([
      Buffer.from(`%PDF-1.4\n1 0 obj\n<<${dictionary}>>${keyword}`, 'latin1'),
      data,
      Buffer.from('\nendstream\nendobj\n'),
    ]);
  const hex = (data: Uint8Array) => Buffer.from(`${Buffer.from(data).toString('hex')}>`);
  const ascii85 = (data: Uint8Array) => {
    let text = '';
    for (let i = 0; i < data.length; i += 4) {
      let word = [0, 1, 2, 3].reduce((sum, n) => sum * 256 + (data[i + n] ?? 0), 0);
      let group = '';
      for (let n = 0; n < 5; n++) {
        group = String.fromCharCode(33 + (word % 85)) + group;
        word = Math.floor(word / 85);
      }
      text += group;
    }
    return Buffer.from(`${text}~>`);
  };
  /** Codes that each name the string they are about to make, one longer every time. */
  const lzwBomb = () => {
    const [bits, clear]: [number[], number] = [[], 256];
    const put = (code: number, width: number) => {
      for (let i = width - 1; i >= 0; i--) bits.push((code >> i) & 1);
    };
    for (let round = 0; round < 40; round++) {
      put(clear, round === 0 ? 9 : 12);
      put(0, 9);
      for (let next = 258; next < 4096; next++) {
        const width = Math.min(12, Math.floor(Math.log2(next)) + 1);
        put(next, width);
      }
    }
    const out = new Uint8Array(Math.ceil(bits.length / 8));
    bits.forEach((bit, i) => (out[i >> 3]! |= bit << (7 - (i & 7))));
    return out;
  };

  it.each<[string, () => Uint8Array]>([
    ['in letters', () => part('/Filter[/ASCII85Decode/FlateDecode]', ascii85(zeros))],
    ['in digits', () => part('/Filter[/AHx/Fl]', hex(zeros))],
    ['as LZW', () => part('/Filter/LZWDecode/DecodeParms<</EarlyChange 0>>', lzwBomb())],
    ['as run lengths', () => part('/Filter/RL', new Uint8Array(5_000_000).fill(129))],
    ['far from its name', () => part(`/Filter/Fl/Note(${'x'.repeat(200_000)})`, zeros)],
    ['behind a string that looks like a start', () => part('/Filter/Fl/A( 9 0 obj )', zeros)],
    [
      'behind a string with a whole part in it',
      () => part('/A( 9 0 obj <</B % ) /Filter /FlateDecode\n', zeros),
    ],
    ['behind a comment', () => part('/Filter %/None\n/FlateDecode', zeros)],
    ['with words after "stream"', () => part('/Filter/Fl', zeros, 'stream and more\r\n')],
    [
      'without a space before "obj"',
      () => {
        const text = part('/Filter/Fl', zeros);
        text.write('1  0obj', 9, 'latin1');
        return text;
      },
    ],
  ])('a bomb %s is found', async (_, make) => {
    expect(await p.failure(() => checkPdfStreams(make()))).toBe('tooLarge');
  });

  it.each([
    ['the filter is somewhere else', '/Filter 5 0 R'],
    ['the filter is somewhere else, after a comment', '/Filter %\n 5 %\n 0 R'],
    ['one of the filters is somewhere else', '/Filter[/Fl 5 0 R]'],
    ['there are two filters to choose from', '/Filter/DCTDecode/Filter/FlateDecode'],
    ['the short name says something else', '/F/Fl/Filter/DCTDecode'],
  ])('is refused when %s', async (_, dictionary) => {
    const data = part(dictionary, Uint8Array.of(1));
    expect(await p.failure(() => checkPdfStreams(data))).toBe('unreadable');
  });

  it('that nests without end is refused', async () => {
    const deep = part(`/A${'['.repeat(100_000)}`, Uint8Array.of(1));
    expect(await p.failure(() => checkPdfStreams(deep))).toBe('unreadable');
  });

  it('honest packing passes', async () => {
    const small = deflateSync(Buffer.alloc(5000));
    for (const data of [
      part('/Filter[/ASCII85Decode/FlateDecode]/F(name.txt)', ascii85(small)),
      part('/Filter[/Fl/DCTDecode]', small),
      part('/Filter null', small),
      part('/Length 5/Filter[]', small),
    ])
      expect(await p.failure(() => checkPdfStreams(data))).toBe('no failure');
  });

  it('honest files pass', async () => {
    const written = await writePdf(p.rgba);
    expect(await p.failure(() => checkPdfStreams(written))).toBe('no failure');
  });
});

describe('page scale', () => {
  it('is 144 dpi, halving until the canvas can hold it', () => {
    expect(pdfRenderScale({ width: 612, height: 792 })).toBe(2);
    expect(pdfRenderScale({ width: 5000, height: 5000 })).toBe(1);
    expect(pdfRenderScale({ width: 14_400, height: 14_400 })).toBe(0.25);
    expect(pdfRenderScale({ width: 1_000_000, height: 10 })).toBeNull();
  });
});
