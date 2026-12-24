import type { TextObject } from '@app/engine';
import {
  Bitmap,
  COLOUR_BLACK,
  COLOUR_WHITE,
  DEFAULT_TEXT_STYLE,
  MAXIMUM_SWATCHES,
  STANDARD_PALETTE,
  colourFromHex,
  rgba8,
} from '@app/engine';
import { unzipSync, zipSync } from 'fflate';
import { beforeAll, describe, expect, it } from 'vitest';
import { concatBytes } from '../src/bytes.ts';
import {
  DOCUMENT_FORMAT_VERSION,
  PAGED_FORMAT_VERSION,
  readDocument,
  writeDocument,
} from '../src/document.ts';
import { encodePng } from '../src/png.ts';
import * as p from './patterns.ts';

const box = (id: string, x = 4): TextObject => ({
  id,
  frame: { x, y: 2, width: 20, height: 10 },
  runs: [
    { text: 'Hello, ', style: DEFAULT_TEXT_STYLE },
    {
      text: 'wörld 👋',
      style: {
        fontName: 'Georgia',
        pointSize: 18,
        colour: { red: 0.25, green: 0.5, blue: 1, alpha: 0 },
        alignment: 'centre',
        isBold: true,
        isItalic: true,
        isUnderlined: true,
        haloWidth: 0,
      },
    },
  ],
});

const plain = {
  base: p.rgba,
  rendered: p.rgba,
  foreground: colourFromHex('123456')!,
  background: { red: 0.5, green: 0.1, blue: 0.9, alpha: 0.25 },
  palette: STANDARD_PALETTE,
  textObjects: [] as readonly TextObject[],
};
const base = new Bitmap(p.WIDTH, p.HEIGHT);
const withText = { ...plain, base, rendered: p.rgb, textObjects: [box('one'), box('two', 10)] };

type Files = Record<string, Uint8Array>;
const json = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

/** The document with some of its parts changed. */
async function changed(contents: typeof plain, change: (files: Files) => void) {
  const files: Files = unzipSync(await writeDocument(contents));
  change(files);
  return zipSync(files);
}
async function withMetadata(
  contents: typeof plain,
  change: (m: Record<string, unknown>) => unknown,
) {
  return changed(contents, (files) => {
    const metadata = JSON.parse(new TextDecoder().decode(files['document.json'])) as Record<
      string,
      unknown
    >;
    files['document.json'] = json(change(metadata) ?? metadata);
  });
}
const refuse = (data: Uint8Array) => p.failure(() => readDocument(data));

describe('a saved document', () => {
  it('round-trips its pixels and colors', async () => {
    const opened = await readDocument(await writeDocument(plain));
    expect(opened.canvas.equals(p.rgba)).toBe(true);
    expect(opened.textObjects).toEqual([]);
    expect(opened.metadata).toEqual({
      formatVersion: DOCUMENT_FORMAT_VERSION,
      width: p.WIDTH,
      height: p.HEIGHT,
      foreground: plain.foreground,
      background: plain.background,
      palette: STANDARD_PALETTE,
    });
  });

  it('is an archive with plain names, base.png only when there is text', async () => {
    const names = async (contents: typeof plain) =>
      Object.keys(unzipSync(await writeDocument(contents))).sort();
    expect(await names(plain)).toEqual(['canvas.png', 'document.json']);
    expect(await names(withText)).toEqual(['base.png', 'canvas.png', 'document.json']);
  });

  it('reopens mixed fonts and a clean base', async () => {
    const opened = await readDocument(await writeDocument(withText));
    expect(opened.canvas.equals(base)).toBe(true);
    expect(opened.textObjects).toEqual(withText.textObjects);
    // And the finished picture is there for any other program.
    const { 'canvas.png': finished } = unzipSync(await writeDocument(withText));
    expect(finished).toEqual(concatBytes(await encodePng(p.rgb)));
  });
});

