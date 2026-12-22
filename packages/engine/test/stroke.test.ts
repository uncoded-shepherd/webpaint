import { describe, expect, it } from 'vitest';
import type { Bitmap, PaintEngine, PixelPoint, ToolSettings } from '../src/index.ts';
import { COLOUR_BLACK, COLOUR_WHITE, WHITE, paintColour, redOf, rgba8 } from '../src/index.ts';
import { catmullRom } from '../src/pixels/raster.ts';
import type { Tip } from '../src/pixels/sweep.ts';
import { slantedNib, softCoverage, sweepTip } from '../src/pixels/sweep.ts';
import { StrokePath } from '../src/tools/strokePath.ts';
import { at, click, countWhere, drag, engineWith, sameOutside } from './helpers.ts';

type Tool = Partial<ToolSettings>;

const TIPS: Readonly<Record<string, Tool>> = {
  round: { tool: 'brush', brushShape: 'round' },
  square: { tool: 'brush', brushShape: 'square' },
  soft: { tool: 'brush', brushShape: 'soft' },
  slash: { tool: 'brush', brushShape: 'slash' },
  backslash: { tool: 'brush', brushShape: 'backslash' },
  highlighter: { tool: 'highlighter', highlighterColour: null, highlighterOpacity: 1 },
  eraser: { tool: 'eraser' },
};
const tipNames = Object.keys(TIPS);

const HALF_BLACK = paintColour(0, 0, 0, 0.5);

/** Every tool that marks along the pointer, laying half a coat of black on white. */
const HALF_COATS: Readonly<Record<string, Tool>> = {
  pencil: { tool: 'pencil' },
  widePencil: { tool: 'pencil', pencilShape: 'round' },
  slashPencil: { tool: 'pencil', pencilShape: 'slash' },
  round: { tool: 'brush', brushShape: 'round' },
  square: { tool: 'brush', brushShape: 'square' },
  soft: { tool: 'brush', brushShape: 'soft' },
  slash: { tool: 'brush', brushShape: 'slash' },
  backslash: { tool: 'brush', brushShape: 'backslash' },
  highlighter: { tool: 'highlighter', highlighterColour: null, highlighterOpacity: 0.5 },
  eraser: { tool: 'eraser' },
  clone: { tool: 'clone', cloneMode: 'clone', cloneOpacity: 0.5 },
};
const coatNames = Object.keys(HALF_COATS);
/** An even slanted nib passes between the pixels at the pointer, and lays no full coat there. */
const evenSize = (name: string): number => (name.includes('slash') ? 7 : 6);

/** How wide a slanted nib draws in a direction. */
function slantedWidth(shape: 'slash' | 'backslash', size: number, dx: number, dy: number): number {
  const { end, thickness } = slantedNib(shape, size);
  return (2 * Math.abs(end.x * dy - end.y * dx)) / Math.hypot(dx, dy) + thickness;
}

/** White, with black far to the right for the clone tool to read. The stripe is red. */
function halfCoat(
  name: string,
  brushSize: number,
  hasStripe = false,
  more: Tool = {},
): PaintEngine {
  const engine = engineWith(
    { ...HALF_COATS[name], brushSize, pencilSize: name === 'pencil' ? 1 : brushSize, ...more },
    400,
    120,
  );
  engine.canvas.fill({ x: 200, y: 0, width: 200, height: 120 }, rgba8(0, 0, 0));
  if (hasStripe) engine.canvas.fill({ x: 45, y: 0, width: 9, height: 120 }, rgba8(200, 30, 30));
  engine.colours =
    name === 'highlighter'
      ? { foreground: COLOUR_BLACK, background: COLOUR_WHITE }
      : { foreground: HALF_BLACK, background: HALF_BLACK };
  if (name === 'clone') {
    engine.setCloneSource(at(250, 50));
    engine.beginStroke(at(50, 50));
    engine.endStroke();
    engine.undo();
  }
  return engine;
}

/** How dark a pixel is, 0 to 1: the coverage of black on white. */
const dark = (canvas: Bitmap, x: number, y: number): number =>
  (255 - redOf(canvas.pixelAt(x, y) ?? WHITE)) / 255;

const blackOnWhite = (tool: Tool, width: number, height = width): PaintEngine => {
  const engine = engineWith(tool, width, height);
  const isEraser = tool.tool === 'eraser';
  engine.colours = {
    foreground: isEraser ? COLOUR_WHITE : COLOUR_BLACK,
    background: isEraser ? COLOUR_BLACK : COLOUR_WHITE,
  };
  return engine;
};

