import type * as PdfJs from 'pdfjs-dist';

// How much drawing a page asks for. pdf.js sends the page's own steps, but one of them
// can stand for many more: a glyph of a Type 3 font is a small drawing, and so is a
// pattern that something is filled with. Those are drawn again for every use, one
// inside another, so a file of a few kilobytes can ask for billions.

/** What pdf.js hands over for a drawing inside a drawing. */
interface StepList {
  readonly fnArray: readonly number[];
  readonly argsArray: readonly unknown[];
}

const isStepList = (value: unknown): value is StepList =>
  value !== null && typeof value === 'object' && 'fnArray' in value && 'argsArray' in value;

/** A dash of a few parts costs nothing. One of millions is read again by every step that sets it. */
const dashSteps = (parts: unknown): number =>
  Array.isArray(parts) ? Math.floor(parts.length / 100) : 0;

/** The bit of the text mode that keeps each letter's outline until the text ends. */
const CLIP = 4;
/** What such a letter takes, in steps. A hundred thousand of them are the most of a page. */
const CLIPPED_LETTER = 50;

type GlyphSteps = ReadonlyMap<unknown, number>;
const NO_GLYPHS: GlyphSteps = new Map();

interface Using {
  font: GlyphSteps;
  fill: number;
  stroke: number;
  textMode: number;
}
const nothing = (textMode = 0): Using => ({ font: NO_GLYPHS, fill: 0, stroke: 0, textMode });

export class DrawnSteps {
  private readonly fonts = new Map<unknown, GlyphSteps>();
  /** What is in use now, and at each "save" that is still open. */
  private using = nothing();
  private saved: Using[] = [];
  private readonly ops: typeof PdfJs.OPS;

  constructor(ops: typeof PdfJs.OPS) {
    this.ops = ops;
  }

  /** A font, as pdf.js sends it. It arrives before the first text that uses it. */
  noteFont(name: unknown, data: unknown): void {
    const glyphs = (data as { charProcOperatorList?: unknown } | null)?.charProcOperatorList;
    if (!(glyphs instanceof Map)) return;
    const steps = new Map<unknown, number>();
    // A glyph is drawn with the text mode of the page, which is not known here.
    for (const [glyph, list] of glyphs) steps.set(glyph, this.within(list, CLIP));
    this.fonts.set(name, steps);
  }

  /** The steps in the next part of the page, with everything that is drawn for them. */
  count({ fnArray, argsArray }: StepList): number {
    const { ops } = this;
    let steps = fnArray.length;
    for (let i = 0; i < fnArray.length; i++) {
      const args = argsArray[i] as readonly unknown[] | null | undefined;
      switch (fnArray[i]) {
        case ops.save:
          this.saved.push({ ...this.using });
          break;
        case ops.restore:
          this.using = this.saved.pop() ?? this.using;
          break;
        case ops.setFont:
          this.useFont(args?.[0]);
          break;
        case ops.setGState:
          for (const [key, value] of (args?.[0] ?? []) as [string, unknown][]) {
            if (key === 'Font') this.useFont((value as unknown[] | null)?.[0]);
            if (key === 'D') steps += dashSteps((value as unknown[] | null)?.[0]);
          }
          break;
        case ops.setDash:
          steps += dashSteps(args?.[0]);
          break;
        case ops.setFillColorN:
          steps += this.using.fill = this.pattern(args);
          break;
        case ops.setStrokeColorN:
          steps += this.using.stroke = this.pattern(args);
          break;
        case ops.setFillRGBColor:
          this.using.fill = 0;
          break;
        case ops.setStrokeRGBColor:
          this.using.stroke = 0;
          break;
        case ops.setTextRenderingMode:
          this.using.textMode = Number(args?.[0]);
          break;
        case ops.showText:
          // One step can write a text of millions of letters.
          for (const glyph of (args?.[0] ?? []) as ({ operatorListId?: unknown } | null)[]) {
            steps += this.using.textMode & CLIP ? CLIPPED_LETTER : 1;
            steps += this.using.font.get(glyph?.operatorListId) ?? 0;
          }
          steps += this.using.fill + this.using.stroke;
          break;
        case ops.constructPath:
        case ops.paintImageMaskXObject:
        case ops.paintImageMaskXObjectGroup:
        case ops.paintImageMaskXObjectRepeat:
          steps += this.using.fill + this.using.stroke;
          break;
      }
    }
    return steps;
  }

  private useFont(name: unknown): void {
    this.using.font = this.fonts.get(name) ?? NO_GLYPHS;
  }

  private pattern(args: readonly unknown[] | null | undefined): number {
    return (args ?? []).reduce<number>((sum, one) => sum + this.within(one), 0);
  }

  /** A drawing inside this one starts with nothing in use, and leaves nothing behind. */
  private within(list: unknown, textMode = 0): number {
    if (!isStepList(list)) return 0;
    const { using, saved } = this;
    this.using = nothing(textMode);
    this.saved = [];
    const steps = this.count(list);
    this.using = using;
    this.saved = saved;
    return steps;
  }
}

/** A dash inside a graphics state is five lists down: the page, a step, its states, one of them, the dash. */
const MAXIMUM_DEPTH = 8;

/**
 * The lists, the numbers of paths and the text among the arguments of the steps in one
 * message, in bytes. A list that many steps bring counts each time: it is worked through
 * each time too. Counting ends at `limit`.
 */
export function heldBytes(value: unknown, limit: number, depth = 0): number {
  if (typeof value === 'string') return value.length;
  // A path. Both what arrived and what the browser draws from are kept.
  if (ArrayBuffer.isView(value)) return value.byteLength * 2;
  if (depth > MAXIMUM_DEPTH) return 0;
  if (isStepList(value)) return heldBytes(value.argsArray, limit, depth);
  if (!Array.isArray(value)) return 0;
  let bytes = value.length * 8;
  // A long list is one of numbers. The steps themselves are read to the end.
  const read = depth === 0 ? value.length : Math.min(value.length, 1000);
  for (let i = 0; i < read && bytes <= limit; i++) {
    bytes += heldBytes(value[i], limit - bytes, depth + 1);
  }
  return bytes;
}
