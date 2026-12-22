import type { PaintColour } from '../colour/paintColour.ts';
import { COLOUR_BLACK, COLOUR_WHITE, coloursEqual } from '../colour/paintColour.ts';
import { Bitmap } from '../pixels/bitmap.ts';
import type { PixelRect } from '../pixels/geometry.ts';
import { rectsEqual } from '../pixels/geometry.ts';

/** `centre` is the reference's spelling and is what `document.json` holds. */
export type TextAlignment = 'left' | 'centre' | 'right';

/** Field names and meanings are those of `document.json`. */
export interface TextStyle {
  readonly fontName: string;
  readonly pointSize: number;
  /** A colour with alpha 0 cuts the letters out of the picture. */
  readonly colour: PaintColour;
  readonly alignment: TextAlignment;
  readonly isBold: boolean;
  readonly isItalic: boolean;
  readonly isUnderlined: boolean;
  /** The rim round the letters; absent for none. */
  readonly haloColour?: PaintColour;
  /** Rim width as a fraction of the point size. */
  readonly haloWidth: number;
}

export interface TextRun {
  readonly text: string;
  readonly style: TextStyle;
}

export interface TextObject {
  /** Stable for the life of the object, across undo and save. */
  readonly id: string;
  readonly frame: PixelRect;
  readonly runs: readonly TextRun[];
}

/** What a rasterizer hands back for one text box, all the size of the box. */
export interface TextRaster {
  /** Rims and letters, premultiplied, on clear. */
  readonly ink: Bitmap;
  /** Coverage (0-255) to cut out of the picture after the ink; absent for none. */
  readonly cut?: Uint8Array;
}

/**
 * Draws styled runs. Injected, because the engine has no fonts: the app gives it
 * one built on the canvas, tests give it a deterministic fake. It must use the
 * same layout the editor shows, and clip to the box.
 */
export interface TextRasterizer {
  rasterize(runs: readonly TextRun[], width: number, height: number): TextRaster;
  /** Size the runs need when wrapped at `maxWidth`. */
  measure(runs: readonly TextRun[], maxWidth: number): { width: number; height: number };
}

export const DEFAULT_TEXT_STYLE: TextStyle = Object.freeze({
  fontName: 'Inter',
  pointSize: 36,
  colour: COLOUR_BLACK,
  alignment: 'left',
  isBold: false,
  isItalic: false,
  isUnderlined: false,
  // On by default: text over a screenshot without a rim is the defect.
  haloColour: COLOUR_WHITE,
  haloWidth: 0.08,
});

export const MINIMUM_POINT_SIZE = 6;
export const MAXIMUM_POINT_SIZE = 4096;
export const MAXIMUM_TEXT_BYTES = 64 * 1024;

export function utf8Length(text: string): number {
  let bytes = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

const inUnit = (v: number): boolean => v >= 0 && v <= 1;
const isColour = (c: PaintColour): boolean => [c.red, c.green, c.blue, c.alpha].every(inUnit);

export function isValidTextStyle(style: TextStyle): boolean {
  return (
    style.pointSize >= MINIMUM_POINT_SIZE &&
    style.pointSize <= MAXIMUM_POINT_SIZE &&
    isColour(style.colour) &&
    style.fontName !== '' &&
    utf8Length(style.fontName) <= 256 &&
    inUnit(style.haloWidth) &&
    (style.haloColour === undefined || isColour(style.haloColour))
  );
}

/** Checked on every object that enters the engine, including from a file. */
export function isValidTextObject({ frame, runs }: TextObject): boolean {
  const limit = Bitmap.maximumDimension;
  return (
    [frame.x, frame.y, frame.width, frame.height].every(Number.isInteger) &&
    frame.width > 0 &&
    frame.height > 0 &&
    frame.x >= 0 &&
    frame.y >= 0 &&
    frame.x + frame.width <= limit &&
    frame.y + frame.height <= limit &&
    // Each box is drawn as a picture of its own, so it has to be one that can exist.
    Bitmap.isSizeSupported(frame.width, frame.height) &&
    runs.length > 0 &&
    runs.length <= 64 * 1024 &&
    runs.every((run) => run.text !== '' && isValidTextStyle(run.style)) &&
    runs.reduce((total, run) => total + utf8Length(run.text), 0) <= MAXIMUM_TEXT_BYTES
  );
}

export function textStylesEqual(a: TextStyle, b: TextStyle): boolean {
  return (
    a.fontName === b.fontName &&
    a.pointSize === b.pointSize &&
    a.alignment === b.alignment &&
    a.isBold === b.isBold &&
    a.isItalic === b.isItalic &&
    a.isUnderlined === b.isUnderlined &&
    a.haloWidth === b.haloWidth &&
    coloursEqual(a.colour, b.colour) &&
    (a.haloColour && b.haloColour
      ? coloursEqual(a.haloColour, b.haloColour)
      : a.haloColour === b.haloColour)
  );
}

export function textObjectsEqual(a: readonly TextObject[], b: readonly TextObject[]): boolean {
  return (
    a === b ||
    (a.length === b.length &&
      a.every((object, i) => {
        const other = b[i]!;
        return (
          object === other ||
          (object.id === other.id &&
            rectsEqual(object.frame, other.frame) &&
            object.runs.length === other.runs.length &&
            object.runs.every(
              (run, j) =>
                run.text === other.runs[j]!.text &&
                textStylesEqual(run.style, other.runs[j]!.style),
            ))
        );
      }))
  );
}
