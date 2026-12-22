import { describe, expect, it } from 'vitest';
import type { ColourPair } from '../src/index.ts';
import {
  CLEAR,
  COLOUR_BLACK,
  COLOUR_WHITE,
  MAXIMUM_SWATCHES,
  STANDARD_PALETTE,
  alphaOf,
  colourForButton,
  colourFromHex,
  colourFromHsb,
  colourFromPixel,
  colourToHex,
  colourToHsb,
  colourToPixel,
  createPalette,
  erasureColour,
  leadingColumnPairs,
  leadingColumns,
  paintColour,
  paletteRows,
  prefersDarkContrast,
  redOf,
  swapColours,
} from '../src/index.ts';
import { hex } from './helpers.ts';

describe('Colour model', () => {
  it('Hex round-trips through the raster format for opaque colours', () => {
    const colour = hex('#3A7BD5');
    expect(colourToHex(colour)).toBe('3A7BD5');
    expect(colourToHex(colourFromPixel(colourToPixel(colour)))).toBe('3A7BD5');
  });

  it('Shorthand hex expands correctly', () => {
    expect(hex('F0A')).toEqual(hex('FF00AA'));
  });

  it('Invalid hex is rejected rather than silently becoming black', () => {
    for (const bad of ['nothex', '12345', '', '#', '12 456', '0x1234']) {
      expect(colourFromHex(bad)).toBeNull();
    }
  });

  it('A transparent colour premultiplies to clear', () => {
    expect(colourToPixel(paintColour(1, 0, 0, 0))).toBe(CLEAR);
  });

  it('Half-alpha red premultiplies its channels', () => {
    const pixel = colourToPixel(paintColour(1, 0, 0, 0.5));
    expect(alphaOf(pixel)).toBe(128);
    expect(redOf(pixel)).toBe(128);
  });

  it('HSB round-trips', () => {
    const original = hex('2E9BFF');
    const { hue, saturation, brightness } = colourToHsb(original);
    const rebuilt = colourFromHsb(hue, saturation, brightness);
    expect(rebuilt.red).toBeCloseTo(original.red, 5);
    expect(rebuilt.green).toBeCloseTo(original.green, 5);
    expect(rebuilt.blue).toBeCloseTo(original.blue, 5);
  });

  it('A negative hue wraps instead of collapsing to red', () => {
    expect(colourFromHsb(-30, 1, 1)).toEqual(colourFromHsb(330, 1, 1));
    expect(colourFromHsb(-30, 1, 1)).not.toEqual(colourFromHsb(0, 1, 1));
  });

  it('Luminance drives swatch contrast the right way round', () => {
    expect(prefersDarkContrast(COLOUR_WHITE)).toBe(true);
    expect(prefersDarkContrast(COLOUR_BLACK)).toBe(false);
  });

  it('Components are clamped, never wrapped', () => {
    expect(paintColour(5, -3, 0.5, 99)).toEqual({ red: 1, green: 0, blue: 0.5, alpha: 1 });
    expect(paintColour(NaN, 0, 0).red).toBe(0);
  });
});

describe('Palette and colour pair', () => {
  const pair: ColourPair = { foreground: COLOUR_BLACK, background: COLOUR_WHITE };

  it('The standard palette is the full 28-swatch grid', () => {
    expect(STANDARD_PALETTE.swatches.length).toBe(28);
    expect(paletteRows(STANDARD_PALETTE)).toBe(2);
  });

  it('Palette construction preserves the fixed two-row ceiling', () => {
    const palette = createPalette(Array(MAXIMUM_SWATCHES + 1).fill(COLOUR_BLACK));
    expect(palette.swatches.length).toBe(MAXIMUM_SWATCHES);
    expect(paletteRows(palette)).toBe(2);
  });

  it('The leading columns come row by row or column by column', () => {
    const names = (colours: ReturnType<typeof leadingColumns>): string[] =>
      colours.map(colourToHex);
    expect(names(leadingColumns(STANDARD_PALETTE, 2))).toEqual([
      '000000',
      '808080',
      'FFFFFF',
      'C0C0C0',
    ]);
    expect(names(leadingColumnPairs(STANDARD_PALETTE, 2))).toEqual([
      '000000',
      'FFFFFF',
      '808080',
      'C0C0C0',
    ]);
  });

  it('Swapping exchanges foreground and background', () => {
    expect(swapColours(pair)).toEqual({ foreground: COLOUR_WHITE, background: COLOUR_BLACK });
  });

  it('The secondary button paints the background colour', () => {
    expect(colourForButton(pair, 'primary')).toBe(COLOUR_BLACK);
    expect(colourForButton(pair, 'secondary')).toBe(COLOUR_WHITE);
  });

  it('The eraser mapping is the inverse of the paint mapping', () => {
    expect(erasureColour(pair, 'primary')).toBe(COLOUR_WHITE);
    expect(erasureColour(pair, 'secondary')).toBe(COLOUR_BLACK);
  });
});
