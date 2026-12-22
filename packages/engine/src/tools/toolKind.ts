import type { PixelPoint, PixelRect } from '../pixels/geometry.ts';
import { isEmptyRect, point } from '../pixels/geometry.ts';
import { roundAway } from '../pixels/numbers.ts';

export const TOOL_KINDS = [
  'pencil',
  'brush',
  'spray',
  'highlighter',
  'eraser',
  'clone',
  'shape',
  'text',
  'badge',
  'fill',
  'eyedropper',
  'select',
  'pixelate',
  'spotlight',
] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

export interface ToolInfo {
  /** Also the undo name of a stroke made with the tool. */
  readonly displayName: string;
  /** The single letter that arms it, lower case. */
  readonly shortcut: string;
  /** One line of help, where the name alone does not say what to do. */
  readonly tip?: string;
  /** What else its options hold, where the button cannot show it. Marked on the rail. */
  readonly choices?: string;
  /** Paints as the pointer moves. */
  readonly isFreehand?: true;
  /** Drags a box and rewrites the pixels in or around it. */
  readonly isRegionEffect?: true;
  /** Has a use for the size slider. */
  readonly usesBrushSize?: true;
  /** Shows the footprint ring. */
  readonly showsBrushPreview?: true;
  /** Never changes a pixel. */
  readonly isReadOnly?: true;
}

export const TOOL_INFO: Readonly<Record<ToolKind, ToolInfo>> = {
  pencil: {
    displayName: 'Pencil',
    shortcut: 'p',
    tip: 'Hard pixels, 1 wide unless you choose more',
    choices: 'Tips: round, square, calligraphy',
    isFreehand: true,
    usesBrushSize: true,
    showsBrushPreview: true,
  },
  brush: {
    displayName: 'Brush',
    shortcut: 'b',
    choices: 'Tips: round, square, soft, calligraphy',
    isFreehand: true,
    usesBrushSize: true,
    showsBrushPreview: true,
  },
  spray: {
    displayName: 'Spray can',
    shortcut: 'y',
    tip: 'Hold still and it goes on spraying',
    isFreehand: true,
    usesBrushSize: true,
    showsBrushPreview: true,
  },
  highlighter: {
    displayName: 'Highlighter',
    shortcut: 'h',
    tip: 'Keeps its own ink, and one stroke never darkens where it overlaps',
    choices: 'Inks: yellow, green, pink, blue, Color 1',
    isFreehand: true,
    usesBrushSize: true,
    showsBrushPreview: true,
  },
  eraser: {
    displayName: 'Eraser',
    shortcut: 'e',
    isFreehand: true,
    usesBrushSize: true,
    showsBrushPreview: true,
  },
  clone: {
    displayName: 'Clone',
    shortcut: 'c',
    tip: 'Click a part that is intact, then drag over the part that is missing',
    choices: 'Also: Soften (F)',
    isFreehand: true,
    usesBrushSize: true,
    showsBrushPreview: true,
  },
  shape: {
    displayName: 'Shapes',
    shortcut: 'u',
    choices: '15 shapes: lines, boxes, ovals, stars, a speech bubble and more',
    usesBrushSize: true,
    showsBrushPreview: true,
  },
  text: { displayName: 'Text', shortcut: 't' },
  badge: {
    displayName: 'Step badge',
    shortcut: 'n',
    tip: 'Click to drop the next number. It counts up on its own',
    usesBrushSize: true,
    showsBrushPreview: true,
  },
  fill: {
    displayName: 'Fill',
    shortcut: 'k',
    tip: 'Click an area to flood it. Match sets how close a color has to be',
  },
  eyedropper: {
    displayName: 'Eyedropper',
    shortcut: 'i',
    tip: 'Click to load a color. Hold Alt with any tool to do the same',
    isReadOnly: true,
  },
  select: {
    displayName: 'Select',
    shortcut: 'm',
    tip: 'Drag a marquee',
    choices: 'Modes: rectangle, ellipse, lasso, Instant Alpha',
  },
  pixelate: {
    displayName: 'Pixelate',
    shortcut: 'r',
    tip: 'Drag over what should not be readable. Not secure redaction',
    isRegionEffect: true,
  },
  spotlight: {
    displayName: 'Spotlight',
    shortcut: 's',
    tip: 'Drag the part that matters. Everything outside it dims',
    isRegionEffect: true,
  },
};

/**
 * The rail, in order: Draw, Insert, Select and effects. The rail puts an Arrow button
 * beside Shapes. Never more than 6 buttons in a group, which is three rows of two.
 */
