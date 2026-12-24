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
import { pdfPictureArea, pdfRenderScale, resampledPdf, writePdf } from '../src/pdf.ts';
import { checkPdfStreams } from '../src/pdfGuard.ts';
import { ordinaryPdfs } from './ordinary.ts';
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
  it('is half a point per pixel, so that it opens at its own size', async () => {
    expect(await sizes(await writePdf(new Bitmap(300, 201)))).toEqual([[150, 100.5]]);
    expect(await sizes(await writePdf(new Bitmap(300, 1))), 'a point at least').toEqual([[150, 1]]);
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
    ['the short name is somewhere else', '/F 5 0 R'],
    ['the list of filters is too long to be honest', `/Filter[${'null '.repeat(70)}/Fl/Fl]`],
  ])('is refused when %s', async (_, dictionary) => {
    const data = part(dictionary, Uint8Array.of(1));
    expect(await p.failure(() => checkPdfStreams(data))).toBe('unreadable');
  });

  it('that nests without end is refused', async () => {
    const deep = part(`/A${'['.repeat(100_000)}`, Uint8Array.of(1));
    expect(await p.failure(() => checkPdfStreams(deep))).toBe('unreadable');
  });

  const { deflateRawSync } = process.getBuiltinModule('node:zlib');
  /** Packed data that starts with blocks made by hand. */
  const packedAfter = (blocks: number[]) =>
    Buffer.concat([
      Buffer.from([0x78, 0x9c]),
      Buffer.from(blocks),
      deflateRawSync(Buffer.alloc(300_000_000)),
    ]);
  const emptyBlock = [0, 0, 0, 0xff, 0xff];

  it.each<[string, () => Uint8Array]>([
    [
      'behind a long run of empty blocks',
      () =>
        part('/Filter/Fl', packedAfter(Array.from({ length: 40_000 }, () => emptyBlock).flat())),
    ],
    // A copy from before the first byte: pdf.js reads it as zeros and goes on.
    [
      'behind damage that pdf.js reads past',
      () => part('/Filter/Fl', packedAfter([2, 2, 0, ...emptyBlock])),
    ],
    ['behind an entry that has no value', () => part('/Note>>/Filter/Fl', zeros)],
  ])('a bomb %s is refused', async (_, make) => {
    expect(['tooLarge', 'unreadable']).toContain(await p.failure(() => checkPdfStreams(make())));
  });

  /** A part that holds other parts, with whatever is written into it. */
  const holder = (inside: string | Uint8Array, dictionary = '/Type/ObjStm/N 1/First 4/Filter/Fl') =>
    part(dictionary, deflateSync(Buffer.concat([Buffer.from('7 0 '), Buffer.from(inside)])));
  const inner = Buffer.concat([
    Buffer.from('<</Filter/Fl>>stream\n'),
    zeros,
    Buffer.from('\nendstream'),
  ]);

  it.each<[string, () => Uint8Array]>([
    ['is a stream', () => holder(inner)],
    [
      'is a stream, and the holder does not say what it is',
      () => holder(inner, '/N 1/First 4/Filter/Fl'),
    ],
    ['is a stream behind a comment', () => holder('<</Filter[/Fl/Fl]>>%\n stream\nx\nendstream')],
    ['is a stream inside a list', () => holder('[<</Filter/LZW>>\rstream\nx\nendstream]')],
    ['could be anything in the file', () => part('/N 1/First 4', Buffer.from('7 0 <<>>'))],
    ['is packed some other way', () => part('/N 1/First 4/Filter/LZW', Uint8Array.of(128, 64))],
    [
      'is changed after unpacking',
      () => holder('<<>>', '/N 1/First 4/Filter/Fl/DecodeParms<</Predictor 12>>'),
    ],
    [
      'is cut off',
      () => part('/N 1/First 4/Filter/Fl', deflateSync(Buffer.from('7 0 <<>>')).subarray(0, 9)),
    ],
  ])('a part that holds other parts is refused when one %s', async (_, make) => {
    expect(await p.failure(() => checkPdfStreams(make()))).toBe('unreadable');
  });

  /** The start of a JPEG 2000 picture that says how large it is. */
  const jpxHeader = (width: number, height: number) => {
    const header = Buffer.alloc(47);
    header.writeUInt32BE(0xff4fff51, 0);
    header.writeUInt16BE(41, 4);
    header.writeUInt32BE(width, 8);
    header.writeUInt32BE(height, 12);
    header.writeUInt16BE(1, 40);
    return header;
  };
  const picture = '/Subtype/Image/Width 8/Height 8';

  it.each<[string, string, Uint8Array, string]>([
    [
      'a fax that is no picture',
      '/Filter/CCITTFaxDecode/DecodeParms<</Columns 99999/Rows 99999>>',
      zeros,
      'unreadable',
    ],
    ['a fax under a short name', '/Filter/CCF', zeros, 'unreadable'],
    ['a fax that is packed again', `${picture}/Filter[/Fl/CCF]`, zeros, 'unreadable'],
    [
      'a fax wider than its picture',
      `${picture}/Filter/CCF/DecodeParms<</Columns 99999/Rows 99999>>`,
      zeros,
      'tooLarge',
    ],
    ['a fax whose width is somewhere else', `${picture}/Filter/CCF/DP 5 0 R`, zeros, 'unreadable'],
    ['a scan that is no picture', '/Filter/JBIG2Decode', zeros, 'unreadable'],
    ['a scan with no size', '/Subtype/Image/Filter/JBIG2Decode', zeros, 'unreadable'],
    [
      'a scan of a size from somewhere else',
      '/Subtype/Image/Width 5 0 R/Height 8/Filter/JBIG2Decode',
      zeros,
      'unreadable',
    ],
    [
      'a huge scan',
      '/Subtype/Image/Width 99999/Height 99999/Filter/JBIG2Decode',
      zeros,
      'tooLarge',
    ],
    ['a JPEG 2000 that is no picture', '/Filter/JPXDecode', zeros, 'unreadable'],
    [
      'a JPEG 2000 larger than it says',
      `${picture}/Filter/JPXDecode`,
      jpxHeader(60_000, 60_000),
      'tooLarge',
    ],
    [
      'a JPEG 2000 larger than it says, in letters',
      `${picture}/Filter[/AHx/JPX]`,
      hex(jpxHeader(60_000, 60_000)),
      'tooLarge',
    ],
  ])('%s is refused', async (_, dictionary, data, code) => {
    expect(await p.failure(() => checkPdfStreams(part(dictionary, data)))).toBe(code);
  });

  it.each([
    ['in the trailer', '%PDF-1.4\ntrailer\n<</Root 1 0 R/Encrypt 2 0 R>>\n'],
    [
      'in a trailer that is an object',
      '%PDF-1.5\n3 0 obj\n<</Type/XRef/Encrypt 2 0 R/Length 0>>\nstream\n\nendstream\n',
    ],
    ['in escapes', '%PDF-1.4\ntrailer<</Enc#72ypt<</Filter/Standard>>>>\n'],
  ])('an encrypted file is refused, with the word %s', async (_, text) => {
    expect(await p.failure(() => checkPdfStreams(Buffer.from(text)))).toBe('locked');
  });

  it('a file of dictionaries that never end is given up on', async () => {
    const data = Buffer.from(`%PDF-1.4\n${'1 0 obj<<'.repeat(100_000)}`);
    const start = Date.now();
    expect(await p.failure(() => checkPdfStreams(data))).toBe('unreadable');
    expect(Date.now() - start).toBeLessThan(5000);
  });

  it('data in letters is read without a list as long as the file', async () => {
    // "z" is four zero bytes: 40 MB of them would be 1.6 GB as a list of numbers.
    const data = part('/Filter[/A85/Fl]', Buffer.alloc(40_000_000, 'z'));
    const before = process.memoryUsage().heapUsed;
    expect(await p.failure(() => checkPdfStreams(data))).toBe('no failure');
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(200_000_000);
  });

  /** The start of a JPEG that says how large it is, for three channels. */
  const jpegHeader = (width: number, height: number) =>
    Buffer.from(
      [
        [0xff, 0xd8, 0xff, 0xc0, 0, 17, 8],
        [height >> 8, height & 255, width >> 8, width & 255, 3],
        [1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1],
      ].flat(),
    );

  it.each<[string, string, Uint8Array, string]>([
    [
      'a JPEG larger than it says',
      `${picture}/Filter/DCTDecode`,
      jpegHeader(20_000, 20_000),
      'tooLarge',
    ],
    [
      'a JPEG larger than it says, packed once more',
      `${picture}/Filter[/Fl/DCT]`,
      deflateSync(jpegHeader(20_000, 20_000)),
      'tooLarge',
    ],
    [
      'a JPEG larger than it says, in letters',
      `${picture}/Filter[/AHx/DCT]`,
      hex(jpegHeader(20_000, 20_000)),
      'tooLarge',
    ],
    [
      'a JPEG that leaves its height for later',
      `${picture}/Filter/DCT`,
      jpegHeader(2000, 0),
      'tooLarge',
    ],
    [
      'a JPEG behind packing that is not read here',
      `${picture}/Filter[/LZW/DCT]`,
      zeros,
      'unreadable',
    ],
    [
      'rows of a length nobody has',
      '/Filter/Fl/DecodeParms<</Predictor 12/Columns 260000000>>',
      deflateSync(Buffer.alloc(5000)),
      'tooLarge',
    ],
    [
      'rows of a length nobody has, counted in channels and bits',
      '/Filter/LZW/DP[<</Predictor 15/Columns 9000000/Colors 4/BitsPerComponent 16>>]',
      Uint8Array.of(128, 64),
      'tooLarge',
    ],
    [
      'a fax with a size that is not called a picture',
      '/Width 8/Height 8/Filter/CCITTFaxDecode',
      zeros,
      'unreadable',
    ],
  ])('%s is refused', async (_, dictionary, data, code) => {
    expect(await p.failure(() => checkPdfStreams(part(dictionary, data)))).toBe(code);
  });

  it('many parts that all read on through the same long run of nothing are given up on', async () => {
    // Blocks that hold nothing: each part unpacks through all of them to the end.
    const run = Buffer.alloc(2_000_000);
    for (let at = 0; at < run.length; at += 5) run.set([0, 0, 0, 0xff, 0xff], at);
    const head = Buffer.from('1 0 obj<</Filter/Fl>>stream\n');
    const count = 400;
    const pieces: Uint8Array[] = [Buffer.from('%PDF-1.4\n')];
    for (let k = 0; k < count; k++) {
      // One block that takes the parts after this one as its content, up to the run.
      const rest = (count - 1 - k) * (head.length + 7);
      pieces.push(
        head,
        Uint8Array.of(0x78, 0x9c, 0, rest & 255, rest >> 8, ~rest & 255, (~rest >> 8) & 255),
      );
    }
    const start = Date.now();
    expect(await p.failure(() => checkPdfStreams(Buffer.concat([...pieces, run])))).toBe(
      'unreadable',
    );
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it('a long scan passes: pictures are not added up over all pages', async () => {
    const page = deflateSync(Buffer.alloc(30_000_000));
    const scan = (dictionary: string) =>
      Buffer.concat([
        Buffer.from('%PDF-1.4\n'),
        ...Array.from({ length: 45 }, (_, i) => [
          Buffer.from(`${i + 1} 0 obj<<${dictionary}/Filter/FlateDecode>>stream\n`),
          page,
          Buffer.from('\nendstream endobj\n'),
        ]).flat(),
      ]);
    expect(
      await p.failure(() => checkPdfStreams(scan('/Subtype/Image/Width 3000/Height 3334'))),
    ).toBe('no failure');
    // 1.35 GB of anything else is still too much.
    expect(await p.failure(() => checkPdfStreams(scan('')))).toBe('tooLarge');
  });

  it('a locked file is told what to do about it', () => {
    expect(() => checkPdfStreams(Buffer.from('%PDF-1.4\ntrailer<</Encrypt 2 0 R>>\n'))).toThrow(
      'This PDF is locked or protected. Print it to a new PDF, or save a copy without the protection, then open that.',
    );
  });

  it('ordinary files pass', async () => {
    for (const [kind, data] of Object.entries(await ordinaryPdfs()))
      expect([kind, await p.failure(() => checkPdfStreams(data))]).toEqual([kind, 'no failure']);
  });

  it('honest packing passes', async () => {
    const small = deflateSync(Buffer.alloc(5000));
    for (const data of [
      part('/Filter[/ASCII85Decode/FlateDecode]/F(name.txt)', ascii85(small)),
      part('/Filter[/Fl/DCTDecode]', small),
      part('/Filter null', small),
      part('/Length 5/Filter[]', small),
      part('/Encrypt null', small),
      holder('<</Title(upstream of the stream >>)/Count 3>>'),
      part('/Subtype/Image/Width 8/Height 8/Filter/JPXDecode', jpxHeader(8, 8)),
      part('/F<</FS/URL>>/Filter/Fl', small),
      part(`${picture}/Filter/DCTDecode`, jpegHeader(640, 480)),
      part(`${picture}/Filter[/A85/Fl/DCT]`, ascii85(deflateSync(jpegHeader(640, 480)))),
      part('/Filter/Fl/DecodeParms<</Predictor 12/Columns 5>>', small),
      // Counted while the page is drawn, not looked up here.
      part('/Filter/Fl/DecodeParms 5 0 R', small),
      // A thousand short parts cost what they hold, not a full read each.
      Buffer.concat(Array.from({ length: 1000 }, () => part('/Filter/Fl', small))),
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

  it('reads a picture with four times the points of the page, and no more than Safari can draw', () => {
    const letter = 1224 * 1584;
    const chrome =
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
    const phone =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
    expect(pdfPictureArea(letter, chrome)).toBe(4 * letter);
    expect(pdfPictureArea(letter, phone)).toBe(4 * letter);
    // A poster.
    expect(pdfPictureArea(16_000_000, phone)).toBe(4096 * 4096);
    expect(pdfPictureArea(16_000_000, chrome)).toBe(Bitmap.maximumPixelCount);
  });
});