describe('a damaged document', () => {
  it('without metadata still opens its artwork', async () => {
    const opened = await readDocument(
      await changed(withText, (files) => delete files['document.json']),
    );
    expect(opened.canvas.equals(p.rgb)).toBe(true);
    expect(opened.metadata).toBeNull();
  });

  it.each<[string, Uint8Array]>([
    ['not JSON', new TextEncoder().encode('{ nope')],
    ['not UTF-8', Uint8Array.of(0xff, 0xfe, 0x7b)],
    ['a list', json([])],
    ['null', json(null)],
    ['nested very deep', new TextEncoder().encode('['.repeat(200_000))],
    ['over the size limit', new Uint8Array(4 * 1024 * 1024 + 1).fill(0x20)],
  ])('with metadata that is %s falls back without hiding the artwork', async (_, bytes) => {
    const opened = await readDocument(
      await changed(plain, (files) => (files['document.json'] = bytes)),
    );
    expect(opened.canvas.equals(p.rgba)).toBe(true);
    expect(opened.metadata).toBeNull();
  });

  it('reads metadata right at the size limit', async () => {
    const file = await changed(plain, (files) => {
      const padded = new Uint8Array(4 * 1024 * 1024).fill(0x20);
      padded.set(files['document.json']!);
      files['document.json'] = padded;
    });
    expect((await readDocument(file)).metadata).not.toBeNull();
  });

  it.each<[string, (m: Record<string, unknown>) => unknown]>([
    [
      'too many swatches',
      (m) => ({ ...m, palette: { swatches: Array(MAXIMUM_SWATCHES + 1).fill(COLOUR_BLACK) } }),
    ],
    ['a color out of range', (m) => ({ ...m, foreground: { ...COLOUR_WHITE, red: 2 } })],
    ['a color that is text', (m) => ({ ...m, background: '#fff' })],
    ['no palette', (m) => ({ ...m, palette: undefined })],
    ['a width that is text', (m) => ({ ...m, width: '37' })],
  ])('with %s loses only the optional metadata', async (_, change) => {
    const opened = await readDocument(await withMetadata(plain, change));
    expect(opened.canvas.equals(p.rgba)).toBe(true);
    expect(opened.metadata).toBeNull();
  });

  const twist =
    (change: (box: Record<string, unknown>) => unknown) => (m: Record<string, unknown>) => {
      const [first, second] = m['textObjects'] as Record<string, unknown>[];
      return { ...m, textObjects: [change(first!), second] };
    };
  const style = (fields: object) =>
    twist((b) => ({ ...b, runs: [{ text: 'x', style: { ...DEFAULT_TEXT_STYLE, ...fields } }] }));
  it.each<[string, (m: Record<string, unknown>) => unknown]>([
    ['the same id twice', twist((b) => ({ ...b, id: 'two' }))],
    ['no id', twist((b) => ({ ...b, id: '' }))],
    ['a box of no size', twist((b) => ({ ...b, frame: { x: 0, y: 0, width: 0, height: 4 } }))],
    [
      'a box off the picture',
      twist((b) => ({ ...b, frame: { x: 500, y: 0, width: 9, height: 9 } })),
    ],
    ['a frame of text', twist((b) => ({ ...b, frame: 'x' }))],
    ['no runs', twist((b) => ({ ...b, runs: [] }))],
    ['an unknown alignment', style({ alignment: 'justify' })],
    ['a giant font', style({ pointSize: 1e6 })],
    ['a color out of range', style({ colour: { ...COLOUR_BLACK, alpha: -1 } })],
    ['bold as a number', style({ isBold: 1 })],
    [
      'too many boxes',
      (m) => ({ ...m, textObjects: Array.from({ length: 1025 }, (_, i) => box(`${i}`)) }),
    ],
    ['a size that is not the base', (m) => ({ ...m, width: 36 })],
    ['text in version 1', (m) => ({ ...m, formatVersion: 1 })],
  ])('with %s opens the finished picture, never text twice', async (_, change) => {
    const opened = await readDocument(await withMetadata(withText, change));
    expect(opened.canvas.equals(p.rgb)).toBe(true);
    expect(opened.textObjects).toEqual([]);
    expect(opened.metadata).not.toBeNull();
  });

  it.each(['missing', 'damaged'])('with a %s base opens the finished picture', async (state) => {
    const file = await changed(withText, (files) => {
      if (state === 'missing') delete files['base.png'];
      else files['base.png'] = files['base.png']!.slice(0, 60);
    });
    const opened = await readDocument(file);
    expect(opened.canvas.equals(p.rgb)).toBe(true);
    expect(opened.textObjects).toEqual([]);
  });

  it('drops fields it does not know', async () => {
    const file = await withMetadata(withText, (m) => ({ ...m, extra: { a: 1 }, __proto__: null }));
    const { metadata } = await readDocument(file);
    expect(metadata).not.toHaveProperty('extra');
  });

  it('from a newer version is refused in plain words', async () => {
    const file = await withMetadata(plain, (m) => ({
      ...m,
      formatVersion: PAGED_FORMAT_VERSION + 1,
    }));
    await expect(readDocument(file)).rejects.toMatchObject({
      code: 'unsupported',
      message: expect.stringContaining('Update the app') as string,
    });
  });
});

