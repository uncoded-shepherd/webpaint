import type { Bitmap } from '@app/engine';
import { alphaOf, cropped } from '@app/engine';
import type { PDFContext, PDFObject } from 'pdf-lib';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFStream,
  ParseSpeeds,
} from 'pdf-lib';
import type { Bytes } from './bytes.ts';
import { ascii, concatBytes, deflate } from './bytes.ts';
import { CodecError } from './errors.ts';
import type { PaperLayout, PdfPaper } from './paper.ts';
import type { PdfCompression } from './pdfCompression.ts';
import { isStraight } from './pdfCompression.ts';
import {
  cappedAt,
  codePicture,
  codingEntries,
  dpiOf,
  shownOf,
  shrinkPictures,
} from './pdfShrink.ts';
import { layOnPaper } from './paper.ts';
import type { PdfSource } from './pdf.ts';
import { buildPlannedPdf } from './pdfPlan.ts';
import type { PdfPlan } from './pdfPlanTypes.ts';
import { isPdfPlan } from './pdfPlanTypes.ts';
import { PDF_RENDER_SCALE } from './pdf.ts';
import { MAXIMUM_PDF_PAGES } from './pdfGuard.ts';
import { filteredRows } from './png.ts';

// The edited page becomes one picture. Every other page keeps its own objects,
// byte for byte, so its text stays text.

const name = (text: string): PDFName => PDFName.of(text);

/** The picture and the page it goes on. */
export interface Sheet {
  readonly bitmap: Bitmap;
  readonly size: { readonly width: number; readonly height: number };
  /** Where on the page, if it does not fill it. */
  readonly box?: PaperLayout['box'];
}

export function onPaper(bitmap: Bitmap, paper: PdfPaper): Sheet {
  const { part, box } = layOnPaper(bitmap, paper);
  // What does not fit is left out of the file and not only out of sight.
  return { bitmap: cropped(bitmap, part)!, size: paper, box };
}

/** What was written, and what the panel that shows the size wants to know of it. */
export interface PdfWritten {
  readonly bytes: Uint8Array;
  /** The sharpest picture in the file, in dots per inch. */
  readonly highestDpi: number;
  /** Pictures on the other pages that were coded again. */
  readonly recoded: number;
  /** Pictures on the other pages that could not be read, and are as they were. */
  readonly leftAsIs: number;
  /** The edited page's picture as a reader will show it, when asked for. */
  readonly preview?: Bitmap;
}

export interface BuildOptions {
  /** Pages done of all of them, as the work goes on. */
  readonly report?: (done: number, total: number) => void;
  readonly wantsPreview?: boolean;
}

/** What the edited page's picture came out as. */
export interface Made {
  dpi: number;
  preview?: Bitmap;
  image?: PDFRef;
}

export async function buildPdf(
  bitmap: Bitmap,
  source?: PdfSource | PdfPlan,
  paper?: PdfPaper,
  compression?: PdfCompression,
  { report, wantsPreview = false }: BuildOptions = {},
): Promise<PdfWritten> {
  if (source && isPdfPlan(source)) {
    return buildPlannedPdf(bitmap, source, paper, compression, {
      ...(report ? { report } : {}),
      wantsPreview,
    });
  }
  let document: PDFDocument;
  const made: Made = { dpi: 0 };
  const picture: Picturing = { compression, wantsPreview, made };
  let others: PDFDict[] = [];
  if (source) {
    document = await load(source.data);
    const sheet = paper ? onPaper(bitmap, paper) : { bitmap, size: pageSize(bitmap, source) };
    const leaves = await replacePage(document, sheet, source, picture);
    others = leaves.filter((_, index) => index !== source.pageIndex).map(({ dict }) => dict);
  } else {
    document = await PDFDocument.create({ updateMetadata: false });
    // Opened again it is drawn at this scale, and has to come out at its own size. A
    // page under one point is not a page, so there a single pixel comes back as two.
    const points = (side: number): number => Math.max(1, side / PDF_RENDER_SCALE);
    const sheet = paper
      ? onPaper(bitmap, paper)
      : { bitmap, size: { width: points(bitmap.width), height: points(bitmap.height) } };
    const { ref, node } = document.addPage();
    const page = await picturePage(document.context, sheet, node.get(name('Parent')), picture);
    document.context.assign(ref, page);
  }
  const total = others.length + 1;
  report?.(1, total);
  const skip = new Set(made.image ? [made.image] : []);
  const count = await shrinkPictures(document.context, others, skip, compression, (done) =>
    report?.(done + 1, total),
  );
  dropUnreachable(document.context);
  const bytes = await document.save({ addDefaultPage: false, updateFieldAppearances: false });
  return {
    bytes,
    highestDpi: Math.max(made.dpi, count.highestDpi),
    recoded: count.recoded,
    leftAsIs: count.leftAsIs,
    ...(made.preview ? { preview: made.preview } : {}),
  };
}