export const TOOL_GROUPS: readonly (readonly ToolKind[])[] = [
  ['pencil', 'brush', 'spray', 'highlighter', 'eraser', 'clone'],
  ['shape', 'text', 'badge', 'fill', 'eyedropper'],
  ['select', 'pixelate', 'spotlight'],
];

/** Tools whose drag describes a box before anything happens. */
export const isRegionDrag = (tool: ToolKind): boolean =>
  tool === 'select' || TOOL_INFO[tool].isRegionEffect === true;

export const SELECTION_KINDS = ['rectangle', 'ellipse', 'lasso', 'instantAlpha'] as const;
export type SelectionKind = (typeof SELECTION_KINDS)[number];
export const SELECTION_NAMES: Readonly<Record<SelectionKind, string>> = {
  rectangle: 'Rectangular selection',
  ellipse: 'Elliptical selection',
  lasso: 'Lasso selection',
  instantAlpha: 'Instant Alpha',
};

export const SHAPE_KINDS = [
  'line',
  'curve',
  'arrow',
  'rectangle',
  'roundedRectangle',
  'ellipse',
  'triangle',
  'rightTriangle',
  'diamond',
  'pentagon',
  'hexagon',
  'star5',
  'star6',
  'callout',
  'polygon',
] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];

export const SHAPE_NAMES: Readonly<Record<ShapeKind, string>> = {
  line: 'Line',
  curve: 'Curve',
  arrow: 'Arrow',
  rectangle: 'Rectangle',
  roundedRectangle: 'Rounded rectangle',
  ellipse: 'Ellipse',
  triangle: 'Triangle',
  rightTriangle: 'Right triangle',
  diamond: 'Diamond',
  pentagon: 'Pentagon',
  hexagon: 'Hexagon',
  star5: 'Five-point star',
  star6: 'Six-point star',
  callout: 'Speech bubble',
  polygon: 'Polygon',
};

/** Whether the shape has an inside to fill. */
export const isClosedShape = (kind: ShapeKind): boolean =>
  kind !== 'line' && kind !== 'curve' && kind !== 'arrow';

/** Whether it takes more than one drag, and so can be pending. */
export const isMultiStepShape = (kind: ShapeKind): boolean =>
  kind === 'curve' || kind === 'polygon';

export const SHAPE_STYLES = ['outline', 'filled', 'outlineAndFill'] as const;
export type ShapeStyle = (typeof SHAPE_STYLES)[number];
export const SHAPE_STYLE_NAMES: Readonly<Record<ShapeStyle, string>> = {
  outline: 'Outline',
  filled: 'Fill',
  outlineAndFill: 'Outline and fill',
};
export const drawsOutline = (style: ShapeStyle): boolean => style !== 'filled';
export const drawsFill = (style: ShapeStyle): boolean => style !== 'outline';

/**
 * Corners of the regular shapes, on the ellipse inscribed in the drag rect so
 * they stretch with it. Empty for the shapes that are not polygons.
 */
export function shapePoints(kind: ShapeKind, rect: PixelRect): PixelPoint[] {
  if (isEmptyRect(rect)) return [];
  const rx = (rect.width - 1) / 2;
  const ry = (rect.height - 1) / 2;
  const cx = rect.x + rx;
  const cy = rect.y + ry;
  const right = rect.x + rect.width - 1;
  const bottom = rect.y + rect.height - 1;

  // Clockwise from straight up, where each of these has a vertex when drawn by hand.
  const rim = (index: number, of: number, scale = 1): PixelPoint => {
    const angle = -Math.PI / 2 + (2 * Math.PI * index) / of;
    return point(
      roundAway(cx + Math.cos(angle) * rx * scale),
      roundAway(cy + Math.sin(angle) * ry * scale),
    );
  };
  const regular = (count: number): PixelPoint[] =>
    Array.from({ length: count }, (_, index) => rim(index, count));
  const star = (count: number, inner: number): PixelPoint[] =>
    Array.from({ length: count * 2 }, (_, step) => rim(step, count * 2, step % 2 ? inner : 1));

  switch (kind) {
    case 'triangle':
      return [point(roundAway(cx), rect.y), point(right, bottom), point(rect.x, bottom)];
    case 'rightTriangle':
      return [point(rect.x, rect.y), point(right, bottom), point(rect.x, bottom)];
    case 'diamond':
      return regular(4);
    case 'pentagon':
      return regular(5);
    case 'hexagon':
      return regular(6);
    // 0.382 is the classic five-point ratio; six points read better slightly fuller.
    case 'star5':
      return star(5, 0.382);
    case 'star6':
      return star(6, 0.5);
    default:
      return [];
  }
}
