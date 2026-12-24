import type { PaintColour, Palette, PixelRect, PixelSize, TextObject, TextRun } from '@app/engine';
import {
  Bitmap,
  MAXIMUM_SWATCHES,
  isValidTextObject,
  isEmptyRect,
  intersectRects,
} from '@app/engine';
import { unzipSync, zipSync } from 'fflate';
import type { Bytes } from './bytes.ts';
import { concatBytes } from './bytes.ts';
import { CodecError } from './errors.ts';
import {
  MAXIMUM_FILE_BYTES,
  asCodecError,
  requireFileSize,
  unreadable,
  unsupported,
} from './limits.ts';
import { decodePng, encodePng } from './png.ts';
import { MAXIMUM_PDF_PAGES } from './pdfGuard.ts';
import type { PdfPlanSource } from './pdfPlanTypes.ts';

/** A picture of one page. Still written for every document that is one picture. */
export const DOCUMENT_FORMAT_VERSION = 2;
/** A document of pages, or one with the PDF it came from: only written when it is one. */
export const PAGED_FORMAT_VERSION = 3;
/** More pages than a person would draw on, and few enough to check one by one. */
export const MAXIMUM_DOCUMENT_PAGES = 1000;
/** The PDFs pages may come from in one document. */
export const MAXIMUM_DOCUMENT_SOURCES = 16;
/** All the pages with pixels together, as they are unpacked: four of the largest canvas. */
const MAXIMUM_DOCUMENT_PIXELS = 4 * Bitmap.maximumPixelCount;
/** All entries together, as they are unpacked. */
const MAXIMUM_UNPACKED_BYTES = 4 * MAXIMUM_FILE_BYTES;

/** Pages after the first are in folders of their own, numbered from 2. */
export const pageEntry = (number: number, part: 'canvas' | 'base'): string =>
  `pages/${number}/${part}.png`;
export const sourceEntry = (index: number): string => `sources/${index}.pdf`;
const PAGE_ENTRY = /^pages\/([1-9]\d{0,3})\/(canvas|base)\.png$/;
const SOURCE_ENTRY = /^sources\/(\d{1,2})\.pdf$/;

/** Where a page came from, so it can be written back as it was. */
export interface DocumentPageOrigin {
  readonly source: number;
  readonly index: number;
  readonly quarterTurns: number;
  /** In points, as shown. */
  readonly pageSize: PixelSize;
  /** Pixels a point it is drawn at. */
  readonly renderScale: number;
}

/** One page, as `document.json` describes it. */
export interface DocumentPageMetadata {
  readonly width: number;
  readonly height: number;
  /** Its pixels are in the file. Not for a page that is as it came out of its PDF. */
  readonly hasPixels: boolean;
  /** Drawn on: written as a picture, not copied from its PDF. */
  readonly isEdited: boolean;
  readonly origin?: DocumentPageOrigin;
  readonly textObjects?: readonly TextObject[];
}

/**
 * One page to write. The first page's pixels are the document's own: `canvas.png` and
 * `base.png`. A first page without pixels has a placeholder of a pixel there instead.
 */
export interface DocumentPage {
  readonly isEdited: boolean;
  readonly origin?: DocumentPageOrigin;
  /** Without pixels the page is drawn from its PDF again when it is shown. */
  readonly base?: Bitmap;
  readonly rendered?: Bitmap;
  readonly width: number;
  readonly height: number;
  readonly textObjects: readonly TextObject[];
}

export interface OpenedPage {
  /** `null`: draw it from its PDF. */
  readonly canvas: Bitmap | null;
  readonly textObjects: readonly TextObject[];
  readonly isEdited: boolean;
  readonly origin?: DocumentPageOrigin;
  readonly width: number;
  readonly height: number;
}

/** The files in the archive. Plain names, so any unzip tool can recover the artwork. */
export const DOCUMENT_ENTRIES = {
  /** The finished artwork, text drawn on. Always there. */
  canvas: 'canvas.png',
  /** The paint without the retained text. Only when there is text. */
  base: 'base.png',
  metadata: 'document.json',
} as const;

/** `document.json`, field for field. */
export interface DocumentMetadata {
  readonly formatVersion: number;
  readonly width: number;
  readonly height: number;
  readonly foreground: PaintColour;
  readonly background: PaintColour;
  readonly palette: Palette;
  readonly textObjects?: readonly TextObject[];
  /** Version 3: every page, the first one too. */
  readonly pages?: readonly DocumentPageMetadata[];
  readonly sources?: readonly { readonly pageCount: number }[];
  /**
   * Version 3: the page that was shown when it was saved, 1 being the first. Left out for
   * the first page. Older versions do not read it and open at the first page.
   */
  readonly shownPage?: number;
}