describe('a hostile archive', () => {
  let document: Uint8Array<ArrayBuffer>;
  beforeAll(async () => {
    document = await writeDocument(withText);
  });
  /** Where each entry's record in the archive's list starts. */
  const records = (file: Uint8Array) => {
    const at: number[] = [];
    const bytes = Buffer.from(file);
    for (let i = 0; i < file.length - 4; i++) if (bytes.readUInt32LE(i) === 0x02014b50) at.push(i);
    return at;
  };

  it('without a picture, or not an archive at all, is refused', async () => {
    expect(await refuse(await changed(plain, (files) => delete files['canvas.png']))).toBe(
      'unreadable',
    );
    expect(await refuse(Uint8Array.of(0x50, 0x4b, 3, 4, 1))).toBe('unreadable');
    expect(await refuse(new Uint8Array(0))).toBe('unreadable');
  });

  it('is refused for a part that claims to unpack to hundreds of megabytes', async () => {
    // Enough bytes that the claim is possible, so only our own limit stops it.
    const rnd = p.random(5);
    const file = zipSync({ 'canvas.png': Uint8Array.from({ length: 400_000 }, () => rnd(200)) });
    const [record] = records(file);
    Buffer.from(file.buffer).writeUInt32LE(300 * 1024 * 1024, record! + 24);
    const before = process.memoryUsage().arrayBuffers;
    expect(await refuse(file)).toBe('tooLarge');
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(50_000_000);
  });

  it('opens without its colors when the metadata claims to be too long', async () => {
    const rnd = p.random(6);
    const file = await withMetadata(plain, (m) => {
      m['more'] = Array.from({ length: 5000 }, () => rnd(1e6));
    });
    expect((await readDocument(file)).metadata).not.toBeNull();
    const names = records(file).map((at) => Buffer.from(file).toString('latin1', at + 46, at + 59));
    Buffer.from(file.buffer).writeUInt32LE(
      5 * 1024 * 1024,
      records(file)[names.indexOf('document.json')]! + 24,
    );
    const opened = await readDocument(file);
    expect(opened.metadata).toBeNull();
    expect(opened.canvas.equals(p.rgba)).toBe(true);
  });

  it('is refused when a part is larger than it says', async () => {
    const file = zipSync({ 'canvas.png': new Uint8Array(5_000_000) });
    Buffer.from(file.buffer).writeUInt32LE(100, records(file)[0]! + 24);
    expect(await refuse(file)).toBe('unreadable');
  });

  it('is refused with the same part twice', async () => {
    const file = zipSync({
      'canvas.png': concatBytes(await encodePng(p.rgb)),
      'canvas.pnG': Uint8Array.of(1),
    });
    file.set(Buffer.from('canvas.png'), records(file)[1]! + 46);
    expect(await refuse(file)).toBe('unreadable');
  });

  it('is refused with a list of thousands of parts', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 5000 }, (_, i) => [`${i}`, new Uint8Array(0)]),
    );
    const file = await changed(plain, (files) => Object.assign(files, many));
    expect(await refuse(file)).toBe('unreadable');
  });

  it('never looks at parts with other names', async () => {
    const file = await changed(plain, (files) => (files['../../evil.sh'] = Uint8Array.of(1)));
    expect((await readDocument(file)).canvas.equals(p.rgba)).toBe(true);
  });

  it('cut short anywhere ends in a refusal', async () => {
    for (let length = 0; length < document.length; length += 97) {
      expect(await refuse(document.slice(0, length))).toBe('unreadable');
    }
  });
});

