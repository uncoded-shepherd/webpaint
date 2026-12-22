import type { PixelRect } from '../pixels/geometry.ts';
import type { Direction } from './bidi.ts';
import { resolveDirection, visualOrder } from './bidi.ts';
import { breakOpportunities, graphemeBoundaries } from './lineBreaks.ts';
import type { TextRun, TextStyle } from './textModel.ts';

/** In pixels, at the size in the style. */
export interface FontMetrics {
  readonly ascent: number;
  readonly descent: number;
  readonly lineGap: number;
}

/** The one thing layout cannot know by itself. Injected: the engine has no fonts. */
export interface TextMeasurer {
  /** How far the pen moves. Kerning and ligatures count, so a prefix is not a sum of letters. */
  advance(text: string, style: TextStyle, isRightToLeft: boolean): number;
  metrics(style: TextStyle): FontMetrics;
}

/** A stretch of one line in one style and one direction: what is drawn in one go. */
export interface TextPiece {
  readonly text: string;
  /** Offset of its first character in the whole text. */
  readonly start: number;
  readonly style: TextStyle;
  readonly level: number;
  /** Left edge, whichever way it runs. */
  readonly x: number;
  readonly width: number;
}

export interface TextLine {
  readonly start: number;
  /** After the last character shown; a newline is not counted. */
  readonly end: number;
  /** Whether a newline ends it, and not the edge of the box or the end of the text. */
  readonly endsParagraph: boolean;
  readonly isRightToLeft: boolean;
  readonly top: number;
  readonly height: number;
  /** From the top of the box, a whole pixel. */
  readonly baseline: number;
  /** Where the caret goes on a line with nothing on it. */
  readonly x: number;
  /** From left to right on screen. */
  readonly pieces: readonly TextPiece[];
}

export interface TextLayout {
  readonly text: string;
  readonly boxWidth: number;
  readonly lines: readonly TextLine[];
  /** Of the widest line, without spaces hanging over the edge. */
  readonly width: number;
  readonly height: number;
  readonly measurer: TextMeasurer;
}

/** A caret or a point of a selection, as an offset in the text. */
export interface TextPosition {
  readonly offset: number;
  /** The end of a wrapped line is also the start of the next. This is the first of the two. */
  readonly isLineEnd: boolean;
}

export const plainText = (runs: readonly TextRun[]): string => runs.map((run) => run.text).join('');

interface Span {
  readonly start: number;
  readonly end: number;
  readonly style: TextStyle;
}

/** Widths are sums of fractions; without this a line can fail to fit in its own width. */
const SLACK = 0.001;

/**
 * Break styled runs into lines and place every piece. Everything that shows or
 * asks about text uses this one result: the picture, the caret, the selection and
 * the pointer.
 *
 * `emptyStyle` gives the height of a box with nothing in it, and of an empty last
 * line; by default the style of the text before it.
 */
export function layoutText(
  runs: readonly TextRun[],
  boxWidth: number,
  measurer: TextMeasurer,
  emptyStyle?: TextStyle,
): TextLayout {
  const text = plainText(runs);
  const spans: Span[] = [];
  let at = 0;
  for (const run of runs) {
    spans.push({ start: at, end: at + run.text.length, style: run.style });
    at += run.text.length;
  }

  const lines: TextLine[] = [];
  let top = 0;
  let widest = 0;
  let firstSpan = 0;
  for (let start = 0; ;) {
    const newline = text.indexOf('\n', start);
    const end = newline < 0 ? text.length : newline;
    while (firstSpan < spans.length - 1 && spans[firstSpan]!.end <= start) firstSpan++;
    const last = start === text.length ? (emptyStyle ?? spans.at(-1)?.style) : undefined;
    const paragraph = new Paragraph(text, start, end, spans, firstSpan, measurer, boxWidth, last);
    for (const line of paragraph.lines(newline >= 0)) {
      lines.push({ ...line.line, top, baseline: top + line.ascent });
      top += line.line.height;
      widest = Math.max(widest, line.width);
    }
    if (newline < 0) break;
    start = newline + 1;
  }
  return { text, boxWidth, lines, width: Math.ceil(widest - SLACK), height: top, measurer };
}

class Paragraph {
  private readonly direction: Direction;
  /** The style that decides how an empty line looks. */
  private readonly fallback: TextStyle | undefined;

  constructor(
    private readonly text: string,
    private readonly start: number,
    private readonly end: number,
    private readonly spans: readonly Span[],
    private readonly firstSpan: number,
    private readonly measurer: TextMeasurer,
    private readonly boxWidth: number,
    emptyStyle: TextStyle | undefined,
  ) {
    this.direction = resolveDirection(text.slice(start, end));
    this.fallback = emptyStyle ?? spans[firstSpan]?.style;
  }

