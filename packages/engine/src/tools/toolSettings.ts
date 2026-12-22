import type { PaintColour } from '../colour/paintColour.ts';
import { colourFromHex } from '../colour/paintColour.ts';
import type { BrushShape } from '../pixels/brush.ts';
import { Brush } from '../pixels/brush.ts';
import type { PixelSize } from '../pixels/geometry.ts';
import { clamp, clampInt } from '../pixels/numbers.ts';
import type { StrokeDash } from '../pixels/raster.ts';
import type { TextStyle } from '../text/textModel.ts';
import { DEFAULT_TEXT_STYLE, MAXIMUM_POINT_SIZE, MINIMUM_POINT_SIZE } from '../text/textModel.ts';
import type { SelectionKind, ShapeKind, ShapeStyle, ToolKind } from './toolKind.ts';

export type CloneMode = 'clone' | 'soften';

/**
 * Everything the options panels change about how the active tool paints.
 * Immutable: `updateToolSettings` makes the next one, with every clamp applied.
 */
export interface ToolSettings {
  readonly tool: ToolKind;
  readonly shapeKind: ShapeKind;
  readonly brushSize: number;
  readonly brushShape: BrushShape;
  readonly shapeStyle: ShapeStyle;
  /** 0-255 per channel. The slider stops at `USEFUL_TOLERANCE`. */
  readonly fillTolerance: number;
  readonly cornerRadius: number;
  /** Spacing of the alignment grid in pixels, 0 for off. Not the pixel grid. */
  readonly snapGrid: number;
  readonly highlighterOpacity: number;
  /** The highlighter's own ink; `null` takes the colour pair. */
  readonly highlighterColour: PaintColour | null;
  readonly pixelateBlockSize: number;
  readonly spotlightDim: number;
  readonly smoothEdges: boolean;
  readonly cloneMode: CloneMode;
  readonly cloneOpacity: number;
  readonly softenStrength: number;
  readonly cloneSoftTip: boolean;
  readonly strokeDash: StrokeDash;
  readonly selectionKind: SelectionKind;
  readonly selectionTolerance: number;
  readonly sprayDensity: number;
  readonly textStyle: TextStyle;
}

export const DEFAULT_TOOL_SETTINGS: ToolSettings = Object.freeze({
  // Brush, not pencil: a one-pixel nib is a faint dotted line on a dense screen
  // below 100%, and the app would read as broken before it reads as precise.
  tool: 'brush',
  shapeKind: 'rectangle',
  brushSize: 2,
  brushShape: 'round',
  shapeStyle: 'outline',
  // Not zero: in a real screenshot no two pixels of a "flat" area are equal, so
  // an exact match looks broken. Past about 48 dark window chrome floods whole.
  fillTolerance: 16,
  cornerRadius: 12,
  snapGrid: 0,
  highlighterOpacity: 0.38,
  highlighterColour: colourFromHex('FFE24D'),
  pixelateBlockSize: 12,
  spotlightDim: 0.45,
  smoothEdges: true,
  cloneMode: 'clone',
  cloneOpacity: 1,
  softenStrength: 0.4,
  cloneSoftTip: true,
  strokeDash: 'solid',
  selectionKind: 'rectangle',
  selectionTolerance: 12,
  sprayDensity: 0.12,
  textStyle: DEFAULT_TEXT_STYLE,
});

export const MAXIMUM_BRUSH_SIZE = 96;
export const SNAP_GRIDS = [8, 16, 32, 64] as const;
export const USEFUL_TOLERANCE = 32;
const SIZE_STOPS = [2, 6, 14, 28];

export const HIGHLIGHTER_INKS: readonly { readonly name: string; readonly colour: PaintColour }[] =
  [
    { name: 'Yellow', colour: colourFromHex('FFE24D')! },
    { name: 'Green', colour: colourFromHex('8CE99A')! },
    { name: 'Pink', colour: colourFromHex('FF8FC8')! },
    { name: 'Blue', colour: colourFromHex('74C0FC')! },
  ];

const atLeast = (value: number, low: number): number => clampInt(value, low, 1_000_000);

