import type {
  FontMetrics,
  PaintColour,
  TextLayout,
  TextMeasurer,
  TextPiece,
  TextRaster,
  TextRasterizer,
  TextRun,
  TextStyle,
} from '@app/engine';
import { Bitmap, CLEAR, fromImageData, layoutText } from '@app/engine';
import type { EmMetrics } from './fonts.ts';
import { BUNDLED_FONTS, fontStack } from './fonts.ts';

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Some phones refuse a canvas of more pixels than this. */
const LARGEST_TILE = 1 << 24;
const TILE_HEIGHT = 1024;
const REMEMBERED_WIDTHS = 20_000;
/** Enough for the boxes on a screen, so that typing in one does not redraw the others. */
const REMEMBERED_BYTES = 48 * 1024 * 1024;
/** A size at which rounding to whole pixels no longer matters. */
const METRICS_SIZE = 1000;

const css = ({ red, green, blue, alpha }: PaintColour): string =>
  `rgba(${[red, green, blue].map((v) => Math.round(v * 255)).join(', ')}, ${alpha})`;

const erases = (style: TextStyle): boolean => style.colour.alpha === 0;
const hasRim = (style: TextStyle): boolean =>
  !erases(style) && style.haloColour !== undefined && style.haloWidth > 0;

function contextOf(width: number, height: number): Context {
  let context: Context | null;
  if (typeof OffscreenCanvas === 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    context = canvas.getContext('2d', { willReadFrequently: true });
  } else {
    context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  }
  if (!context) throw new Error('This browser cannot draw on a canvas.');
  return context;
}

function setFont(context: Context, style: TextStyle, isRightToLeft: boolean): void {
  const { isItalic, isBold, pointSize, fontName } = style;
  context.font = `${isItalic ? 'italic' : 'normal'} ${isBold ? 700 : 400} ${pointSize}px ${fontStack(fontName)}`;
  // Without it Chromium snaps letters to the grid of the screen, and a line at one
  // size does not break where the same line does at another.
  context.textRendering = 'geometricPrecision';
  context.fontKerning = 'normal';
  context.direction = isRightToLeft ? 'rtl' : 'ltr';
}

interface Kept {
  readonly width: number;
  readonly height: number;
  readonly raster: TextRaster;
}

/**
 * The browser's half of text: measures it for the layout and draws it for the
 * engine. Both go through one canvas set up one way, so what is measured is what
 * is drawn, and what is drawn while typing is what lands.
 */
export class CanvasTextRasterizer implements TextRasterizer, TextMeasurer {
  private readonly measuring = contextOf(1, 1);
  private drawing: Context | null = null;
  private widths = new Map<string, number>();
  private readonly emMetrics = new Map<string, EmMetrics>();
  /** Oldest first. */
  private readonly kept = new Map<readonly TextRun[], Kept>();
  private keptBytes = 0;

  /** `onFont` is told of every font that is drawn or measured with. */
  constructor(private readonly onFont: (name: string) => void = () => undefined) {}

  /** Forget everything measured and drawn: a font has changed under it. */
  forget(): void {
    this.widths.clear();
    this.emMetrics.clear();
    this.kept.clear();
    this.keptBytes = 0;
  }

  advance(text: string, style: TextStyle, isRightToLeft: boolean): number {
    const { fontName, pointSize, isBold, isItalic } = style;
    const key = [fontName, pointSize, isBold, isItalic, isRightToLeft, text].join('\n');
    let width = this.widths.get(key);
    if (width === undefined) {
      this.onFont(fontName);
      setFont(this.measuring, style, isRightToLeft);
      ({ width } = this.measuring.measureText(text));
      if (this.widths.size >= REMEMBERED_WIDTHS) this.widths.clear();
      this.widths.set(key, width);
    }
    return width;
  }

  metrics(style: TextStyle): FontMetrics {
    const { ascent, descent } = this.perEm(style);
    return { ascent: ascent * style.pointSize, descent: descent * style.pointSize, lineGap: 0 };
  }

  private perEm(style: TextStyle): EmMetrics {
    const { fontName, isBold, isItalic } = style;
    if (Object.hasOwn(BUNDLED_FONTS, fontName)) return BUNDLED_FONTS[fontName]!.metrics;
    const key = [fontName, isBold, isItalic].join('\n');
    let found = this.emMetrics.get(key);
    if (!found) {
      setFont(this.measuring, { ...style, pointSize: METRICS_SIZE }, false);
      const { fontBoundingBoxAscent, fontBoundingBoxDescent } = this.measuring.measureText('x');
      found = {
        ascent: fontBoundingBoxAscent / METRICS_SIZE,
        descent: fontBoundingBoxDescent / METRICS_SIZE,
      };
      this.emMetrics.set(key, found);
    }
    return found;
  }