  *lines(endsInNewline: boolean): Generator<{
    line: Omit<TextLine, 'top' | 'baseline'>;
    ascent: number;
    width: number;
  }> {
    const breaks = breakOpportunities(this.text.slice(this.start, this.end)).map(
      (offset) => this.start + offset,
    );
    let next = 0;
    let from = this.start;
    do {
      while (next < breaks.length && breaks[next]! <= from) next++;
      const to = this.lineEnd(from, breaks, next);
      yield this.place(from, to, endsInNewline && to === this.end);
      from = to;
    } while (from < this.end);
  }

  /** The last break that still fits, or a cut through a word longer than the box. */
  private lineEnd(from: number, breaks: readonly number[], first: number): number {
    if (first >= breaks.length) return this.end;
    const fits = (to: number): boolean => this.visibleWidth(from, to) <= this.boxWidth + SLACK;
    // Doubling, then halving: measuring from the start of the line at every word
    // would be quadratic in a long line.
    let good = first - 1;
    let step = 1;
    let bad = breaks.length;
    while (good + step < breaks.length) {
      if (!fits(breaks[good + step]!)) {
        bad = good + step;
        break;
      }
      good += step;
      step *= 2;
    }
    if (bad === breaks.length && good < breaks.length - 1 && fits(breaks.at(-1)!)) return this.end;
    while (bad - good > 1) {
      const middle = (good + bad) >> 1;
      if (fits(breaks[middle]!)) good = middle;
      else bad = middle;
    }
    if (good >= first) return breaks[good]!;

    const steps = graphemeBoundaries(this.text.slice(from, breaks[first]));
    let low = 1;
    let high = steps.length - 1;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (fits(from + steps[middle]!)) low = middle;
      else high = middle;
    }
    return from + steps[low]!;
  }

  /** Spaces at the end hang over the edge: they never push a word to the next line. */
  private visibleEnd(from: number, to: number): number {
    let end = to;
    while (end > from && /[\t \u200b]/.test(this.text[end - 1]!)) end--;
    return end;
  }

  private visibleWidth(from: number, to: number): number {
    return this.pieces(from, this.visibleEnd(from, to)).reduce((sum, { width }) => sum + width, 0);
  }

  /** Cut by style and direction, in reading order. */
  private pieces(from: number, to: number): Omit<TextPiece, 'x'>[] {
    const pieces: Omit<TextPiece, 'x'>[] = [];
    for (let i = this.firstSpan; i < this.spans.length && this.spans[i]!.start < to; i++) {
      const span = this.spans[i]!;
      if (span.end <= from) continue;
      for (const run of this.direction.runs) {
        const start = Math.max(from, span.start, this.start + run.start);
        const end = Math.min(to, span.end, this.start + run.end);
        if (start >= end) continue;
        const text = this.text.slice(start, end);
        const { level } = run;
        const width = this.measurer.advance(text, span.style, level % 2 === 1);
        pieces.push({ text, start, style: span.style, level, width });
      }
    }
    return pieces;
  }

  private place(
    from: number,
    to: number,
    endsParagraph: boolean,
  ): { line: Omit<TextLine, 'top' | 'baseline'>; ascent: number; width: number } {
    const { isRightToLeft } = this.direction;
    const visibleEnd = this.visibleEnd(from, to);
    const shown = this.pieces(from, visibleEnd);
    // Hanging spaces are pieces of their own at the far end of the line, so that
    // they move no letters and can still be selected.
    const spaces = this.pieces(visibleEnd, to).map((piece) => ({
      ...piece,
      level: isRightToLeft ? 1 : 0,
    }));
    const width = shown.reduce((sum, piece) => sum + piece.width, 0);
    const hanging = spaces.reduce((sum, piece) => sum + piece.width, 0);

    const styles = [...shown, ...spaces].map(({ style }) => style);
    const lineStyle = styles[0] ?? this.fallback;
    if (styles.length === 0 && this.fallback) styles.push(this.fallback);
    const fonts = styles.map((style) => this.measurer.metrics(style));
    const most = (pick: (font: FontMetrics) => number): number => Math.max(0, ...fonts.map(pick));
    const ascent = most((font) => font.ascent);
    const height = Math.max(
      1,
      Math.ceil(ascent + most((font) => font.descent) + most((font) => font.lineGap)),
    );

    const spare = this.boxWidth - width;
    const alignment = lineStyle?.alignment ?? 'left';
    // Whole pixels: a line that moves by a fraction would shimmer as it is typed.
    const x = Math.floor(alignment === 'left' ? 0 : alignment === 'right' ? spare : spare / 2);
    let pen = isRightToLeft ? x - hanging : x;
    const pieces = visualOrder([...shown, ...spaces]).map((piece) => {
      const placed = { ...piece, x: pen };
      pen += piece.width;
      return placed;
    });
    return {
      line: { start: from, end: to, endsParagraph, isRightToLeft, height, x, pieces },
      ascent: Math.ceil(ascent),
      width,
    };
  }
}