/** The settings with `patch` applied, every number held in its legal range. */
export function updateToolSettings(base: ToolSettings, patch: Partial<ToolSettings>): ToolSettings {
  const next = { ...base, ...patch };
  return {
    ...next,
    brushSize: atLeast(next.brushSize, 1),
    fillTolerance: clampInt(next.fillTolerance, 0, 255),
    cornerRadius: atLeast(next.cornerRadius, 0),
    snapGrid: atLeast(next.snapGrid, 0),
    highlighterOpacity: clamp(next.highlighterOpacity, 0.05, 1),
    pixelateBlockSize: atLeast(next.pixelateBlockSize, 2),
    spotlightDim: clamp(next.spotlightDim, 0.1, 0.9),
    cloneOpacity: clamp(next.cloneOpacity, 0.1, 1),
    softenStrength: clamp(next.softenStrength, 0.15, 0.85),
    selectionTolerance: clampInt(next.selectionTolerance, 0, 255),
    sprayDensity: clamp(next.sprayDensity, 0.02, 1),
    textStyle: {
      ...next.textStyle,
      pointSize: clamp(next.textStyle.pointSize, MINIMUM_POINT_SIZE, MAXIMUM_POINT_SIZE),
      haloWidth: clamp(next.textStyle.haloWidth, 0, 1),
    },
  };
}

export const createToolSettings = (patch: Partial<ToolSettings> = {}): ToolSettings =>
  updateToolSettings(DEFAULT_TOOL_SETTINGS, patch);

/** What the size slider offers for a tool. A chisel nib under 4px is a pencil. */
export const sizeRange = (tool: ToolKind): { readonly min: number; readonly max: number } => ({
  min: tool === 'highlighter' ? 4 : 1,
  max: MAXIMUM_BRUSH_SIZE,
});

/** The quick stops for a tool, raised to its smallest size, no repeats. */
export const sizeStops = (tool: ToolKind): number[] => [
  ...new Set(SIZE_STOPS.map((stop) => Math.max(stop, sizeRange(tool).min))),
];

/** The default sizes were chosen on a picture this long, seen whole and at 100%. */
const USUAL_LENGTH = 1200;
/** A longer strip than 3 to 1 is worked on zoomed in: from there its width decides. */
const LONGEST_STRIP = 3;

/**
 * How much larger than usual a mark has to be on this picture to look the same
 * with all of it in view. In quarters, and 1 for everything up to the usual size.
 */
export function pictureScale({ width, height }: PixelSize): number {
  const length = Math.min(Math.max(width, height), Math.min(width, height) * LONGEST_STRIP);
  return Math.max(1, Math.round((length / USUAL_LENGTH) * 4) / 4);
}

/** The sizes a tool starts with on a picture, until the user picks some. */
export function startingSizes(
  tool: ToolKind,
  picture: PixelSize,
): { readonly brushSize: number; readonly pointSize: number } {
  const scale = pictureScale(picture);
  const { brushSize, textStyle } = DEFAULT_TOOL_SETTINGS;
  // A badge is three sizes wide and never under 18 pixels, so 6 is where it starts to grow.
  const usual = tool === 'badge' && scale > 1 ? 6 : Math.max(brushSize, sizeRange(tool).min);
  return {
    brushSize: Math.min(MAXIMUM_BRUSH_SIZE, Math.round(usual * scale)),
    pointSize: Math.round(textStyle.pointSize * scale),
  };
}

/** The next size for `[` and `]`: proportional, so one press shows at 2px and at 64px. */
export function steppedBrushSize(size: number, up: boolean, tool: ToolKind): number {
  const step = size < 8 ? 1 : size < 24 ? 2 : size < 48 ? 4 : 8;
  const range = sizeRange(tool);
  return clampInt(size + (up ? step : -step), range.min, range.max);
}

/** The tip the active tool really paints with, which is not always the one set. */
export function nibOf(settings: ToolSettings): {
  readonly shape: BrushShape;
  readonly size: number;
} {
  const { brushShape, brushSize } = settings;
  switch (settings.tool) {
    case 'pencil':
      return { shape: 'square', size: 1 };
    case 'eraser':
      return { shape: 'square', size: brushSize };
    case 'highlighter':
      // Square, so overlapping passes tile cleanly instead of scalloping.
      return { shape: 'square', size: Math.max(4, brushSize) };
    case 'brush':
      return { shape: brushShape, size: brushSize };
    default:
      // The rest borrow the diameter but not the tip: neither soft falloff nor
      // a spray footprint means anything for an outline.
      return { shape: brushShape === 'square' ? 'square' : 'round', size: brushSize };
  }
}

export const isSpraying = (settings: ToolSettings): boolean =>
  settings.tool === 'brush' && settings.brushShape === 'spray';

export function brushOf(settings: ToolSettings): Brush {
  const nib = nibOf(settings);
  return new Brush(nib.shape, nib.size);
}