describe('text boxes that ask for more memory than a picture may', () => {
  const sized = (count: number, width: number, height: number) =>
    withMetadata(withText, (metadata) => {
      const [one] = metadata['textObjects'] as Record<string, unknown>[];
      metadata['textObjects'] = Array.from({ length: count }, (_, i) => ({
        ...one,
        id: `box ${i}`,
        frame: { x: 0, y: 0, width, height },
      }));
    });
  const flat = async (data: Uint8Array) => {
    const opened = await readDocument(data);
    expect(opened.textObjects).toEqual([]);
    expect(opened.canvas.equals(p.rgb), 'the finished picture, text drawn on').toBe(true);
    expect(opened.hasFlattenedText).toBe(true);
    expect(opened.metadata?.foreground).toEqual(plain.foreground);
  };

  it('64 boxes of 8192 by 4096 are flattened', async () => {
    await flat(await sized(64, 8192, 4096));
  });
  it('one box of 20000 by 20000 is flattened', async () => {
    await flat(await sized(1, 20_000, 20_000));
  });
  it('boxes are counted together, up to 16 megapixels on a small picture', async () => {
    const kept = await readDocument(await sized(4, 2048, 2048));
    expect(kept.textObjects).toHaveLength(4);
    expect(kept.hasFlattenedText).toBe(false);
    await flat(await sized(5, 2048, 2048));
  });
  it('says nothing about text that was never there or is in order', async () => {
    expect((await readDocument(await writeDocument(plain))).hasFlattenedText).toBe(false);
    expect((await readDocument(await writeDocument(withText))).hasFlattenedText).toBe(false);
    const none = await changed(plain, (files) => delete files['document.json']);
    expect((await readDocument(none)).hasFlattenedText).toBe(false);
  });
  it('says so when the text is dropped for any other reason', async () => {
    const lost = await changed(withText, (files) => delete files['base.png']);
    expect((await readDocument(lost)).hasFlattenedText).toBe(true);
  });
});

describe('the writer', () => {
  it("enforces the reader's limits", async () => {
    const boxes = Array.from({ length: 1025 }, (_, i) => box(`${i}`));
    expect(await p.failure(() => writeDocument({ ...withText, textObjects: boxes }))).toBe(
      'encodeFailed',
    );
    const long = { ...box('a'), runs: [{ text: 'x'.repeat(60_000), style: DEFAULT_TEXT_STYLE }] };
    const heavy = Array.from({ length: 80 }, (_, i) => ({ ...long, id: `${i}` }));
    expect(await p.failure(() => writeDocument({ ...withText, textObjects: heavy }))).toBe(
      'encodeFailed',
    );
  });

  it('keeps black where it was black', async () => {
    const dot = new Bitmap(2, 1, rgba8(0, 0, 0));
    const opened = await readDocument(await writeDocument({ ...plain, base: dot, rendered: dot }));
    expect(opened.canvas.equals(dot)).toBe(true);
  });
});

