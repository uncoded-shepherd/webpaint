import { inflateSync } from 'node:zlib';
import { Bitmap, rgba8 } from '@app/engine';
import type { PDFDict } from 'pdf-lib';
import { PDFArray, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFString } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { measurePdf, writePdf } from '../src/pdf.ts';
import type { PdfPlan, PlannedPage } from '../src/pdfPlanTypes.ts';
import { planSummary } from '../src/pdfPlanTypes.ts';

const name = (text: string) => PDFName.of(text);
const RED = rgba8(255, 0, 0, 255);

/**
 * Three pages: A (200 x 100) and B (300 x 150, under a node that gives it its size and
 * a quarter turn), then C (100 x 100). An outline entry and a form field are on B.
 */
async function three(): Promise<{ data: Uint8Array; marks: readonly string[] }> {
  const document = await PDFDocument.create({ updateMetadata: false });
  const { context } = document;
  const marks = ['(page-A) Tj', '(page-B) Tj', '(page-C) Tj'];
  const stream = (text: string) => context.register(context.stream(`BT ${text} ET`));
  const root = context.nextRef();
  const middle = context.nextRef();
  const [a, b, c] = [context.nextRef(), context.nextRef(), context.nextRef()];
  context.assign(
    a,
    context.obj({
      Type: 'Page',
      Parent: root,
      MediaBox: [0, 0, 200, 100],
      Contents: stream(marks[0]!),
    }),
  );
  const widget = context.register(
    context.obj({
      Type: 'Annot',
      Subtype: 'Widget',
      FT: 'Tx',
      T: PDFString.of('name'),
      V: PDFString.of('secret value'),
      P: b,
      Rect: [0, 0, 10, 10],
    }),
  );
  context.assign(
    b,
    context.obj({ Type: 'Page', Parent: middle, Contents: stream(marks[1]!), Annots: [widget] }),
  );
  context.assign(
    middle,
    context.obj({
      Type: 'Pages',
      Parent: root,
      Kids: [b],
      Count: 1,
      MediaBox: [0, 0, 300, 150],
      Rotate: 90,
    }),
  );
  context.assign(
    c,
    context.obj({
      Type: 'Page',
      Parent: root,
      MediaBox: [0, 0, 100, 100],
      Contents: stream(marks[2]!),
    }),
  );
  context.assign(root, context.obj({ Type: 'Pages', Kids: [a, middle, c], Count: 3 }));
  const outline = context.register(
    context.obj({ Title: PDFString.of('To B'), Dest: [b, name('Fit')] }),
  );
  const catalog = document.catalog;
  catalog.set(name('Pages'), root);
  catalog.set(name('Outlines'), context.obj({ Type: 'Outlines', First: outline, Last: outline }));
  catalog.set(name('AcroForm'), context.obj({ Fields: [widget] }));
  return { data: await document.save({ useObjectStreams: false, addDefaultPage: false }), marks };
}

/** The text of every stream, unpacked where it is packed. */
function streamsOf(bytes: Uint8Array): string {
  const text = Buffer.from(bytes).toString('latin1');
  const all = [text];
  for (const [, body] of text.matchAll(/stream\r?\n([\s\S]*?)endstream/g)) {
    try {
      all.push(inflateSync(Buffer.from(body!, 'latin1')).toString('latin1'));
    } catch {
      // Not packed.
    }
  }
  return all.join('\n');
}

async function pagesOf(bytes: Uint8Array) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  return {
    document,
    pages: document.getPages().map((page) => {
      const contents = page.node.lookup(name('Contents'));
      const raw =
        contents instanceof PDFRawStream ? Buffer.from(contents.contents).toString('latin1') : '';
      return { ...page.getSize(), rotation: page.getRotation().angle, raw };
    }),
  };
}

const copy = (index: number, quarterTurns = 0, source = 0): PlannedPage => ({
  kind: 'copy',
  source,
  index,
  quarterTurns,
});