/** The pixels a pointer reports on its way along `path`, `count` of them. */
const samples = (count: number, path: (t: number) => PixelPoint): PixelPoint[] =>
  Array.from({ length: count }, (_, i) => {
    const { x, y } = path(i / (count - 1));
    return at(Math.round(x), Math.round(y));
  });

/**
 * How far the two edges of a stroke from `a` to `b` pass from those of a perfect
 * one, in pixels, away from its ends. Each line of pixels across the stroke gives
 * the middle and the width of what is inked there.
 */
function edgeError(
  canvas: Bitmap,
  a: PixelPoint,
  b: PixelPoint,
  width: number,
  shift: number,
  margin: number,
): number {
  const isWide = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
  const [from, to] = isWide ? [a.x, b.x] : [a.y, b.y];
  const slope = isWide ? (b.y - a.y) / (b.x - a.x) : (b.x - a.x) / (b.y - a.y);
  const across = Math.sqrt(1 + slope * slope);
  let most = 0;
  for (let i = Math.ceil(Math.min(from, to) + margin); i <= Math.max(from, to) - margin; i++) {
    let ink = 0;
    let moment = 0;
    for (let j = 0; j < (isWide ? canvas.height : canvas.width); j++) {
      const value = isWide ? dark(canvas, i, j) : dark(canvas, j, i);
      ink += value;
      moment += value * j;
    }
    const middle = (isWide ? a.y : a.x) - shift + (i - (from - shift)) * slope;
    const off = Math.abs(moment / ink - middle) / across;
    most = Math.max(most, off + Math.abs(ink / across - width) / 2);
  }
  return most;
}

/** All the ink across a soft stroke, as a part of its size. */
const softWidth =
  Array.from({ length: 1000 }, (_, i) => softCoverage(((i + 0.5) / 1000) ** 2)).reduce(
    (sum, value) => sum + value,
  ) / 1000;

