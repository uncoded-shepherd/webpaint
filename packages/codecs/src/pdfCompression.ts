// How a PDF can be written smaller, and the search for the best-looking way under a
// size. Plain data and arithmetic, so that it runs anywhere and is tested in Node.

/** Lossless keeps every pixel; the others are JPEG steps. */
export type PictureCoding = 'lossless' | 'best' | 'good' | 'small' | 'smallest';
/** Black and white is one bit a pixel, always lossless. */
export type PdfColour = 'colour' | 'gray' | 'bw';

export interface PdfCompression {
  readonly pictures: PictureCoding;
  /** The most dots per inch a picture keeps. `null` keeps every pixel it has. */
  readonly dpi: number | null;
  readonly colour: PdfColour;
}

/** As every PDF was written before there was a choice. */
export const STRAIGHT: PdfCompression = { pictures: 'lossless', dpi: null, colour: 'colour' };

export const PICTURE_CODINGS: readonly PictureCoding[] = [
  'lossless',
  'best',
  'good',
  'small',
  'smallest',
];
export const JPEG_QUALITY: Readonly<Record<Exclude<PictureCoding, 'lossless'>, number>> = {
  best: 0.92,
  good: 0.8,
  small: 0.6,
  smallest: 0.4,
};
/** The caps on offer, below "keep". */
export const PDF_DPIS: readonly number[] = [200, 150, 100];
export const PDF_COLOURS: readonly PdfColour[] = ['colour', 'gray', 'bw'];

/** Darker than this is black in black and white: blue and red ink stay, pale shading goes. */
export const BW_THRESHOLD = 160;

export const isStraight = (choice: PdfCompression | undefined): boolean =>
  !choice || (choice.pictures === 'lossless' && choice.dpi === null && choice.colour === 'colour');

/**
 * The same choice in the one form that writes it. A cap at or above the sharpest
 * picture changes nothing, and black and white has no JPEG step.
 */
export function normalised(choice: PdfCompression, highestDpi: number): PdfCompression {
  const dpi = choice.dpi !== null && choice.dpi < highestDpi - 0.5 ? choice.dpi : null;
  const pictures = choice.colour === 'bw' ? 'lossless' : choice.pictures;
  return { pictures, dpi, colour: choice.colour };
}

export const choiceKey = ({ pictures, dpi, colour }: PdfCompression): string =>
  `${pictures}/${dpi ?? 'keep'}/${colour}`;

/**
 * The order "Fit under a size" tries, best-looking first: the resolution of scans
 * comes down first, then the JPEG step, then the color. Each step is no better than
 * the one before in any way, so the first that fits is the best that fits.
 */
export const FIT_LADDER: readonly PdfCompression[] = [
  STRAIGHT,
  { pictures: 'best', dpi: null, colour: 'colour' },
  { pictures: 'best', dpi: 200, colour: 'colour' },
  { pictures: 'best', dpi: 150, colour: 'colour' },
  { pictures: 'good', dpi: 150, colour: 'colour' },
  { pictures: 'small', dpi: 150, colour: 'colour' },
  { pictures: 'smallest', dpi: 150, colour: 'colour' },
  { pictures: 'smallest', dpi: 150, colour: 'gray' },
  { pictures: 'lossless', dpi: 150, colour: 'bw' },
  { pictures: 'lossless', dpi: 100, colour: 'bw' },
];

/** For the order: higher looks better. Black and white has no JPEG step to compare. */
export const looks = {
  pictures: (choice: PdfCompression): number | null =>
    choice.colour === 'bw'
      ? null
      : PICTURE_CODINGS.length - PICTURE_CODINGS.indexOf(choice.pictures),
  dpi: (choice: PdfCompression): number => choice.dpi ?? Infinity,
  colour: (choice: PdfCompression): number =>
    PDF_COLOURS.length - PDF_COLOURS.indexOf(choice.colour),
};

export interface Fit<T> {
  /** The first step that came out at or under the target, or `null`. */
  readonly found: { readonly choice: T; readonly size: number } | null;
  /** The smallest of all that were tried. */
  readonly smallest: { readonly choice: T; readonly size: number };
}

/**
 * Walk the ladder from the best-looking step and stop at the first at or under the
 * target. The sizes are measured, not guessed, and need not shrink step by step (a
 * JPEG of line art can be larger than the lossless page), so no step is skipped.
 */
export async function fitUnder<T>(
  target: number,
  ladder: readonly T[],
  measure: (choice: T, step: number) => Promise<number>,
): Promise<Fit<T>> {
  if (ladder.length === 0) throw new RangeError('Nothing to try.');
  let smallest: { choice: T; size: number } | null = null;
  for (const [step, choice] of ladder.entries()) {
    const size = await measure(choice, step);
    if (!smallest || size < smallest.size) smallest = { choice, size };
    if (size <= target) return { found: { choice, size }, smallest };
  }
  return { found: null, smallest: smallest! };
}

/** 1 MB is a million bytes here: under that, a file is under the other megabyte as well. */
export const MEGABYTE = 1_000_000;

export function sizeInWords(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  if (bytes < MEGABYTE) return `${Math.max(1, Math.round(bytes / 1000))} KB`;
  const mb = bytes / MEGABYTE;
  return `${mb < 10 ? (Math.ceil(mb * 10) / 10).toFixed(1) : Math.ceil(mb)} MB`;
}