describe('A document of pages is written as planned', () => {
  it('copies pages in a new order byte for byte, turns one, and replaces one with its picture', async () => {
    const { data, marks } = await three();
    const picture = new Bitmap(400, 200, RED);
    const plan: PdfPlan = {
      isPlan: true,
      sources: [{ data, pageCount: 3 }],
      pages: [
        copy(2, 1),
        { kind: 'picture', size: { width: 200, height: 100 }, replaces: { source: 0, index: 0 } },
        copy(1),
      ],
    };
    expect(planSummary(plan)).toEqual({ copied: 2, pictures: 1 });
    const bytes = await writePdf(picture, plan);
    const { pages } = await pagesOf(bytes);
    expect(pages.map(({ width, height }) => [width, height])).toEqual([
      [100, 100],
      [200, 100],
      // It takes its size and turn from the node it was under.
      [300, 150],
    ]);
    expect(pages.map(({ rotation }) => rotation)).toEqual([90, 0, 90]);
    expect(pages[0]!.raw).toBe(`BT ${marks[2]} ET`);
    expect(pages[2]!.raw).toBe(`BT ${marks[1]} ET`);
    expect(streamsOf(bytes)).not.toContain('page-A');
    // The outline still points at B, which is still there.
    expect(streamsOf(bytes)).toContain('To B');
  });

  it('takes a deleted page out of the outline and the form, and leaves nothing of it', async () => {
    const { data } = await three();
    const plan: PdfPlan = {
      isPlan: true,
      sources: [{ data, pageCount: 3 }],
      pages: [copy(0), copy(2)],
    };
    const bytes = await writePdf(new Bitmap(1, 1, RED), plan);
    const { document, pages } = await pagesOf(bytes);
    expect(pages).toHaveLength(2);
    const text = streamsOf(bytes);
    expect(text).not.toContain('page-B');
    expect(text).not.toContain('secret value');
    const form = document.catalog.lookup(name('AcroForm')) as PDFDict | undefined;
    const fields = form?.lookup(name('Fields'));
    expect(fields instanceof PDFArray ? fields.size() : 0).toBe(0);
    const outlines = document.catalog.lookup(name('Outlines')) as PDFDict;
    const first = outlines.lookup(name('First')) as PDFDict;
    const dest = first.lookup(name('Dest')) as PDFArray;
    expect(dest.get(0) instanceof PDFRef, 'the entry points at nothing now').toBe(false);
  });

  it('duplicates a page without its fields, and lends pages from a second file', async () => {
    const { data, marks } = await three();
    const other = await PDFDocument.create({ updateMetadata: false });
    other.addPage([500, 400]).drawText('lent');
    const otherBytes = await other.save();
    const plan: PdfPlan = {
      isPlan: true,
      sources: [
        { data, pageCount: 3 },
        { data: otherBytes, pageCount: 1 },
      ],
      pages: [copy(1), copy(1), copy(0, 0, 1), copy(0, 2, 1)],
    };
    const { pages, document } = await pagesOf(await writePdf(new Bitmap(1, 1, RED), plan));
    expect(pages.map(({ width, height }) => [width, height])).toEqual([
      [300, 150],
      [300, 150],
      [500, 400],
      [500, 400],
    ]);
    expect(pages[1]!.raw).toBe(`BT ${marks[1]} ET`);
    expect(pages.map(({ rotation }) => rotation)).toEqual([90, 90, 0, 180]);
    const annots = document.getPages().map((page) => page.node.lookup(name('Annots')));
    expect(annots[0], 'the first keeps its field').toBeDefined();
    expect(annots[1], 'the copy has none').toBeUndefined();
  });

  it('writes pictures alone as a new file, each page at its own size', async () => {
    const plan: PdfPlan = {
      isPlan: true,
      sources: [],
      pages: [
        { kind: 'picture', size: { width: 50, height: 25 } },
        { kind: 'picture', size: { width: 30, height: 60 }, bitmap: new Bitmap(60, 120, RED) },
      ],
    };
    const { pages } = await pagesOf(await writePdf(new Bitmap(100, 50, RED), plan));
    expect(pages.map(({ width, height }) => [width, height])).toEqual([
      [50, 25],
      [30, 60],
    ]);
  });

  it('measures exactly what it writes', async () => {
    const { data } = await three();
    const plan: PdfPlan = {
      isPlan: true,
      sources: [{ data, pageCount: 3 }],
      pages: [copy(1), { kind: 'picture', size: { width: 200, height: 100 } }, copy(2, 3)],
    };
    const picture = new Bitmap(400, 200, RED);
    const measured = await measurePdf(picture, plan, undefined, undefined);
    expect(measured.size).toBe((await writePdf(picture, plan)).length);
  });

  it('refuses a plan the file does not agree with', async () => {
    const { data } = await three();
    const plan: PdfPlan = { isPlan: true, sources: [{ data, pageCount: 4 }], pages: [copy(0)] };
    await expect(writePdf(new Bitmap(1, 1, RED), plan)).rejects.toThrow(/could not be put back/);
  });

  it('turns a page that is turned already the right way round', async () => {
    const { data } = await three();
    const plan: PdfPlan = { isPlan: true, sources: [{ data, pageCount: 3 }], pages: [copy(1, 3)] };
    const { pages } = await pagesOf(await writePdf(new Bitmap(1, 1, RED), plan));
    expect(pages[0]!.rotation).toBe(0);
  });
});