describe('The edge of a stroke', () => {
  const ANGLES = Array.from({ length: 23 }, (_, i) => i * 8 + 1.5);

  // The pointer only says which pixel it is over, half a pixel off the line at worst.
  it.each(tipNames)(
    'A slanted %s stroke stays within a quarter pixel of the line',
    (name) => {
      let worst = '';
      let most = 0;
      for (const size of [1, 2, 3, 8, 14, 29, 96]) {
        if (name === 'highlighter' && size < 4) continue;
        for (const angle of ANGLES) {
          const radians = (angle * Math.PI) / 180;
          const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
          const engine = blackOnWhite({ ...TIPS[name], brushSize: size }, 320);
          const a = at(Math.round(160 - 90 * cos), Math.round(160 - 90 * sin));
          const b = at(Math.round(160 + 90 * cos), Math.round(160 + 90 * sin));
          drag(
            engine,
            samples(91, (t) => at(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)),
          );
          const length = Math.hypot(b.x - a.x, b.y - a.y);
          const isSquare = name === 'square' || name === 'eraser' || name === 'highlighter';
          const width =
            name === 'slash' || name === 'backslash'
              ? slantedWidth(name, size, b.x - a.x, b.y - a.y)
              : isSquare
                ? (size * (Math.abs(b.x - a.x) + Math.abs(b.y - a.y))) / length
                : name === 'soft' && size > 2
                  ? size === 3
                    ? 2
                    : size * softWidth
                  : size;
          const shift = size % 2 === 0 ? 0.5 : 0;
          const error = edgeError(engine.canvas, a, b, width, shift, size * 0.75 + 2);
          if (error > most) {
            most = error;
            worst = `size ${size} at ${angle} degrees: ${error}`;
          }
        }
      }
      expect(most, worst).toBeLessThan(0.25);
    },
    30_000,
  );

  it('With hard edges it stays within a pixel, and has no half tones', () => {
    for (const [name, tool] of Object.entries(TIPS)) {
      if (name === 'soft') continue;
      const engine = blackOnWhite({ ...tool, brushSize: 14, smoothEdges: false }, 200);
      drag(
        engine,
        samples(61, (t) => at(30 + 140 * t, 70 + 50 * t)),
      );
      expect(countWhere(engine.canvas, (p) => redOf(p) !== 0 && redOf(p) !== 255)).toBe(0);
      const length = Math.hypot(140, 50);
      const width =
        name === 'round'
          ? 14
          : name === 'slash' || name === 'backslash'
            ? slantedWidth(name, 14, 140, 50)
            : (14 * 190) / length;
      const error = edgeError(engine.canvas, at(30, 70), at(170, 120), width, 0.5, 14);
      expect(error, name).toBeLessThan(1);
    }
  });

  // Pixel art depends on these: every one is as it was when hard edges were first drawn.
  const HARD_ROUND = `
    ...###............
    ..########........
    ..#########.......
    ..##########......
    ...###########....
    .......########...
    .........#######..
    ..........######..
    ...........#####..
    ............###...`;
  const HARD_SQUARE = `
    ..########........
    ..##########......
    ..###########.....
    ..############....
    ..#############...
    .....###########..
    .......#########..
    ........########..
    .........#######..
    ..........######..`;
  it.each(['round', 'square', 'eraser', 'highlighter'])(
    'Hard edges give the %s exactly these pixels',
    (name) => {
      const engine = blackOnWhite({ ...TIPS[name], brushSize: 5, smoothEdges: false }, 18, 12);
      drag(engine, [at(4, 3), at(8, 4), at(13, 8)]);
      const rows = Array.from({ length: 10 }, (_, row) =>
        Array.from({ length: 18 }, (_, x) => {
          const value = redOf(engine.canvas.pixelAt(x, row + 1)!);
          return value === 0 ? '#' : value === 255 ? '.' : '?';
        }).join(''),
      );
      const wanted = name === 'round' ? HARD_ROUND : HARD_SQUARE;
      expect(rows).toEqual(wanted.trim().split(/\s+/));
      expect(countWhere(engine.canvas, (p) => p !== WHITE)).toBe(
        rows.join('').replaceAll('.', '').length,
      );
    },
  );

  it('A soft stroke fades evenly over most of its width, and a round one only at its rim', () => {
    const across = (name: string): number[] => {
      const engine = blackOnWhite({ ...TIPS[name], brushSize: 41 }, 160, 80);
      drag(engine, [at(30, 40), at(130, 40)]);
      return Array.from({ length: 24 }, (_, i) => dark(engine.canvas, 80, 40 + i));
    };
    const soft = across('soft');
    expect(soft[0], 'solid in the middle').toBe(1);
    expect(soft[21], 'no wider than its size').toBe(0);
    expect(soft[15], 'about half at three quarters of the way').toBeCloseTo(0.5, 1);
    const steps = soft.slice(1).map((value, i) => soft[i]! - value);
    expect(Math.min(...steps), 'never darker further out').toBeGreaterThanOrEqual(0);
    expect(Math.max(...steps), 'no rim').toBeLessThan(0.12);
    const partial = (values: number[]): number => values.filter((v) => v > 0 && v < 1).length;
    expect(partial(soft)).toBeGreaterThan(13);
    expect(partial(across('round'))).toBeLessThanOrEqual(1);
  });

  it('A small soft brush still leaves a mark one can see', () => {
    for (const size of [1, 2, 3]) {
      const engine = blackOnWhite({ ...TIPS.soft, brushSize: size }, 20);
      click(engine, at(10, 10));
      expect(dark(engine.canvas, 10, 10), `${size} px`).toBeGreaterThan(0.5);
    }
  });
});

describe('The same path in few samples or many', () => {
  const most = (a: Bitmap, b: Bitmap): number => {
    let value = 0;
    for (let y = 0; y < a.height; y++) {
      for (let x = 0; x < a.width; x++) {
        value = Math.max(value, Math.abs(dark(a, x, y) - dark(b, x, y)));
      }
    }
    return value;
  };
  const drawn = (tool: Tool, count: number, path: (t: number) => PixelPoint): Bitmap => {
    const engine = blackOnWhite({ ...tool, brushSize: 14 }, 260, 160);
    drag(engine, samples(count, path));
    return engine.canvas;
  };

  it.each(tipNames)('A line in 5 or 500 samples gives nearly the same %s stroke', (name) => {
    const line = (t: number): PixelPoint => at(30 + 200 * t, 40 + 60 * t);
    const few = drawn(TIPS[name]!, 5, line);
    for (const count of [41, 500]) {
      const off = most(few, drawn(TIPS[name]!, count, line));
      expect(off, `${count} samples`).toBeLessThan(0.3);
    }
  });

  it('So does an arc', () => {
    const arc = (t: number): PixelPoint =>
      at(130 + 90 * Math.cos(Math.PI * (1 + t)), 130 + 90 * Math.sin(Math.PI * (1 + t)));
    const many = drawn(TIPS.round!, 500, arc);
    const off = most(many, drawn(TIPS.round!, 13, arc));
    expect(off).toBeLessThan(0.5);
  });
});

