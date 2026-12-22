import { clamp, roundAway } from '../pixels/numbers.ts';
import type { Rgba8 } from '../pixels/rgba.ts';
import { CLEAR, alphaOf, blueOf, greenOf, redOf, rgba8, unpremultiply } from '../pixels/rgba.ts';

/**
 * A colour as the user means it: straight sRGB, each channel 0-1. Also the
 * exact shape written to `document.json`.
 */
export interface PaintColour {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly alpha: number;
}

export interface Hsb {
  /** Degrees, 0 up to 360. */
  readonly hue: number;
  readonly saturation: number;
  readonly brightness: number;
}

/** Channels clamp to 0-1 and NaN becomes 0. */
export function paintColour(red: number, green: number, blue: number, alpha = 1): PaintColour {
  return {
    red: clamp(red, 0, 1),
    green: clamp(green, 0, 1),
    blue: clamp(blue, 0, 1),
    alpha: clamp(alpha, 0, 1),
  };
}

export const COLOUR_BLACK: PaintColour = Object.freeze(paintColour(0, 0, 0));
export const COLOUR_WHITE: PaintColour = Object.freeze(paintColour(1, 1, 1));
export const COLOUR_CLEAR: PaintColour = Object.freeze(paintColour(0, 0, 0, 0));

export const coloursEqual = (a: PaintColour, b: PaintColour): boolean =>
  a.red === b.red && a.green === b.green && a.blue === b.blue && a.alpha === b.alpha;

/** The premultiplied pixel for a colour. */
export function colourToPixel(c: PaintColour): Rgba8 {
  const a = roundAway(c.alpha * 255);
  if (a <= 0) return CLEAR;
  const channel = (v: number): number => clamp(roundAway(v * c.alpha * 255), 0, 255);
  return rgba8(channel(c.red), channel(c.green), channel(c.blue), a);
}

export function colourFromPixel(pixel: Rgba8): PaintColour {
  const p = unpremultiply(pixel);
  return paintColour(redOf(p) / 255, greenOf(p) / 255, blueOf(p) / 255, alphaOf(p) / 255);
}

const byte = (v: number): string =>
  roundAway(v * 255)
    .toString(16)
    .toUpperCase()
    .padStart(2, '0');

/** `RRGGBB`, or `RRGGBBAA` when the colour is not opaque. No `#`. */
export function colourToHex(c: PaintColour): string {
  const rgb = byte(c.red) + byte(c.green) + byte(c.blue);
  return c.alpha >= 1 ? rgb : rgb + byte(c.alpha);
}

/** Reads `RGB`, `RRGGBB` and `RRGGBBAA`, with or without `#`; `null` for anything else. */
export function colourFromHex(hex: string): PaintColour | null {
  let text = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]*$/i.test(text)) return null;
  if (text.length === 3) text = [...text].map((digit) => digit + digit).join('');
  if (text.length !== 6 && text.length !== 8) return null;
  const channel = (at: number): number => parseInt(text.slice(at, at + 2), 16) / 255;
  return paintColour(channel(0), channel(2), channel(4), text.length === 8 ? channel(6) : 1);
}

export function colourToHsb({ red, green, blue }: PaintColour): Hsb {
  const max = Math.max(red, green, blue);
  const delta = max - Math.min(red, green, blue);
  let hue = 0;
  if (delta > 0) {
    if (max === red) hue = 60 * (((green - blue) / delta) % 6);
    else if (max === green) hue = 60 * ((blue - red) / delta + 2);
    else hue = 60 * ((red - green) / delta + 4);
  }
  if (hue < 0) hue += 360;
  return { hue, saturation: max === 0 ? 0 : delta / max, brightness: max };
}

export function colourFromHsb(
  hue: number,
  saturation: number,
  brightness: number,
  alpha = 1,
): PaintColour {
  // Wrap first: a negative hue keeps its sign through `%`, and -30 degrees
  // would silently stop meaning 330.
  const wrapped = Number.isFinite(hue) ? ((hue % 360) + 360) % 360 : 0;
  const h = wrapped / 60;
  const v = clamp(brightness, 0, 1);
  const c = v * clamp(saturation, 0, 1);
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = v - c;
  const sectors = [
    [c, x, 0],
    [x, c, 0],
    [0, c, x],
    [0, x, c],
    [x, 0, c],
    [c, 0, x],
  ] as const;
  const [r, g, b] = sectors[Math.min(5, Math.floor(h))]!;
  return paintColour(r + m, g + m, b + m, alpha);
}

export function relativeLuminance({ red, green, blue }: PaintColour): number {
  const linear = (c: number): number =>
    c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

/** Whether dark ink reads better on this colour than light ink does. */
export const prefersDarkContrast = (c: PaintColour): boolean => relativeLuminance(c) > 0.45;
