// Our own icons, on a 20 by 20 grid, drawn with one line weight. `f` marks what
// is filled with the text color, `d` is stroked.

interface Drawing {
  readonly d?: string;
  readonly f?: string;
  /** Dashes, for what stands for a selection. */
  readonly dashes?: string;
}

const box = (x: number, y: number, w: number, h: number): string => `M${x} ${y}h${w}v${h}h${-w}z`;
const dot = (x: number, y: number, r: number): string =>
  `M${x - r} ${y}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0z`;

const DRAWINGS = {
  // Tools
  pencil: { d: 'M4 16l1-4 8.5-8.5a1.4 1.4 0 0 1 2 0l1 1a1.4 1.4 0 0 1 0 2L8 15zM12 5l3 3' },
  brush: {
    d: 'M16.5 3.5L9 10.5l1.500 1.500 7-7.500z M9 10.500c-3-.300-3.500 2-3.800 3.500-.200 1-1 1.700-2.200 2 3 1.200 7.500.700 7.500-4z',
  },
  highlighter: {
    d: 'M7 10.500l6.500-7 3.500 3.500-7 6.500zM7 10.500l-1.500 3 1.500 1.500 3-1.500M3 17.500h8',
  },
  spray: {
    d: `${box(7, 9.5, 8, 8)}M8 9.500l1-2h4l1 2M9.500 7.500V5h3v2.500`,
    f: [
      [6.5, 5],
      [4, 3.5],
      [4, 6.5],
      [1.8, 5],
      [1.8, 1.8],
      [1.8, 8.2],
    ]
      .map(([x, y]) => dot(x!, y!, 0.9))
      .join(''),
  },
  eraser: { d: 'M8 16.500l-4.500-4.500 8.500-8.500 5 5-8 8zM7.500 8l5 5M8 16.500h9' },
  clone: {
    d: 'M10 3a2.500 2.500 0 0 1 2.300 3.500c-.500 1-.800 2-.800 3.500h3.500a1.500 1.500 0 0 1 1.500 1.500V14h-13v-2.500A1.500 1.500 0 0 1 5 10h3.500c0-1.500-.300-2.500-.800-3.500A2.500 2.500 0 0 1 10 3zM4 17h12',
  },
  soften: {
    d: 'M10 3c3 3.700 4.500 6.200 4.500 8.500a4.500 4.500 0 0 1-9 0C5.500 9.200 7 6.700 10 3zM10 13.500a2 2 0 0 0 2-2',
  },
  shape: { d: `${box(3, 3, 9, 9)}M12 8.200a4.700 4.700 0 1 1-3.800 3.800` },
  text: { d: 'M4 6V4h12v2M10 4v12M7.500 16h5' },
  badge: { d: `${dot(10, 10, 7)}M8.500 8l2-1.500V13.500` },
  fill: {
    d: 'M8.500 4L3 9.500l5.500 5.500 6-6zM8.500 4L7 2.500M3.500 9.500h10.500M16.500 11.500c1 1.500 1.500 2.300 1.500 3.200a1.500 1.500 0 0 1-3 0c0-.900.500-1.700 1.500-3.200z',
  },
  eyedropper: {
    d: 'M11 6l3 3M12.500 7.500L6 14l-2.500 2.500M10.500 5.500L4.500 11.500 3.500 16.500 8.500 15.500l6-6M12 4.500c1-1.500 2.300-2 3.500-.800s.700 2.500-.800 3.500z',
  },
  select: { d: box(3.5, 3.5, 13, 13), dashes: '2.600 2.200' },
  pixelate: {
    d: box(3, 3, 14, 14),
    f: `${box(3, 3, 4.7, 4.7)}${box(12.3, 3, 4.7, 4.7)}${box(7.7, 7.7, 4.6, 4.6)}${box(3, 12.3, 4.7, 4.7)}${box(12.3, 12.3, 4.7, 4.7)}`,
  },
  spotlight: { d: `${box(2.5, 4, 15, 12)}`, f: 'M2.500 4h15v12h-15zM6 7v6h8V7z' },
  // Shapes
  line: { d: 'M4 16L16 4' },
  curve: { d: 'M3 14C6 3 12 17 17 6' },
  arrow: { d: 'M4 16L16 4M9 4h7v7' },
  rectangle: { d: box(3, 5, 14, 10) },
  roundedRectangle: { d: 'M6 5h8a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3z' },
  ellipse: { d: 'M3 10a7 5.200 0 1 0 14 0a7 5.200 0 1 0-14 0z' },
  triangle: { d: 'M10 4l7 12H3z' },
  rightTriangle: { d: 'M4 4l12 12H4z' },
  diamond: { d: 'M10 3l7 7-7 7-7-7z' },
  pentagon: { d: 'M10 3l7 5.200-2.700 8.300H5.700L3 8.200z' },
  hexagon: { d: 'M10 3l6 3.500v7L10 17l-6-3.500v-7z' },
  star5: {
    d: 'M10 2.800l2.100 4.700 5.100.500-3.800 3.500 1.100 5.100L10 14l-4.500 2.600 1.100-5.100L2.800 8l5.100-.500z',
  },
  star6: {
    d: 'M10 2.800l2.100 3.600h4.100L14.100 10l2.100 3.600h-4.100L10 17.200l-2.100-3.600H3.800L5.900 10 3.800 6.400h4.100z',
  },
  callout: { d: 'M5 4h10a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H9l-4 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z' },
  polygon: {
    d: 'M4 6l7-3 6 6-4 8-8-2z',
    f: `${dot(4, 6, 1.3)}${dot(11, 3, 1.3)}${dot(17, 9, 1.3)}${dot(13, 17, 1.3)}${dot(5, 15, 1.3)}`,
  },
  // Selection
  marqueeRectangle: { d: box(3.5, 5, 13, 10), dashes: '2.600 2' },
  marqueeEllipse: { d: 'M3.500 10a6.500 5 0 1 0 13 0a6.500 5 0 1 0-13 0z', dashes: '2.600 2' },
  lasso: {
    d: 'M7 13.500C4.500 12.800 3 11.300 3 9.200 3 6.300 6.100 4 10 4s7 2.300 7 5.200-3.100 5.100-7 5.100c-.600 0-1.100 0-1.600-.100M8.500 13a1.500 1.500 0 1 1-3 0 1.500 1.500 0 0 1 3 0zM7 14.500c.300 1.500-.500 2.500-2 3',
  },
  instantAlpha: { d: 'M4 16l7.500-7.500M13.500 3v3M12 4.500h3M16.500 8v2M15.500 9h2M8 4v2M7 5h2' },
  // Tips
  round: { f: dot(10, 10, 5.5) },
  square: { f: box(5, 5, 10, 10) },
  soft: { d: 'M4 10a6 6 0 1 0 12 0a6 6 0 1 0-12 0z', f: dot(10, 10, 3), dashes: '1.200 2' },
  slash: { f: 'M4.300 13.700l9.400-9.400 2 2-9.400 9.400z' },
  backslash: { f: 'M15.700 13.700L6.300 4.300l-2 2 9.400 9.400z' },
  // Lines
  solid: { d: 'M2.500 10h15' },
  dashed: { d: 'M2.500 10h15', dashes: '4 2.500' },
  dotted: { d: 'M3 10h15', dashes: '.100 3.500' },
  outline: { d: box(4, 4, 12, 12) },
  filled: { f: box(3.5, 3.5, 13, 13) },
  outlineAndFill: { d: box(3, 3, 14, 14), f: box(5.5, 5.5, 9, 9) },
  smooth: { d: 'M3 16C8 16 8 4 17 4' },
  pixels: { d: 'M3 16h4v-4h3V8h3V4h4' },
  // Text
  alignLeft: { d: 'M3 5h14M3 10h9M3 15h12' },
  alignCentre: { d: 'M3 5h14M5.500 10h9M4 15h12' },
  alignRight: { d: 'M3 5h14M8 10h9M5 15h12' },
  // Commands
  undo: { d: 'M7 4L3.500 7.500 7 11M3.500 7.500H12a4.500 4.500 0 0 1 0 9H8' },
  redo: { d: 'M13 4l3.500 3.500L13 11M16.500 7.500H8a4.500 4.500 0 0 0 0 9h4' },
  menu: { d: 'M3 5.500h14M3 10h14M3 14.500h14' },
  plus: { d: 'M10 4v12M4 10h12' },
  minus: { d: 'M4 10h12' },
  close: { d: 'M5 5l10 10M15 5L5 15' },
  check: { d: 'M4 10.500l4 4 8-9' },
  chevronRight: { d: 'M8 5l5 5-5 5' },
  chevronLeft: { d: 'M12 5l-5 5 5 5' },
  fit: { d: 'M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4' },
  swap: { d: 'M5 8V5h9M11.500 2.500L14 5l-2.500 2.500M15 12v3H6M8.500 12.500L6 15l2.500 2.500' },
  download: { d: 'M10 3v9M6 8.500l4 4 4-4M4 16.500h12' },
  signature: {
    d: 'M2.500 12.500c3-1 5.500-5.500 5-8-.300-1.600-2-1-2 1.500 0 3 1 6.500 2.500 6.500S10 10 11 10s.500 2 1.500 2 1-1.500 2-1.500 1 1.500 3 1.500M3 16.500h14',
  },
  lock: { d: `${box(5, 9, 10, 7.5)}M7 9V6.500a3 3 0 0 1 6 0V9` },
  unlock: { d: `${box(5, 9, 10, 7.5)}M7 9V6a3 3 0 0 1 5.800-1` },
  trash: { d: 'M4 6h12M8 6V4h4v2M5.500 6l.800 10.500h7.400L14.500 6' },
  restart: { d: 'M4 10a6 6 0 1 0 2-4.500M6.500 2.500V6H10' },
} as const satisfies Record<string, Drawing>;

export type IconName = keyof typeof DRAWINGS;

/** Decoration only: the control round it carries the name. */
export function Icon({ name, size = 20 }: { readonly name: IconName; readonly size?: number }) {
  const { d, f, dashes }: Drawing = DRAWINGS[name];
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
      {f && <path className="icon-fill" fillRule="evenodd" d={f} />}
      {d && <path className="icon-line" strokeDasharray={dashes} d={d} />}
    </svg>
  );
}