describe('One stroke is one coat', () => {
  // Half of black over white.
  const isHalf = (value: number): boolean => Math.abs(value - 0.5) < 0.01;

  it.each(coatNames)('A click with half a coat of %s lays it once', (name) => {
    for (const size of [evenSize(name), 13]) {
      const engine = halfCoat(name, size);
      click(engine, at(50, 50));
      expect(isHalf(dark(engine.canvas, 50, 50)), String(dark(engine.canvas, 50, 50))).toBe(true);
      for (let y = 30; y < 70; y++) {
        for (let x = 30; x < 70; x++) expect(dark(engine.canvas, x, y)).toBeLessThan(0.51);
      }
      // And a press and release without a move is the same mark.
      const pressed = halfCoat(name, size);
      pressed.beginStroke(at(50, 50));
      pressed.endStroke();
      expect(pressed.canvas.equals(engine.canvas)).toBe(true);
    }
  });

  it.each(coatNames)('%s is as light at the end, and where it crosses itself', (name) => {
    const engine = halfCoat(name, evenSize(name));
    const loop = [at(30, 40), at(90, 40), at(90, 80), at(60, 80), at(60, 20), at(60, 90)];
    engine.beginStroke(loop[0]!);
    for (const p of loop.slice(1)) engine.continueStroke(p);
    engine.endStroke(loop.at(-1));
    let deepest = 0;
    for (let y = 0; y < 120; y++) {
      for (let x = 0; x < 150; x++) deepest = Math.max(deepest, dark(engine.canvas, x, y));
    }
    expect(isHalf(deepest), String(deepest)).toBe(true);
    for (const p of [at(60, 40), at(60, 90)]) {
      expect(isHalf(dark(engine.canvas, p.x, p.y)), JSON.stringify(p)).toBe(true);
    }
  });

  it('Letting go of the spray can is not another puff', () => {
    const spray = (): PaintEngine => engineWith({ tool: 'spray', spraySize: 20 }, 60);
    const clicked = spray();
    click(clicked, at(30, 30));
    const pressed = spray();
    pressed.beginStroke(at(30, 30));
    pressed.endStroke();
    expect(countWhere(pressed.canvas, (p) => p !== WHITE)).toBeGreaterThan(0);
    expect(clicked.canvas.equals(pressed.canvas)).toBe(true);
  });

  it('A second stroke is a second coat', () => {
    const engine = halfCoat('round', 6);
    click(engine, at(50, 50));
    click(engine, at(50, 50));
    expect(dark(engine.canvas, 50, 50)).toBeCloseTo(0.75, 1);
  });
});

