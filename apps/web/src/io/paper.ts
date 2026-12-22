import type { PdfPaper } from '@app/codecs';
import { storageKey } from '../brand.ts';

// The page of a PDF, as a person chooses it.

const INCH = 72;
const MM = INCH / 25.4;

interface Sheet {
  readonly label: string;
  /** Upright, in points. */
  readonly width: number;
  readonly height: number;
}
const SHEETS = {
  letter: { label: 'Letter', width: 8.5 * INCH, height: 11 * INCH },
  legal: { label: 'Legal', width: 8.5 * INCH, height: 14 * INCH },
  tabloid: { label: 'Tabloid', width: 11 * INCH, height: 17 * INCH },
  a4: { label: 'A4', width: 210 * MM, height: 297 * MM },
  a3: { label: 'A3', width: 297 * MM, height: 420 * MM },
  a5: { label: 'A5', width: 148 * MM, height: 210 * MM },
} as const satisfies Record<string, Sheet>;
export type PaperSize = 'same' | keyof typeof SHEETS | 'custom';
export type PaperUnit = 'in' | 'mm';
export type PaperMargin = 'none' | 'small' | 'normal';

export const PAPER_SIZES: readonly { readonly value: PaperSize; readonly label: string }[] = [
  { value: 'same', label: 'Same as the picture' },
  ...Object.entries(SHEETS).map(([value, { label }]) => ({ value: value as PaperSize, label })),
  { value: 'custom', label: 'Custom' },
];
const UNITS: Readonly<Record<PaperUnit, number>> = { in: INCH, mm: MM };
const MARGINS: Readonly<Record<PaperMargin, number>> = {
  none: 0,
  small: 0.25 * INCH,
  normal: 0.5 * INCH,
};

export interface PageChoice {
  readonly size: PaperSize;
  /** For a custom one, as they were typed. */
  readonly width: string;
  readonly height: string;
  readonly unit: PaperUnit;
  readonly fits: boolean;
  readonly margin: PaperMargin;
}
export const SAME_PAGE: PageChoice = {
  size: 'same',
  width: '8',
  height: '10',
  unit: 'in',
  fits: true,
  margin: 'none',
};

/** The sides a page may have: an inch or so, and the most that every PDF reader takes. */
const [SHORTEST, LONGEST] = [25 * MM, 200 * INCH];

function pointsOf(text: string, unit: PaperUnit): number | null {
  const typed = text.trim().replace(',', '.');
  if (!/^\d{1,4}(\.\d{0,3})?$/.test(typed)) return null;
  const points = Number(typed) * UNITS[unit];
  // A hair of room: 5080 mm are not quite 200 inches to a computer.
  return points > SHORTEST - 0.01 && points < LONGEST + 0.01 ? points : null;
}

/** The chosen sheet; `null` for a custom one that cannot be. */
export function paperOf(
  choice: PageChoice & { readonly size: Exclude<PaperSize, 'same'> },
  isSideways: boolean,
  pixelsPerPoint: number,
): PdfPaper | null {
  let width: number | null;
  let height: number | null;
  if (choice.size === 'custom') {
    width = pointsOf(choice.width, choice.unit);
    height = pointsOf(choice.height, choice.unit);
  } else {
    ({ width, height } = SHEETS[choice.size]);
    if (isSideways) [width, height] = [height, width];
  }
  if (width === null || height === null) return null;
  // On a very small page the margins may not eat the picture.
  const margin = Math.min(MARGINS[choice.margin], Math.min(width, height) / 4);
  return { width, height, margin, fits: choice.fits, pixelsPerPoint };
}

/** The same length in the other unit. */
export function inUnit(text: string, from: PaperUnit, to: PaperUnit): string {
  const points = pointsOf(text, from);
  return points === null ? text : rounded(points / UNITS[to], to === 'in' ? 2 : 0);
}
const rounded = (value: number, digits: number): string => String(Number(value.toFixed(digits)));

/** "8.5 × 11 in (216 × 279 mm)" */
export function pageWords({ width, height }: { width: number; height: number }): string {
  const both = (unit: PaperUnit, digits: number): string =>
    `${rounded(width / UNITS[unit], digits)} × ${rounded(height / UNITS[unit], digits)} ${unit}`;
  return `${both('in', 2)} (${both('mm', 0)})`;
}

const KEY = storageKey('page');

/** The page chosen last on this computer. Nothing stored is trusted. */
export function lastPage(): PageChoice {
  let found: unknown;
  try {
    found = JSON.parse(window.localStorage.getItem(KEY) ?? 'null');
  } catch {
    return SAME_PAGE;
  }
  if (typeof found !== 'object' || found === null) return SAME_PAGE;
  const { size, width, height, unit, fits, margin } = found as Record<string, unknown>;
  const text = (value: unknown, otherwise: string): string =>
    typeof value === 'string' ? value.slice(0, 8) : otherwise;
  return {
    size: PAPER_SIZES.find(({ value }) => value === size)?.value ?? 'same',
    width: text(width, SAME_PAGE.width),
    height: text(height, SAME_PAGE.height),
    unit: unit === 'mm' ? 'mm' : 'in',
    fits: fits !== false,
    margin: margin === 'small' || margin === 'normal' ? margin : 'none',
  };
}

export function rememberPage(choice: PageChoice): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(choice));
  } catch {
    // Private windows and full disks refuse. The file is saved all the same.
  }
}