export interface DocumentContents {
  /** `engine.canvas`: the paint without its text. */
  readonly base: Bitmap;
  /** `engine.renderedCanvas()`. */
  readonly rendered: Bitmap;
  readonly foreground: PaintColour;
  readonly background: PaintColour;
  readonly palette: Palette;
  readonly textObjects: readonly TextObject[];
  /** Every page, the first being the one above. Left out for a document of one picture. */
  readonly pages?: readonly DocumentPage[];
  /** The PDFs pages came from, whole. */
  readonly sources?: readonly PdfPlanSource[];
  /** Of `pages`: the one shown, where the document opens again. */
  readonly shownIndex?: number;
}

export interface OpenedDocument {
  readonly canvas: Bitmap;
  readonly textObjects: readonly TextObject[];
  /** `null` when `document.json` was missing or damaged: the artwork still opens. */
  readonly metadata: DocumentMetadata | null;
  /** The file had text boxes, and they could not be trusted: they are pixels now. */
  readonly hasFlattenedText: boolean;
  /** A document of pages: every page, the first being the one above. */
  readonly pages?: readonly OpenedPage[];
  readonly sources?: readonly PdfPlanSource[];
  /** Of `pages`: the one to open at. Left out: the first. */
  readonly shownIndex?: number;
}

const MAXIMUM_TEXT_OBJECTS = 1024;
/**
 * Every box is drawn on the page's own thread, at opening and after each stroke.
 * Boxes that cover the picture a few times over are a day's work; a file whose
 * boxes cover it a hundred times is made to freeze the editor.
 */
const MAXIMUM_TEXT_COVER = 4;
/** A small picture may still carry a fair amount of text. */
const TEXT_AREA_FLOOR = 16 * 1024 * 1024;
const MAXIMUM_METADATA_BYTES = 4 * 1024 * 1024;
/**
 * We write three entries, and two for each further page, and the PDFs. Archivers may
 * add a few; a list of more is an attack.
 */
const MAXIMUM_ENTRIES = 64 + 2 * MAXIMUM_DOCUMENT_PAGES + MAXIMUM_DOCUMENT_SOURCES;
/** Earlier versions had no text. */
const TEXT_SINCE_VERSION = 2;

export async function writeDocument(contents: DocumentContents): Promise<Bytes> {
  const { base, rendered, foreground, background, palette, textObjects } = contents;
  const pages = contents.pages ?? [];
  const sources = contents.sources ?? [];
  const isPaged = pages.length > 1 || sources.length > 0;
  const shown = contents.shownIndex ?? 0;
  const isShownLater = Number.isInteger(shown) && shown > 0 && shown < pages.length;
  if (
    [textObjects, ...pages.map((page) => page.textObjects)].some(
      (list) => list.length > MAXIMUM_TEXT_OBJECTS,
    )
  ) {
    throw new CodecError('encodeFailed', 'There are too many text boxes to save.');
  }
  if (pages.length > MAXIMUM_DOCUMENT_PAGES || sources.length > MAXIMUM_DOCUMENT_SOURCES) {
    throw new CodecError('encodeFailed', 'There are too many pages to save as a project.');
  }
  const metadata: DocumentMetadata = {
    formatVersion: isPaged ? PAGED_FORMAT_VERSION : DOCUMENT_FORMAT_VERSION,
    width: rendered.width,
    height: rendered.height,
    foreground,
    background,
    palette,
    ...(textObjects.length > 0 && { textObjects }),
    ...(isPaged && {
      pages: pages.map((page, i) => ({
        width: page.rendered?.width ?? page.width,
        height: page.rendered?.height ?? page.height,
        hasPixels: page.rendered !== undefined,
        isEdited: page.isEdited,
        ...(page.origin && { origin: page.origin }),
        ...(i > 0 && page.textObjects.length > 0 && { textObjects: page.textObjects }),
      })),
      sources: sources.map(({ pageCount }) => ({ pageCount })),
      ...(isShownLater ? { shownPage: shown + 1 } : {}),
    }),
  };
  const json = new TextEncoder().encode(JSON.stringify(metadata, null, 2));
  // A file that would not open again with its text must not be written.
  if (json.length > MAXIMUM_METADATA_BYTES) {
    throw new CodecError('encodeFailed', 'There is too much text to save.');
  }
  const files: Record<string, Uint8Array> = {
    [DOCUMENT_ENTRIES.canvas]: concatBytes(await encodePng(rendered)),
    [DOCUMENT_ENTRIES.metadata]: json,
  };
  if (textObjects.length > 0) {
    files[DOCUMENT_ENTRIES.base] = concatBytes(await encodePng(base));
  }
  for (const [i, page] of isPaged ? pages.entries() : []) {
    if (i === 0 || !page.rendered) continue;
    files[pageEntry(i + 1, 'canvas')] = concatBytes(await encodePng(page.rendered));
    if (page.textObjects.length > 0 && page.base) {
      files[pageEntry(i + 1, 'base')] = concatBytes(await encodePng(page.base));
    }
  }
  for (const [i, { data }] of isPaged ? sources.entries() : []) files[sourceEntry(i)] = data;
  // Stored: the PNGs are compressed already.
  return zipSync(files, { level: 0 }) as Bytes;
}