describe('Keeping track of a stroke', () => {
  const TOOLS = { ...HALF_COATS, soften: { tool: 'clone', cloneMode: 'soften' } } as const;

  it.each(Object.keys(TOOLS))('%s reports every pixel it changes, and undoes exactly', (name) => {
    // The stripe is something for soften to blur.
    const engine = halfCoat(name, 14, true, TOOLS[name as keyof typeof TOOLS]);
    const start = engine.canvas.clone();
    let shown = start.clone();
    const path = samples(40, (t) => at(20 + 120 * t, 60 + 40 * Math.sin(9 * t)));
    const calls = [
      () => engine.beginStroke(path[0]!),
      ...path.slice(1).map((p) => () => engine.continueStroke(p)),
      () => engine.endStroke(at(145, 20)),
    ];
    for (const call of calls) {
      const dirty = call();
      expect(sameOutside(engine.canvas, shown, dirty)).toBe(true);
      shown = engine.canvas.clone();
    }
    expect(shown.equals(start)).toBe(false);
    expect(sameOutside(shown, start, engine.undo())).toBe(true);
    expect(engine.canvas.equals(start)).toBe(true);
    engine.redo();
    expect(engine.canvas.equals(shown)).toBe(true);
    engine.undo();
    expect(engine.undoStack.canUndo).toBe(false);
  });

  it('The stroke is under the pointer at every move', () => {
    const engine = blackOnWhite({ ...TIPS.round, brushSize: 6 }, 200, 120);
    const path = samples(50, (t) => at(20 + 150 * t, 60 + 40 * Math.sin(8 * t)));
    engine.beginStroke(path[0]!);
    for (const p of path.slice(1)) {
      engine.continueStroke(p);
      expect(dark(engine.canvas, p.x, p.y)).toBe(1);
    }
    const last = engine.canvas.clone();
    engine.endStroke(path.at(-1));
    expect(engine.canvas.equals(last)).toBe(true);
  });

  it('A pencil line is the same drawn from either end', () => {
    for (let dx = -9; dx <= 9; dx++) {
      for (let dy = 0; dy <= 9; dy++) {
        const [a, b] = [at(12, 5), at(12 + dx, 5 + dy)];
        const there = blackOnWhite({ tool: 'pencil' }, 24);
        drag(there, [a, b]);
        const back = blackOnWhite({ tool: 'pencil' }, 24);
        drag(back, [b, a]);
        expect(back.canvas.equals(there.canvas), `${dx}, ${dy}`).toBe(true);
      }
    }
  });

  it('Erasing blank canvas is a step, and off the canvas it is none', () => {
    const engine = engineWith({ tool: 'eraser', brushSize: 14 }, 60);
    drag(engine, [at(90, 90), at(140, 90)]);
    expect(engine.undoStack.canUndo).toBe(false);
    drag(engine, [at(10, 10), at(40, 40)]);
    expect(engine.undoStack.undoCount).toBe(1);
  });
});

describe('The path through the samples', () => {
  const line = (points: readonly PixelPoint[]): PixelPoint[] => {
    const path = new StrokePath();
    const out: PixelPoint[] = [];
    let open: readonly PixelPoint[] = [];
    for (const p of points) {
      const pieces = path.add(p);
      if (!pieces) continue;
      expect(pieces.open[0]).toEqual(pieces.settled.at(-1));
      if (out.length > 0) expect(pieces.settled[0]).toEqual(out.at(-1));
      out.push(...(out.length > 0 ? pieces.settled.slice(1) : pieces.settled));
      ({ open } = pieces);
    }
    return [...out, ...open.slice(1)];
  };
  const distanceTo = (p: PixelPoint, points: readonly PixelPoint[]): number =>
    Math.min(
      ...points.slice(1).map((b, i) => {
        const a = points[i]!;
        const [vx, vy] = [b.x - a.x, b.y - a.y];
        const t = ((p.x - a.x) * vx + (p.y - a.y) * vy) / (vx * vx + vy * vy || 1);
        const s = Math.min(1, Math.max(0, t));
        return Math.hypot(p.x - a.x - s * vx, p.y - a.y - s * vy);
      }),
    );

  it('It starts and ends on a sample and passes the others within a pixel', () => {
    const corners = [at(10, 10), at(60, 13), at(61, 60), at(20, 30), at(90, 90), at(90, 20)];
    for (const step of [1, 3, 8]) {
      const points = corners.slice(1).flatMap((b, i) => {
        const a = corners[i]!;
        const count = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step) + 1;
        return samples(count, (t) => at(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t));
      });
      const drawn = line(points);
      expect(drawn[0]).toEqual(points[0]);
      expect(drawn.at(-1)).toEqual(points.at(-1));
      const far = Math.max(...points.map((p) => distanceTo(p, drawn)));
      expect(far).toBeLessThan(1.05);
    }
  });

  it('A pointer that has not moved adds nothing', () => {
    const path = new StrokePath();
    expect(path.add(at(4, 4))).toEqual({ settled: [at(4, 4)], open: [at(4, 4)] });
    expect(path.add(at(4, 4))).toBeNull();
  });

  it('The curve does not swing out at a short piece between long ones', () => {
    const points = catmullRom(at(0, 0), at(100, 0), at(104, 4), at(104, 100));
    expect(points.length).toBeGreaterThan(1);
    for (const p of points) {
      expect(p.x).toBeLessThan(105);
      expect(p.y).toBeGreaterThan(-1);
    }
  });

  it('A long piece after a sharp turn stays near the straight line', () => {
    const corner = catmullRom(at(200, 0), at(100, 0), at(100, 200), undefined);
    expect(Math.min(...corner.map(({ x }) => x))).toBeGreaterThan(91);
    // And a gentle turn is still round: the middle of a tenth of a circle.
    const on = (i: number): PixelPoint => {
      const angle = (i * Math.PI) / 5;
      return at(100 * Math.cos(angle), 100 * Math.sin(angle));
    };
    for (const { x, y } of catmullRom(on(0), on(1), on(2), on(3))) {
      expect(Math.abs(Math.hypot(x, y) - 100)).toBeLessThan(0.5);
    }
  });

  it('No trace is left of an end that later samples moved', () => {
    const engine = blackOnWhite({ ...TIPS.round, brushSize: 3 }, 120);
    const tip: Tip = { shape: 'round', size: 3, isHard: false };
    const path = new StrokePath();
    const settled = { values: new Uint8Array(120 * 120), width: 120, height: 120 };
    const lay = (map: typeof settled, points: readonly PixelPoint[]): void => {
      points.forEach((p, i) => sweepTip(map, tip, points[i - 1] ?? p, p));
    };
    samples(120, (t) => at(60 + 45 * Math.cos(11 * t), 60 + 45 * Math.sin(17 * t))).forEach(
      (p, i) => {
        if (i === 0) engine.beginStroke(p);
        else engine.continueStroke(p);
        const pieces = path.add(p);
        if (!pieces) return;
        if (pieces.settled.length > 1) lay(settled, pieces.settled);
        const whole = { ...settled, values: settled.values.slice() };
        lay(whole, pieces.open);
        const shown = Uint8Array.from(engine.canvas.words, (pixel) => 255 - redOf(pixel));
        expect(shown.every((value, k) => value === whole.values[k])).toBe(true);
      },
    );
  });
});