/** How the edited page's picture is to be coded, and where to say what it came out as. */
export interface Picturing {
  readonly compression: PdfCompression | undefined;
  readonly wantsPreview: boolean;
  readonly made: Made;
}

export async function load(data: Uint8Array): Promise<PDFDocument> {
  const document = await PDFDocument.load(data, {
    updateMetadata: false,
    parseSpeed: ParseSpeeds.Fastest,
    // Asked about below, for an answer with a reason in it.
    ignoreEncryption: true,
  });
  if (document.isEncrypted) {
    throw new CodecError(
      'locked',
      'This PDF is protected against changes, so the page cannot be put back into it. Save it as a picture instead.',
    );
  }
  return document;
}

async function replacePage(
  document: PDFDocument,
  sheet: Sheet,
  source: PdfSource,
  picture: Picturing,
): Promise<Leaf[]> {
  const { context, catalog } = document;
  const leaves = pageLeaves(context, catalog.get(name('Pages')));
  const leaf = leaves[source.pageIndex];
  // The two libraries could read a damaged file differently. Better no file than
  // one with the wrong page replaced.
  if (!leaf || leaves.length !== source.pageCount) {
    throw new CodecError(
      'encodeFailed',
      'The page could not be put back into this PDF. Save it as a picture instead.',
    );
  }

  const page = await picturePage(context, sheet, leaf.parent, picture);
  const shared = leaves.filter(({ ref }) => ref && ref === leaf.ref).length > 1;
  if (leaf.ref && !shared) context.assign(leaf.ref, page);
  else leaf.kids.set(leaf.position, context.register(page));

  dropFields(context, catalog, leaf.ref, leaf.dict);
  // What is left in here can still spell out the words the picture now covers:
  // form values, and the spoken text of the page.
  catalog.delete(name('StructTreeRoot'));
  catalog.delete(name('MarkInfo'));
  // A signature or a usage lock on the old file does not hold for this one.
  catalog.delete(name('Perms'));
  return leaves;
}

function pageSize(bitmap: Bitmap, { pageSize: size, renderScale }: PdfSource) {
  const whole =
    bitmap.width === Math.max(1, Math.round(size.width * renderScale)) &&
    bitmap.height === Math.max(1, Math.round(size.height * renderScale));
  // Exactly the old size, not the one rounded to pixels. Cropped artwork makes a
  // smaller page, it is not stretched over the old one.
  return whole ? size : { width: bitmap.width / renderScale, height: bitmap.height / renderScale };
}

export async function picturePage(
  context: PDFContext,
  { bitmap, size, box = { x: 0, y: 0, ...size } }: Sheet,
  parent: PDFObject | undefined,
  picture: Picturing,
): Promise<PDFDict> {
  const { width, height } = size;
  const image = context.register(await pictureObject(context, bitmap, box.width, picture));
  picture.made.image = image;
  const contents = PDFRawStream.of(
    context.obj({}),
    ascii(`q ${box.width} 0 0 ${box.height} ${box.x} ${box.y} cm /Art Do Q\n`),
  );
  const page = context.obj({
    Type: 'Page',
    MediaBox: [0, 0, width, height],
    CropBox: [0, 0, width, height],
    Rotate: 0,
    Resources: { XObject: { Art: image } },
    Contents: context.register(contents),
  });
  if (parent) page.set(name('Parent'), parent);
  return page;
}

async function pictureObject(
  context: PDFContext,
  bitmap: Bitmap,
  drawnWidth: number,
  { compression, wantsPreview, made }: Picturing,
): Promise<PDFRawStream> {
  const dpi = dpiOf(bitmap.width, drawnWidth);
  made.dpi = dpi;
  if (compression && !isStraight(compression)) {
    const smaller = cappedAt(bitmap, dpi, compression.dpi);
    const coded = await codePicture(smaller, compression);
    const dict = codingEntries(context, coded);
    if (!smaller.isOpaque(smaller.bounds))
      dict.set(name('SMask'), await softMask(context, smaller));
    if (wantsPreview) made.preview = await shownOf(coded, smaller);
    return PDFRawStream.of(dict, coded.bytes);
  }
  if (wantsPreview) made.preview = bitmap;
  const { width, height } = bitmap;
  const picture = {
    Type: 'XObject',
    Subtype: 'Image',
    Width: width,
    Height: height,
    BitsPerComponent: 8,
    Filter: 'FlateDecode',
  };
  const dict = context.obj({
    ...picture,
    ColorSpace: 'DeviceRGB',
    // The same row filters as PNG.
    DecodeParms: { Predictor: 15, Colors: 3, BitsPerComponent: 8, Columns: width },
  });
  if (!bitmap.isOpaque(bitmap.bounds)) {
    const alpha = concatBytes(await deflate(alphaRows(bitmap)));
    dict.set(
      name('SMask'),
      context.register(
        PDFRawStream.of(context.obj({ ...picture, ColorSpace: 'DeviceGray' }), alpha),
      ),
    );
  }
  return PDFRawStream.of(dict, concatBytes(await deflate(filteredRows(bitmap, 3))));
}

