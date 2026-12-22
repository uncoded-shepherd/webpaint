import type {
  PixelPoint,
  PointerButton,
  Rgba8,
  TextMeasurer,
  TextRasterizer,
  ToolSettings,
} from '../src/index.ts';
import {
  Bitmap,
  CLEAR,
  PaintEngine,
  WHITE,
  colourFromHex,
  colourToPixel,
  pixelRect,
  point,
} from '../src/index.ts';
import type { PaintColour } from '../src/index.ts';

export const hex = (value: string): PaintColour => {
  const colour = colourFromHex(value);
  if (!colour) throw new Error(`not a colour: ${value}`);
  return colour;
};

/** An engine over a blank canvas. */
export const engineWith = (
  settings: Partial<ToolSettings> = {},
  width = 32,
  height = width,
  fill: Rgba8 = WHITE,
): PaintEngine => new PaintEngine(new Bitmap(width, height, fill), { settings });

/** Press at the first point, move through the rest, release without a point. */
export function drag(
  engine: PaintEngine,
  points: readonly PixelPoint[],
  button: PointerButton = 'primary',
): void {
  engine.beginStroke(points[0]!, button);
  for (const p of points.slice(1)) engine.continueStroke(p);
  engine.endStroke();
}

export const at = point;

export function countWhere(bitmap: Bitmap, test: (pixel: Rgba8) => boolean): number {
  let count = 0;
  for (const pixel of bitmap.words) if (test(pixel)) count++;
  return count;
}

/** Whether every pixel outside `rect` is the same in both bitmaps. */
export function sameOutside(
  a: Bitmap,
  b: Bitmap,
  rect: { x: number; y: number; width: number; height: number } | null,
): boolean {
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const inside =
        rect && x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
      if (!inside && a.pixelAt(x, y) !== b.pixelAt(x, y)) return false;
    }
  }
  return true;
}

/** Press, move and release at one point, as a click does. */
export const click = (
  engine: PaintEngine,
  at: PixelPoint,
  button: PointerButton = 'primary',
): void => {
  engine.beginStroke(at, button);
  engine.endStroke(at);
};

/** Press at one point and release at another. */
export function sweep(
  engine: PaintEngine,
  from: PixelPoint,
  to: PixelPoint,
  {
    constrained = false,
    button = 'primary',
  }: { constrained?: boolean; button?: PointerButton } = {},
): void {
  engine.beginStroke(from, button);
  engine.endStroke(to, constrained);
}

/**
 * Letters as solid blocks: one per character, most of the point size high, where
 * the alignment puts them. Enough to see that text landed, and the same everywhere.
 */
export const blockText: TextRasterizer = {
  measure(runs) {
    const size = Math.max(0, ...runs.map((run) => run.style.pointSize));
    const letters = runs.reduce((n, run) => n + run.text.length, 0);
    return { width: Math.ceil(letters * size * 0.6), height: Math.ceil(size * 1.2) };
  },
  rasterize(runs, width, height) {
    const ink = new Bitmap(width, height, CLEAR);
    const wide = this.measure(runs, width).width;
    const { alignment } = runs[0]!.style;
    let x = Math.floor(
      alignment === 'left' ? 0 : (width - wide) / (alignment === 'centre' ? 2 : 1),
    );
    for (const { text, style } of runs) {
      const advance = Math.floor(style.pointSize * 0.6);
      for (const letter of text) {
        if (letter !== ' ') {
          const top = Math.floor(style.pointSize * 0.3);
          const size = pixelRect(x + 1, top, advance - 2, Math.floor(style.pointSize * 0.7));
          ink.fill(size, colourToPixel(style.colour));
        }
        x += advance;
      }
    }
    return { ink };
  },
};

/**
 * Letters half as wide as they are tall, spaces a quarter, capitals two thirds:
 * a line can be added up by hand.
 */
export const plainMeasurer: TextMeasurer = {
  advance: (text, { pointSize }) =>
    [...text].reduce(
      (sum, letter) =>
        sum + pointSize * (letter === ' ' ? 0.25 : /[A-Z]/.test(letter) ? 0.75 : 0.5),
      0,
    ),
  metrics: ({ pointSize }) => ({ ascent: pointSize * 0.9, descent: pointSize * 0.3, lineGap: 0 }),
};