describe('Sweeping a tip', () => {
  const swept = (tip: Tip, points: readonly PixelPoint[]): Uint8Array => {
    const map = { values: new Uint8Array(60 * 60), width: 60, height: 60 };
    for (let i = 1; i < points.length; i++) sweepTip(map, tip, points[i - 1]!, points[i]!);
    return map.values;
  };

  it.each(['round', 'square', 'soft', 'rimmed', 'slash', 'backslash'] as const)(
    'Pieces of a %s line join without a mark',
    (shape) => {
      for (const size of [1, 2, 5, 14]) {
        const tip: Tip = { shape, size, isHard: false };
        const whole = swept(tip, [at(12, 14), at(44, 34)]);
        const pieces = swept(
          tip,
          Array.from({ length: 25 }, (_, i) => ({ x: 12 + (32 * i) / 24, y: 14 + (20 * i) / 24 })),
        );
        const off = Math.max(...whole.map((value, i) => Math.abs(value - pieces[i]!)));
        expect(off, `size ${size}`).toBeLessThanOrEqual(1);
      }
    },
  );

  it('A tip that stands still has its own shape and size', () => {
    const total = (tip: Tip): number =>
      swept(tip, [at(30, 30), at(30, 30)]).reduce((sum, value) => sum + value, 0) / 255;
    for (const size of [1, 2, 3, 14, 31]) {
      expect(total({ shape: 'square', size, isHard: false })).toBe(size * size);
      if (size > 2) {
        expect(
          total({ shape: 'round', size, isHard: false }) / (Math.PI * (size / 2) ** 2),
        ).toBeCloseTo(1, 1);
      }
    }
  });

  it('A click with the smallest round brushes is solid', () => {
    for (const size of [1, 2]) {
      const values = swept({ shape: 'round', size, isHard: false }, [at(30, 30), at(30, 30)]);
      expect(values.filter((value) => value === 255).length).toBe(size * size);
      expect(values.filter((value) => value > 0).length).toBe(size * size);
    }
  });

  it('It returns the rect of what rose, and nothing the second time', () => {
    const map = { values: new Uint8Array(60 * 60), width: 60, height: 60 };
    const tip: Tip = { shape: 'square', size: 4, isHard: true };
    expect(sweepTip(map, tip, at(20, 20), at(20, 20))).toEqual({
      x: 18,
      y: 18,
      width: 4,
      height: 4,
    });
    expect(sweepTip(map, tip, at(20, 20), at(20, 20)).width).toBe(0);
    expect(sweepTip(map, tip, at(-30, 20), at(-20, 20)).width).toBe(0);
  });
});
