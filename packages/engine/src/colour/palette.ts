import type { PaintColour } from './paintColour.ts';
import { COLOUR_BLACK, COLOUR_WHITE, colourFromHex } from './paintColour.ts';

/** The swatches of a document, in rows of 14. Also the shape in `document.json`. */
export interface Palette {
  readonly swatches: readonly PaintColour[];
}

export const MAXIMUM_SWATCHES = 28;
export const PALETTE_COLUMNS = 14;

/** Swatches past the maximum are dropped. */
export const createPalette = (swatches: readonly PaintColour[]): Palette => ({
  swatches: swatches.slice(0, MAXIMUM_SWATCHES),
});

export const STANDARD_PALETTE: Palette = createPalette(
  [
    '000000 808080 800000 808000 008000 008080 000080',
    '800080 808040 004040 0080FF 004080 8000FF 804000',
    'FFFFFF C0C0C0 FF0000 FFFF00 00FF00 00FFFF 0000FF',
    'FF00FF FFFF80 00FF80 80FFFF 8080FF FF0080 FF8040',
  ].flatMap((row) => row.split(' ').map((hex) => colourFromHex(hex)!)),
);

export const paletteRows = (palette: Palette): number =>
  Math.ceil(palette.swatches.length / PALETTE_COLUMNS);

const columnsToTake = (count: number): number => Math.max(0, Math.min(count, PALETTE_COLUMNS));

/** The first `count` columns, row by row. */
export function leadingColumns(palette: Palette, count: number): PaintColour[] {
  const take = columnsToTake(count);
  return palette.swatches.filter((_, index) => index % PALETTE_COLUMNS < take);
}

/** The first `count` columns, each column's swatches together. */
export function leadingColumnPairs(palette: Palette, count: number): PaintColour[] {
  const out: PaintColour[] = [];
  for (let column = 0; column < columnsToTake(count); column++) {
    for (let row = 0; row < paletteRows(palette); row++) {
      const swatch = palette.swatches[row * PALETTE_COLUMNS + column];
      if (swatch) out.push(swatch);
    }
  }
  return out;
}

export type PointerButton = 'primary' | 'secondary';

/** Colour 1 and Colour 2. */
export interface ColourPair {
  readonly foreground: PaintColour;
  readonly background: PaintColour;
}

export const DEFAULT_COLOURS: ColourPair = Object.freeze({
  foreground: COLOUR_BLACK,
  background: COLOUR_WHITE,
});

export const swapColours = ({ foreground, background }: ColourPair): ColourPair => ({
  foreground: background,
  background: foreground,
});

export const colourForButton = (pair: ColourPair, button: PointerButton): PaintColour =>
  button === 'primary' ? pair.foreground : pair.background;

/** What erasing uncovers: Colour 2, or Colour 1 with the right button. */
export const erasureColour = (pair: ColourPair, button: PointerButton): PaintColour =>
  button === 'primary' ? pair.background : pair.foreground;