describe('A document of pages', () => {
  const pdf = { data: new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]), pageCount: 4 };
  const origin = (index: number) => ({
    source: 0,
    index,
    quarterTurns: 1,
    pageSize: { width: 200, height: 100 },
    renderScale: 2,
  });
  const second = new Bitmap(5, 3, rgba8(10, 20, 30));
  const secondBase = new Bitmap(5, 3, rgba8(1, 2, 3));
  const paged = {
    ...plain,
    pages: [
      {
        isEdited: true,
        origin: origin(2),
        rendered: p.rgba,
        width: p.WIDTH,
        height: p.HEIGHT,
        textObjects: [],
      },
      {
        isEdited: true,
        base: secondBase,
        rendered: second,
        width: 5,
        height: 3,
        textObjects: [{ ...box('t'), frame: { x: 0, y: 0, width: 4, height: 2 } }],
      },
      { isEdited: false, origin: origin(0), width: 400, height: 200, textObjects: [] },
    ],
    sources: [pdf],
  };

  it('keeps every page, its text, where it came from and the PDF, in that order', async () => {
    const bytes = await writeDocument(paged);
    const files: Files = unzipSync(bytes);
    expect(Object.keys(files).sort()).toEqual([
      'canvas.png',
      'document.json',
      'pages/2/base.png',
      'pages/2/canvas.png',
      'sources/0.pdf',
    ]);
    const opened = await readDocument(bytes);
    expect(opened.metadata?.formatVersion).toBe(PAGED_FORMAT_VERSION);
    expect(opened.canvas.equals(p.rgba)).toBe(true);
    expect(opened.sources).toEqual([pdf]);
    const [one, two, three] = opened.pages ?? [];
    expect(one?.origin).toEqual(origin(2));
    expect(one?.canvas?.equals(p.rgba)).toBe(true);
    expect(two?.canvas?.equals(secondBase)).toBe(true);
    expect(two?.textObjects.map(({ id }) => id)).toEqual(['t']);
    expect(three).toMatchObject({ canvas: null, isEdited: false, width: 400, height: 200 });
    expect(three?.origin).toEqual(origin(0));
  });

  it('keeps a first page that is as its PDF has it without its pixels', async () => {
    const dot = new Bitmap(1, 1);
    const first = { isEdited: false, origin: origin(1), width: 400, height: 200, textObjects: [] };
    const opened = await readDocument(
      await writeDocument({ ...paged, base: dot, rendered: dot, pages: [first, ...paged.pages] }),
    );
    expect(opened.pages?.[0]).toMatchObject({ canvas: null, width: 400, height: 200 });
    expect(opened.pages).toHaveLength(4);
  });

  it('opens at the page it was saved on', async () => {
    const files: Files = unzipSync(await writeDocument({ ...paged, shownIndex: 2 }));
    const meta = JSON.parse(new TextDecoder().decode(files['document.json'])) as {
      shownPage?: unknown;
    };
    expect(meta.shownPage).toBe(3);
    expect((await readDocument(zipSync(files))).shownIndex).toBe(2);
    const first = unzipSync(await writeDocument({ ...paged, shownIndex: 0 }));
    expect(new TextDecoder().decode(first['document.json'])).not.toContain('shownPage');
  });

  it('opens at the first page without it, or with one that makes no sense', async () => {
    const files: Files = unzipSync(await writeDocument({ ...paged, shownIndex: 1 }));
    const meta = JSON.parse(new TextDecoder().decode(files['document.json'])) as object;
    for (const shownPage of [undefined, 0, 1, 4, 99, -2, 1.5, '2', null]) {
      files['document.json'] = json({ ...meta, shownPage });
      const opened = await readDocument(zipSync(files));
      expect(opened.pages, String(shownPage)).toHaveLength(3);
      expect(opened.shownIndex, String(shownPage)).toBeUndefined();
    }
  });

  it('is still written as version 2 when it is one picture', async () => {
    const opened = await readDocument(await writeDocument({ ...plain, pages: [paged.pages[0]!] }));
    expect(opened.metadata?.formatVersion).toBe(DOCUMENT_FORMAT_VERSION);
    expect(opened.pages).toBeUndefined();
  });

  it('refuses a page that points at a page its PDF does not have', async () => {
    const bad = { ...paged, sources: [{ ...pdf, pageCount: 1 }] };
    await expect(readDocument(await writeDocument(bad))).rejects.toThrow(/not there/);
  });

  it('refuses a page whose picture is not the size it says', async () => {
    const files: Files = unzipSync(await writeDocument(paged));
    files['pages/2/canvas.png'] = concatBytes(await encodePng(new Bitmap(6, 3)));
    delete files['pages/2/base.png'];
    await expect(readDocument(zipSync(files))).rejects.toThrow(/not the size/);
  });

  it('refuses a document whose PDF is missing', async () => {
    const files: Files = unzipSync(await writeDocument(paged));
    delete files['sources/0.pdf'];
    await expect(readDocument(zipSync(files))).rejects.toThrow(/missing a PDF/);
  });

  it('opens a document of more pages than it will hold together only as far as it is safe', async () => {
    const files: Files = unzipSync(await writeDocument(paged));
    const meta = JSON.parse(new TextDecoder().decode(files['document.json'])) as {
      pages: { width: number; height: number; hasPixels: boolean }[];
    };
    meta.pages = Array.from({ length: 6 }, () => ({
      ...meta.pages[1]!,
      width: 5000,
      height: 5000,
    }));
    files['document.json'] = json(meta);
    await expect(readDocument(zipSync(files))).rejects.toThrow(/too large/);
  });

  it('opens a newer version only to say so', async () => {
    const files: Files = unzipSync(await writeDocument(paged));
    const meta = JSON.parse(new TextDecoder().decode(files['document.json'])) as object;
    files['document.json'] = json({ ...meta, formatVersion: 4 });
    await expect(readDocument(zipSync(files))).rejects.toThrow(/does not know/);
  });
});