/**
 * Read a document. The file is not trusted: entry sizes are capped before they
 * are inflated and every text object is checked. If the text cannot be trusted
 * the finished picture opens instead, never text on top of its own copy.
 */
export async function readDocument(data: Uint8Array): Promise<OpenedDocument> {
  requireFileSize(data.length);
  try {
    const files = unpack(data);
    const metadata = readMetadata(files[DOCUMENT_ENTRIES.metadata]);
    const finished = files[DOCUMENT_ENTRIES.canvas];
    if (!finished) throw unreadable('This document has no picture in it.');

    const first = readPage(
      finished,
      files[DOCUMENT_ENTRIES.base],
      metadata,
      metadata?.textObjects ?? [],
      () => declaresText(files[DOCUMENT_ENTRIES.metadata]),
    );
    const opened: OpenedDocument = { ...first, metadata };
    if (!metadata?.pages) return opened;
    const at = (metadata.shownPage ?? 1) - 1;
    const isShownLater = at > 0 && at < metadata.pages.length;
    return {
      ...opened,
      ...readPages(files, metadata, first),
      ...(isShownLater ? { shownIndex: at } : {}),
    };
  } catch (error) {
    throw asCodecError(error, 'This document is damaged.');
  }
}

/** One page: its text where that can be trusted, or else the finished picture. */
function readPage(
  finished: Uint8Array,
  base: Uint8Array | undefined,
  size: { readonly width: number; readonly height: number } | null,
  textObjects: readonly TextObject[],
  saysText: () => boolean,
): { canvas: Bitmap; textObjects: readonly TextObject[]; hasFlattenedText: boolean } {
  if (size && base && textObjects.length > 0) {
    const canvas = readBase(base, size);
    if (
      canvas &&
      textObjects.every(({ frame }) => overlaps(frame, canvas.bounds)) &&
      isAffordable(textObjects, canvas)
    ) {
      return { canvas, textObjects, hasFlattenedText: false };
    }
  }
  return {
    canvas: decodePng(finished),
    textObjects: [],
    hasFlattenedText: base !== undefined || saysText(),
  };
}

/** The other pages of a document of pages, and the PDFs they came from. */
function readPages(
  files: Record<string, Uint8Array | undefined>,
  metadata: DocumentMetadata,
  first: { canvas: Bitmap; textObjects: readonly TextObject[]; hasFlattenedText: boolean },
): Pick<OpenedDocument, 'pages' | 'sources' | 'hasFlattenedText'> {
  const sources = (metadata.sources ?? []).map(({ pageCount }, i) => {
    const data = files[sourceEntry(i)];
    if (!data) throw unreadable('This document is missing a PDF its pages come from.');
    return { data, pageCount };
  });
  const listed = metadata.pages ?? [];
  const pixels = listed.reduce(
    (sum, { width, height, hasPixels }) => sum + (hasPixels ? width * height : 0),
    0,
  );
  if (pixels > MAXIMUM_DOCUMENT_PIXELS) {
    throw new CodecError('tooLarge', 'The pages of this document are too large to open together.');
  }
  let hasFlattenedText = first.hasFlattenedText;
  const pages = listed.map((page, i): OpenedPage => {
    const { origin, isEdited, width, height } = page;
    if (
      origin &&
      !(origin.source < sources.length && origin.index < sources[origin.source]!.pageCount)
    ) {
      throw unreadable('A page of this document points at a page that is not there.');
    }
    const common = { isEdited, width, height, ...(origin && { origin }) };
    if (i === 0 && page.hasPixels) {
      return { ...common, canvas: first.canvas, textObjects: first.textObjects };
    }
    if (!page.hasPixels) {
      if (!origin) throw unreadable('A page of this document has no picture in it.');
      return { ...common, canvas: null, textObjects: [] };
    }
    const finished = files[pageEntry(i + 1, 'canvas')];
    if (!finished) throw unreadable('A page of this document has no picture in it.');
    const read = readPage(
      finished,
      files[pageEntry(i + 1, 'base')],
      page,
      page.textObjects ?? [],
      () => (page.textObjects?.length ?? 0) > 0,
    );
    if (read.canvas.width !== width || read.canvas.height !== height) {
      throw unreadable('A page of this document is not the size it says.');
    }
    hasFlattenedText ||= read.hasFlattenedText;
    return { ...common, canvas: read.canvas, textObjects: read.textObjects };
  });
  return { pages, sources, hasFlattenedText };
}

