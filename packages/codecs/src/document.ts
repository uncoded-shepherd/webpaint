import type { Bitmap, PaintColour, Palette, PixelRect, TextObject, TextRun } from '@app/engine';
import { MAXIMUM_SWATCHES, isValidTextObject, isEmptyRect, intersectRects } from '@app/engine';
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

export const DOCUMENT_FORMAT_VERSION = 2;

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
}

export interface OpenedDocument {
  readonly canvas: Bitmap;
  readonly textObjects: readonly TextObject[];
  /** `null` when `document.json` was missing or damaged: the artwork still opens. */
  readonly metadata: DocumentMetadata | null;
  /** The file had text boxes, and they could not be trusted: they are pixels now. */
  readonly hasFlattenedText: boolean;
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
/** We write three entries. Archivers may add a few; a list of thousands is an attack. */
const MAXIMUM_ENTRIES = 64;
/** Earlier versions had no text. */
const TEXT_SINCE_VERSION = 2;

export async function writeDocument(contents: DocumentContents): Promise<Bytes> {
  const { base, rendered, foreground, background, palette, textObjects } = contents;
  if (textObjects.length > MAXIMUM_TEXT_OBJECTS) {
    throw new CodecError('encodeFailed', 'There are too many text boxes to save.');
  }
  const metadata: DocumentMetadata = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    width: rendered.width,
    height: rendered.height,
    foreground,
    background,
    palette,
    ...(textObjects.length > 0 && { textObjects }),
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

    const base = files[DOCUMENT_ENTRIES.base];
    const textObjects = metadata?.textObjects ?? [];
    if (metadata && base && textObjects.length > 0) {
      const canvas = readBase(base, metadata);
      if (
        canvas &&
        textObjects.every(({ frame }) => overlaps(frame, canvas.bounds)) &&
        isAffordable(textObjects, canvas)
      ) {
        return { canvas, textObjects, metadata, hasFlattenedText: false };
      }
    }
    return {
      canvas: decodePng(finished),
      textObjects: [],
      metadata,
      hasFlattenedText: base !== undefined || declaresText(files[DOCUMENT_ENTRIES.metadata]),
    };
  } catch (error) {
    throw asCodecError(error, 'This document is damaged.');
  }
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

function readBase(png: Uint8Array, metadata: DocumentMetadata): Bitmap | null {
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
  return unzipSync(data, {
    // Runs on each entry's stated sizes, before anything is unpacked. What comes
    // out can never be larger than the stated size: the buffer is made to fit it.
    filter({ name, originalSize }) {
      if (++entries > MAXIMUM_ENTRIES) throw unreadable('This document has too many parts.');
      if (!known.includes(name)) return false;
      // Two entries of one name can show one program one picture and us another.
      if (seen.has(name)) throw unreadable('This document has the same part twice.');
      seen.add(name);
      if (name === DOCUMENT_ENTRIES.metadata) return originalSize <= MAXIMUM_METADATA_BYTES;
      if (originalSize > MAXIMUM_FILE_BYTES) {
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
  if (formatVersion !== 1 && formatVersion !== DOCUMENT_FORMAT_VERSION) {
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
    };
  } catch {
    return null;
  }
}