async function softMask(context: PDFContext, bitmap: Bitmap): Promise<PDFRef> {
  const { width, height } = bitmap;
  const dict = context.obj({
    Type: 'XObject',
    Subtype: 'Image',
    Width: width,
    Height: height,
    BitsPerComponent: 8,
    Filter: 'FlateDecode',
    ColorSpace: 'DeviceGray',
  });
  return context.register(PDFRawStream.of(dict, concatBytes(await deflate(alphaRows(bitmap)))));
}

function* alphaRows({ words }: Bitmap): Generator<Bytes> {
  for (let at = 0; at < words.length; at += 65536) {
    yield Uint8Array.from(words.subarray(at, at + 65536), alphaOf);
  }
}

export interface Leaf {
  readonly ref: PDFRef | null;
  readonly dict: PDFDict;
  readonly kids: PDFArray;
  readonly position: number;
  readonly parent: PDFObject | undefined;
}

/** The pages in order. The tree may be looped or endless, so nodes are seen once and counted. */
export function pageLeaves(context: PDFContext, root: PDFObject | undefined): Leaf[] {
  const damaged = (): never => {
    throw new CodecError('encodeFailed', 'The pages of this PDF are damaged.');
  };
  const leaves: Leaf[] = [];
  const entered = new Set<PDFObject>();
  const stack: { node: PDFObject | undefined; leaf?: Omit<Leaf, 'dict' | 'ref'> }[] = [
    { node: root },
  ];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const { node, leaf } = next;
    const dict = context.lookup(node);
    if (!(dict instanceof PDFDict)) return damaged();
    const kids = dict.lookup(name('Kids'));
    if (dict.lookup(name('Type')) === name('Page') || !kids) {
      if (!leaf || leaves.length >= MAXIMUM_PDF_PAGES) return damaged();
      leaves.push({ ...leaf, dict, ref: node instanceof PDFRef ? node : null });
      continue;
    }
    if (!(kids instanceof PDFArray) || entered.has(dict)) return damaged();
    entered.add(dict);
    if (kids.size() + stack.length > 2 * MAXIMUM_PDF_PAGES) return damaged();
    for (let position = kids.size() - 1; position >= 0; position--) {
      stack.push({ node: kids.get(position), leaf: { kids, position, parent: node } });
    }
  }
  return leaves;
}

/** Take the replaced page's form fields out of the form: they hold what was typed into them. */
export function dropFields(
  context: PDFContext,
  catalog: PDFDict,
  pageRef: PDFRef | null,
  page: PDFDict,
): void {
  const form = catalog.lookup(name('AcroForm'));
  if (!(form instanceof PDFDict)) return;
  // A second copy of every value.
  form.delete(name('XFA'));
  form.delete(name('CO'));
  const annotations = page.lookup(name('Annots'));
  const gone = new Set<PDFObject | undefined>(
    annotations instanceof PDFArray ? annotations.asArray() : [],
  );

  const seen = new Set<PDFObject>();
  /** Whether the field, or anything under it, is still on some page. */
  const prune = (object: PDFObject, depth: number): boolean => {
    const field = context.lookup(object);
    if (gone.has(object) || !(field instanceof PDFDict) || depth > 100) return false;
    if (seen.has(field)) return false;
    seen.add(field);
    if (pageRef && field.get(name('P')) === pageRef) return false;
    const kids = field.lookup(name('Kids'));
    return kids instanceof PDFArray ? pruneAll(kids, depth + 1) : true;
  };
  const pruneAll = (list: PDFArray, depth: number): boolean => {
    for (let i = list.size() - 1; i >= 0; i--) {
      if (!prune(list.get(i), depth)) list.remove(i);
    }
    return list.size() > 0;
  };
  const top = form.lookup(name('Fields'));
  if (top instanceof PDFArray) pruneAll(top, 0);
}

/**
 * Delete every object nothing points to any more. The library would write them all,
 * and with them the text and pictures the reader thinks they covered up.
 */
export function dropUnreachable(context: PDFContext): void {
  const { Root, Info, ID } = context.trailerInfo;
  const reached = new Set<PDFObject>();
  const queue: (PDFObject | undefined)[] = [Root, Info, ID];
  while (queue.length > 0) {
    const object = queue.pop();
    if (!object || reached.has(object)) continue;
    reached.add(object);
    if (object instanceof PDFRef) queue.push(context.lookup(object));
    else if (object instanceof PDFDict) for (const v of object.values()) queue.push(v);
    else if (object instanceof PDFArray) for (const v of object.asArray()) queue.push(v);
    else if (object instanceof PDFStream) queue.push(object.dict);
  }
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!reached.has(ref)) context.delete(ref);
  }
}