const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));

export function lineIndexAt({ lines }: TextLayout, { offset, isLineEnd }: TextPosition): number {
  let index = lines.length - 1;
  while (index > 0 && lines[index]!.start > offset) index--;
  return isLineEnd &&
    index > 0 &&
    lines[index]!.start === offset &&
    lines[index - 1]!.end === offset
    ? index - 1
    : index;
}

/** Where in a piece an offset lies, from its left edge. */
function xInPiece(piece: TextPiece, offset: number, measurer: TextMeasurer): number {
  const isRightToLeft = piece.level % 2 === 1;
  const count = clamp(offset - piece.start, 0, piece.text.length);
  const run =
    count === piece.text.length
      ? piece.width
      : measurer.advance(piece.text.slice(0, count), piece.style, isRightToLeft);
  return piece.x + (isRightToLeft ? piece.width - run : run);
}

function xOnLine(line: TextLine, offset: number, measurer: TextMeasurer): number {
  // At a seam the caret belongs to the character before it, which it was typed after.
  const piece =
    line.pieces.find(({ start, text }) => offset > start && offset <= start + text.length) ??
    line.pieces.find(({ start }) => start === offset);
  return piece ? xInPiece(piece, offset, measurer) : line.x;
}

/** The caret as a line: its x is a fraction, and it is kept inside the box. */
export function caretAt(
  layout: TextLayout,
  position: TextPosition,
): { x: number; top: number; height: number; baseline: number } {
  const line = layout.lines[lineIndexAt(layout, position)]!;
  const x = xOnLine(line, position.offset, layout.measurer);
  return {
    x: clamp(x, 0, layout.boxWidth),
    top: line.top,
    height: line.height,
    baseline: line.baseline,
  };
}

/** The position nearest a point in the box, or beside it. */
export function positionAt(layout: TextLayout, x: number, y: number): TextPosition {
  const { lines } = layout;
  let index = 0;
  while (index < lines.length - 1 && y >= lines[index + 1]!.top) index++;
  return positionOnLine(layout, index, x);
}

export function positionOnLine(layout: TextLayout, index: number, x: number): TextPosition {
  const line = layout.lines[index]!;
  const { pieces } = line;
  const wraps = !line.endsParagraph && index < layout.lines.length - 1;
  const at = (offset: number): TextPosition => ({
    offset,
    isLineEnd: wraps && offset === line.end && offset > line.start,
  });
  if (pieces.length === 0) return at(line.start);
  const last = pieces.at(-1)!;
  if (x <= pieces[0]!.x) return at(line.isRightToLeft ? line.end : line.start);
  if (x >= last.x + last.width) return at(line.isRightToLeft ? line.start : line.end);

  const piece = pieces.find((candidate) => x < candidate.x + candidate.width) ?? last;
  const steps = graphemeBoundaries(piece.text);
  const isRightToLeft = piece.level % 2 === 1;
  const xAt = (step: number): number =>
    xInPiece(piece, piece.start + steps[step]!, layout.measurer);
  // Positions run one way within a piece, so halving finds the pair round the point.
  let low = 0;
  let high = steps.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (xAt(middle) <= x !== isRightToLeft) low = middle;
    else high = middle;
  }
  return at(piece.start + steps[Math.abs(xAt(low) - x) <= Math.abs(xAt(high) - x) ? low : high]!);
}

/** One box per lit stretch of each line, in fractions of a pixel. */
export function selectionRects(layout: TextLayout, from: number, to: number): PixelRect[] {
  const rects: PixelRect[] = [];
  if (from >= to) return rects;
  for (const line of layout.lines) {
    if (line.start >= to) break;
    if (line.end < from) continue;
    const { top: y, height } = line;
    const add = (left: number, right: number): void => {
      const x = clamp(left, 0, layout.boxWidth);
      const width = clamp(right, 0, layout.boxWidth) - x;
      const last = rects.at(-1);
      if (width <= 0) return;
      if (last?.y === y && Math.abs(last.x + last.width - x) < 0.01) {
        rects[rects.length - 1] = { ...last, width: last.width + width };
      } else rects.push({ x, y, width, height });
    };
    for (const piece of line.pieces) {
      const start = Math.max(from, piece.start);
      const end = Math.min(to, piece.start + piece.text.length);
      if (start >= end) continue;
      const a = xInPiece(piece, start, layout.measurer);
      const b = xInPiece(piece, end, layout.measurer);
      add(Math.min(a, b), Math.max(a, b));
    }
    // A selected newline shows as a sliver, so that an empty line looks selected too.
    if (line.endsParagraph && from <= line.end && to > line.end) {
      const x = xOnLine(line, line.end, layout.measurer);
      const sliver = height / 4;
      add(...((line.isRightToLeft ? [x - sliver, x] : [x, x + sliver]) as [number, number]));
    }
  }
  return rects;
}