const overlaps = (a: PixelRect, b: PixelRect): boolean => !isEmptyRect(intersectRects(a, b));

function isAffordable(objects: readonly TextObject[], canvas: Bitmap): boolean {
  const area = objects.reduce((sum, { frame }) => sum + frame.width * frame.height, 0);
  return area <= Math.max(MAXIMUM_TEXT_COVER * canvas.width * canvas.height, TEXT_AREA_FLOOR);
}

/** Whether the file says it has text, however little of that can be believed. */
function declaresText(json: Uint8Array | undefined): boolean {
  if (!json || json.length > MAXIMUM_METADATA_BYTES) return false;
  try {
    const found = fields(JSON.parse(new TextDecoder().decode(json)))['textObjects'];
    return Array.isArray(found) && found.length > 0;
  } catch {
    return false;
  }
}

function readBase(
  png: Uint8Array,
  metadata: { readonly width: number; readonly height: number },
): Bitmap | null {
  try {
    const canvas = decodePng(png);
    return canvas.width === metadata.width && canvas.height === metadata.height ? canvas : null;
  } catch {
    return null;
  }
}

function unpack(data: Uint8Array): Record<string, Uint8Array | undefined> {
  const known: readonly string[] = Object.values(DOCUMENT_ENTRIES);
  const seen = new Set<string>();
  let entries = 0;
  let unpacked = 0;
  return unzipSync(data, {
    // Runs on each entry's stated sizes, before anything is unpacked. What comes
    // out can never be larger than the stated size: the buffer is made to fit it.
    filter({ name, originalSize }) {
      if (++entries > MAXIMUM_ENTRIES) throw unreadable('This document has too many parts.');
      if (!known.includes(name) && !PAGE_ENTRY.test(name) && !SOURCE_ENTRY.test(name)) return false;
      // Two entries of one name can show one program one picture and us another.
      if (seen.has(name)) throw unreadable('This document has the same part twice.');
      seen.add(name);
      if (name === DOCUMENT_ENTRIES.metadata) return originalSize <= MAXIMUM_METADATA_BYTES;
      unpacked += originalSize;
      if (originalSize > MAXIMUM_FILE_BYTES || unpacked > MAXIMUM_UNPACKED_BYTES) {
        throw new CodecError('tooLarge', 'The picture in this document is too large to open.');
      }
      return true;
    },
  });
}

// document.json is checked field by field and rebuilt from the checked fields, so
// nothing else in it gets any further.

type Fields = Readonly<Record<string, unknown>>;

class BadField extends Error {}

const fail = (): never => {
  throw new BadField();
};
const fields = (value: unknown): Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : fail();
const list = (value: unknown, maximum: number): readonly unknown[] =>
  Array.isArray(value) && value.length <= maximum ? value : fail();
const number = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fail();
const text = (value: unknown): string => (typeof value === 'string' ? value : fail());
const flag = (value: unknown): boolean => (typeof value === 'boolean' ? value : fail());

const isAbsent = (value: unknown): boolean => value === undefined || value === null;

function unit(value: unknown): number {
  const n = number(value);
  return n >= 0 && n <= 1 ? n : fail();
}

function colour(value: unknown): PaintColour {
  const { red, green, blue, alpha } = fields(value);
  return { red: unit(red), green: unit(green), blue: unit(blue), alpha: unit(alpha) };
}

function run(value: unknown): TextRun {
  const { text: letters, style } = fields(value);
  const s = fields(style);
  const alignment = text(s['alignment']);
  if (alignment !== 'left' && alignment !== 'centre' && alignment !== 'right') return fail();
  return {
    text: text(letters),
    style: {
      fontName: text(s['fontName']),
      pointSize: number(s['pointSize']),
      colour: colour(s['colour']),
      alignment,
      isBold: flag(s['isBold']),
      isItalic: flag(s['isItalic']),
      isUnderlined: flag(s['isUnderlined']),
      ...(!isAbsent(s['haloColour']) && { haloColour: colour(s['haloColour']) }),
      haloWidth: number(s['haloWidth']),
    },
  };
}