  measure(runs: readonly TextRun[], maxWidth: number): { width: number; height: number } {
    const { width, height } = layoutText(runs, maxWidth, this);
    return { width, height };
  }

  rasterize(runs: readonly TextRun[], width: number, height: number): TextRaster {
    const kept = this.kept.get(runs);
    if (kept) this.drop(runs, kept);
    const raster =
      kept?.width === width && kept.height === height
        ? kept.raster
        : this.draw(layoutText(runs, width, this), runs, width, height);
    this.keep(runs, { width, height, raster });
    return raster;
  }

  private keep(runs: readonly TextRun[], entry: Kept): void {
    this.kept.set(runs, entry);
    this.keptBytes += bytesOf(entry);
    for (const [oldest, old] of this.kept) {
      if (this.keptBytes <= REMEMBERED_BYTES || oldest === runs) break;
      this.drop(oldest, old);
    }
  }
  private drop(runs: readonly TextRun[], entry: Kept): void {
    this.kept.delete(runs);
    this.keptBytes -= bytesOf(entry);
  }

  private draw(
    layout: TextLayout,
    runs: readonly TextRun[],
    width: number,
    height: number,
  ): TextRaster {
    const ink = new Bitmap(width, height, CLEAR);
    const cut = runs.some(({ style }) => erases(style)) ? new Uint8Array(width * height) : null;
    // A line that does not fit is left out whole: half a line reads as a fault.
    const lines = layout.lines.filter((line) => line.top + line.height <= height);
    const last = lines.at(-1);
    const bottom = last ? Math.min(height, last.top + last.height * 2) : 0;
    const step = Math.max(1, Math.min(TILE_HEIGHT, Math.floor(LARGEST_TILE / width)));
    for (let top = 0; top < bottom; top += step) {
      const tileHeight = Math.min(step, bottom - top);
      const context = this.tile(width, tileHeight);
      context.setTransform(1, 0, 0, 1, 0, -top);
      const each = (visit: (piece: TextPiece, baseline: number) => void): void => {
        for (const line of lines) {
          // Tall accents and long tails reach into the lines round them.
          if (line.top - line.height >= top + tileHeight) break;
          if (line.top + line.height * 2 <= top) continue;
          for (const piece of line.pieces) visit(piece, line.baseline);
        }
      };
      // All rims first, so that none lies over the letter next to it.
      each((piece, baseline) => {
        if (hasRim(piece.style)) drawPiece(context, piece, baseline, 'rim');
      });
      each((piece, baseline) => {
        if (!erases(piece.style)) drawPiece(context, piece, baseline, 'letters');
      });
      const drawn = fromImageData(context.getImageData(0, 0, width, tileHeight));
      ink.words.set(drawn.words, top * width);
      if (!cut) continue;
      context.clearRect(0, top, width, tileHeight);
      each((piece, baseline) => {
        if (erases(piece.style)) drawPiece(context, piece, baseline, 'hole');
      });
      const { data } = context.getImageData(0, 0, width, tileHeight);
      for (let i = 3, to = top * width; i < data.length; i += 4, to++) cut[to] = data[i]!;
    }
    return cut ? { ink, cut } : { ink };
  }

  private tile(width: number, height: number): Context {
    const { drawing } = this;
    if (drawing?.canvas.width !== width || drawing.canvas.height !== height) {
      this.drawing = contextOf(width, height);
      return this.drawing;
    }
    drawing.setTransform(1, 0, 0, 1, 0, 0);
    drawing.clearRect(0, 0, width, height);
    return drawing;
  }
}

const bytesOf = ({ width, height, raster }: Kept): number => width * height * (raster.cut ? 5 : 4);

function drawPiece(
  context: Context,
  { text, style, level, x, width }: TextPiece,
  baseline: number,
  pass: 'rim' | 'letters' | 'hole',
): void {
  setFont(context, style, level % 2 === 1);
  // Not "start": x is the left edge, whichever way the letters run.
  context.textAlign = 'left';
  context.textBaseline = 'alphabetic';
  const { pointSize } = style;
  const thickness = Math.max(1, Math.round(pointSize / 14));
  // Whole pixels, so that the rules of neighbours meet without a seam.
  const left = Math.round(x);
  const under = baseline + Math.max(1, Math.round(pointSize / 9));
  const rule = [left, under, Math.round(x + width) - left, thickness] as const;
  if (pass === 'rim') {
    context.strokeStyle = css(style.haloColour!);
    context.lineWidth = style.haloWidth * pointSize;
    // Pointed corners would grow spikes on letters like W and M.
    context.lineJoin = 'round';
    if (style.isUnderlined) context.strokeRect(...rule);
    context.strokeText(text, x, baseline);
    return;
  }
  context.fillStyle = pass === 'hole' ? '#000' : css(style.colour);
  if (style.isUnderlined) context.fillRect(...rule);
  context.fillText(text, x, baseline);
}