function textObject(value: unknown): TextObject {
  const { id, frame, runs } = fields(value);
  const { x, y, width, height } = fields(frame);
  const object: TextObject = {
    id: text(id),
    frame: { x: number(x), y: number(y), width: number(width), height: number(height) },
    runs: list(runs, 65536).map(run),
  };
  return object.id !== '' && object.id.length <= 256 && isValidTextObject(object) ? object : fail();
}

function textObjectsIn(value: unknown): readonly TextObject[] {
  try {
    const objects = list(value, MAXIMUM_TEXT_OBJECTS).map(textObject);
    return new Set(objects.map(({ id }) => id)).size === objects.length ? objects : [];
  } catch {
    // One bad box spoils them all: the finished picture has every one of them drawn on.
    return [];
  }
}

function readMetadata(json: Uint8Array | undefined): DocumentMetadata | null {
  if (!json || json.length > MAXIMUM_METADATA_BYTES) return null;
  let root: Fields;
  let formatVersion: number;
  try {
    root = fields(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json)));
    formatVersion = number(root['formatVersion']);
  } catch {
    return null;
  }
  // Not damage. Opening it anyway would lose what the newer version added, at the next save.
  if (
    formatVersion !== 1 &&
    formatVersion !== DOCUMENT_FORMAT_VERSION &&
    formatVersion !== PAGED_FORMAT_VERSION
  ) {
    throw unsupported(
      'This document was made by a version of the app that this one does not know. Update the app to open it.',
    );
  }
  try {
    const { swatches } = fields(root['palette']);
    const objects =
      formatVersion >= TEXT_SINCE_VERSION && !isAbsent(root['textObjects'])
        ? textObjectsIn(root['textObjects'])
        : [];
    return {
      formatVersion,
      width: number(root['width']),
      height: number(root['height']),
      foreground: colour(root['foreground']),
      background: colour(root['background']),
      palette: { swatches: list(swatches, MAXIMUM_SWATCHES).map(colour) },
      ...(objects.length > 0 && { textObjects: objects }),
      ...(formatVersion === PAGED_FORMAT_VERSION && pagesIn(root)),
      ...(formatVersion === PAGED_FORMAT_VERSION && shownPageIn(root)),
    };
  } catch {
    return null;
  }
}

const whole = (value: unknown, maximum: number): number => {
  const n = number(value);
  return Number.isInteger(n) && n >= 0 && n <= maximum ? n : fail();
};

function pagesIn(root: Fields): Pick<DocumentMetadata, 'pages' | 'sources'> {
  const sources = list(root['sources'], MAXIMUM_DOCUMENT_SOURCES).map((value) => ({
    pageCount: whole(fields(value)['pageCount'], MAXIMUM_PDF_PAGES),
  }));
  const pages = list(root['pages'], MAXIMUM_DOCUMENT_PAGES).map((value): DocumentPageMetadata => {
    const page = fields(value);
    const width = whole(page['width'], Bitmap.maximumPixelCount);
    const height = whole(page['height'], Bitmap.maximumPixelCount);
    if (!Bitmap.isSizeSupported(width, height)) fail();
    const origin = isAbsent(page['origin']) ? undefined : originIn(page['origin']);
    const objects = isAbsent(page['textObjects']) ? [] : textObjectsIn(page['textObjects']);
    return {
      width,
      height,
      hasPixels: flag(page['hasPixels']),
      isEdited: flag(page['isEdited']),
      ...(origin && { origin }),
      ...(objects.length > 0 && { textObjects: objects }),
    };
  });
  return pages.length > 0 ? { pages, sources } : fail();
}

/** Only where to open: a value that makes no sense opens at the first page. */
function shownPageIn(root: Fields): Pick<DocumentMetadata, 'shownPage'> {
  const value = root['shownPage'];
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 1 &&
    value <= MAXIMUM_DOCUMENT_PAGES
    ? { shownPage: value }
    : {};
}

function originIn(value: unknown): DocumentPageOrigin {
  const { source, index, quarterTurns, pageSize, renderScale } = fields(value);
  const { width, height } = fields(pageSize);
  const size = { width: number(width), height: number(height) };
  const scale = number(renderScale);
  if (!(size.width >= 1 && size.height >= 1 && scale > 0 && scale <= 16)) fail();
  return {
    source: whole(source, MAXIMUM_DOCUMENT_SOURCES - 1),
    index: whole(index, MAXIMUM_PDF_PAGES - 1),
    quarterTurns: whole(quarterTurns, 3),
    pageSize: size,
    renderScale: scale,
  };
}
