import { describe, expect, it } from 'vitest';
import type { PaintEngine, PixelPoint, ToolSettings } from '../src/index.ts';
import {
  BLACK,
  Bitmap,
  COLOUR_BLACK,
  WHITE,
  colourToPixel,
  redOf,
  slantedNib,
} from '../src/index.ts';
import { at, click, countWhere, drag, engineWith, hex } from './helpers.ts';

// The tips the pencil and the brush share, and the pencil when it is wider than a pixel.

type Tool = Partial<ToolSettings>;
const pencil = (pencilShape: ToolSettings['pencilShape'], pencilSize: number): Tool => ({
  tool: 'pencil',
  pencilShape,
  pencilSize,
});
const SLANTS = ['slash', 'backslash'] as const;

/** From a point to the line from `a` to `b`. */
function distance(p: PixelPoint, a: PixelPoint, b: PixelPoint): number {
  const [vx, vy] = [b.x - a.x, b.y - a.y];
  const along = ((p.x - a.x) * vx + (p.y - a.y) * vy) / (vx * vx + vy * vy || 1);
  const t = Math.min(1, Math.max(0, along));
  return Math.hypot(p.x - a.x - t * vx, p.y - a.y - t * vy);
}

const rowsOf = ({ canvas }: PaintEngine): string[] =>
  Array.from({ length: canvas.height }, (_, y) =>
    Array.from({ length: canvas.width }, (_x, x) =>
      canvas.pixelAt(x, y) === WHITE ? '.' : '#',
    ).join(''),
  );

/** How many separate marks there are, counting pixels that touch at a corner as one. */
function islands({ canvas }: PaintEngine): number {
  const { width, height } = canvas;
  const left = new Set<number>();
  canvas.words.forEach((pixel, i) => {
    if (pixel !== WHITE) left.add(i);
  });
  let count = 0;
  for (const start of left) {
    count += 1;
    const open = [start];
    while (open.length > 0) {
      const i = open.pop()!;
      if (!left.delete(i)) continue;
      const [x, y] = [i % width, Math.trunc(i / width)];
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          open.push(ny * width + nx);
        }
      }
    }
  }
  return count;
}

const ZIGZAG = [at(20, 20), at(180, 34), at(24, 60), at(170, 170), at(172, 20), at(90, 180)];

describe('A calligraphy tip', () => {
  it('stands as a thin line from corner to corner of its size', () => {
    const drawn = (tool: Tool): string[] => {
      const engine = engineWith(tool, 8);
      click(engine, at(4, 4));
      return rowsOf(engine);
    };
    const falling = Array.from({ length: 8 }, (_, y) => `${'.'.repeat(y)}#`.padEnd(8, '.'));
    expect(drawn(pencil('backslash', 8))).toEqual(falling);
    expect(drawn(pencil('slash', 8))).toEqual(falling.toReversed());
    const brush = { tool: 'brush', brushSize: 8, smoothEdges: false } as const;
    expect(drawn({ ...brush, brushShape: 'slash' })).toEqual(falling.toReversed());
  });

  it.each(SLANTS)('covers what a %s nib passes over, and no more', (shape) => {
    for (const [size, to] of [
      [9, at(70, 41)],
      [14, at(12, 60)],
      [14, at(60, 13)],
      [27, at(16, 66)],
      [5, at(66, 66)],
    ] as const) {
      const from = at(30, 30);
      const engine = engineWith(pencil(shape, size), 90);
      drag(engine, [from, to]);
      const { end, thickness } = slantedNib(shape, size);
      const shift = size % 2 === 0 ? 0.5 : 0;
      for (let y = 0; y < 90; y++) {
        for (let x = 0; x < 90; x++) {
          let nearest = Infinity;
          for (let i = 0; i <= 120; i++) {
            const cx = from.x - shift + ((to.x - from.x) * i) / 120;
            const cy = from.y - shift + ((to.y - from.y) * i) / 120;
            const [a, b] = [
              { x: cx - end.x, y: cy - end.y },
              { x: cx + end.x, y: cy + end.y },
            ];
            nearest = Math.min(nearest, distance({ x, y }, a, b));
          }
          // Between two of the 120 places the nib is up to a quarter pixel nearer.
          const isInked = engine.canvas.pixelAt(x, y) === BLACK;
          const where = `size ${size}, ${x}, ${y}: ${nearest}`;
          if (nearest <= thickness / 2) expect(isInked, where).toBe(true);
          else if (nearest > thickness / 2 + 0.25) expect(isInked, where).toBe(false);
        }
      }
    }
  });

  it.each(SLANTS)('leaves no gap in a fast %s stroke or at a sharp turn', (shape) => {
    for (const size of [2, 3, 8, 28]) {
      for (const tool of [
        pencil(shape, size),
        { tool: 'brush', brushShape: shape, brushSize: size, smoothEdges: false },
        { tool: 'brush', brushShape: shape, brushSize: size },
      ] as Tool[]) {
        const engine = engineWith(tool, 210);
        drag(engine, ZIGZAG);
        expect(islands(engine), `${tool.tool} ${size}`).toBe(1);
        // Along the nib it is at its thinnest: one unbroken line of pixels.
        const thin = engineWith(tool, 60);
        const ends = shape === 'slash' ? [at(8, 50), at(50, 8)] : [at(8, 8), at(50, 50)];
        drag(thin, ends);
        for (const row of rowsOf(thin)) expect(row.match(/#+/g)?.length ?? 1).toBe(1);
        expect(islands(thin)).toBe(1);
      }
    }
  });

  it('is thin along the nib and wide across it', () => {
    const inkOf = (shape: 'slash' | 'backslash'): number => {
      const engine = engineWith({ tool: 'brush', brushShape: shape, brushSize: 21 }, 120);
      drag(engine, [at(30, 90), at(90, 30)]);
      return countWhere(engine.canvas, (p) => redOf(p) < 128);
    };
    expect(inkOf('backslash')).toBeGreaterThan(5 * inkOf('slash'));
  });
});

describe('A pencil wider than a pixel', () => {
  const SHAPES = ['round', 'square', ...SLANTS] as const;

  it('at 1 px is the pencil it was, whatever its tip', () => {
    const plain = engineWith({ tool: 'pencil' }, 210);
    drag(plain, ZIGZAG);
    for (const shape of SHAPES) {
      const engine = engineWith(pencil(shape, 1), 210);
      drag(engine, ZIGZAG);
      expect(engine.canvas.equals(plain.canvas), shape).toBe(true);
    }
    // One pixel in each column of its longest line, and nothing in between.
    const line = engineWith({ tool: 'pencil' }, 40);
    drag(line, [at(3, 5), at(36, 17)]);
    expect(countWhere(line.canvas, (p) => p === BLACK)).toBe(34);
    expect(countWhere(line.canvas, (p) => p !== WHITE)).toBe(34);
  });

  it('draws straight from sample to sample, as wide as it says', () => {
    const path = [at(20, 20), at(60, 32), at(30, 70)];
    const engine = engineWith(pencil('round', 9), 90);
    drag(engine, path);
    for (let y = 0; y < 90; y++) {
      for (let x = 0; x < 90; x++) {
        const p = { x, y };
        const near = Math.min(distance(p, path[0]!, path[1]!), distance(p, path[1]!, path[2]!));
        // A hard round tip leaves its last quarter pixel out, as it always has.
        expect(engine.canvas.pixelAt(x, y) === BLACK, `${x}, ${y}: ${near}`).toBe(near <= 4.25);
      }
    }
  });

  it.each(SHAPES)('has hard edges with a %s tip, also where Edges is smooth', (shape) => {
    const engine = engineWith({ ...pencil(shape, 11), smoothEdges: true }, 210);
    engine.colours = { foreground: hex('CC3300'), background: hex('0044CC') };
    drag(engine, ZIGZAG);
    const red = colourToPixel(hex('CC3300'));
    expect(countWhere(engine.canvas, (p) => p !== WHITE && p !== red)).toBe(0);
    expect(countWhere(engine.canvas, (p) => p === red)).toBeGreaterThan(500);
    drag(engine, ZIGZAG, 'secondary');
    expect(countWhere(engine.canvas, (p) => p === red)).toBe(0);
  });

  it.each(SHAPES)('is one step with a %s tip, exact to undo, and gone with Escape', (shape) => {
    const engine = engineWith(pencil(shape, 7), 60);
    engine.canvas.fill({ x: 10, y: 10, width: 9, height: 30 }, 0xff2040a0);
    const before = engine.canvas.clone();
    drag(engine, [at(5, 5), at(50, 40), at(12, 50)]);
    expect(engine.undoStack.undoCount).toBe(1);
    expect(engine.undoStack.undoActionName).toBe('Pencil');
    engine.undo();
    expect(engine.canvas.equals(before)).toBe(true);
    engine.beginStroke(at(5, 5));
    engine.continueStroke(at(50, 40));
    engine.cancelStroke();
    expect(engine.canvas.equals(before)).toBe(true);
    drag(engine, [at(200, 200), at(260, 200)]);
    expect(engine.undoStack.canUndo).toBe(false);
  });

  it('is the same drawing from either end', () => {
    for (const shape of SHAPES) {
      for (const size of [2, 5, 6]) {
        for (let dx = -9; dx <= 9; dx += 3) {
          const there = engineWith(pencil(shape, size), 40);
          drag(there, [at(20, 12), at(20 + dx, 25)]);
          const back = engineWith(pencil(shape, size), 40);
          drag(back, [at(20 + dx, 25), at(20, 12)]);
          expect(back.canvas.equals(there.canvas), `${shape} ${size}, ${dx}`).toBe(true);
        }
      }
    }
  });

  it('leaves the size and the tip of the brush alone, and the other way round', () => {
    const wide = engineWith({ ...pencil('square', 7), brushSize: 40, brushShape: 'soft' }, 60);
    const plain = engineWith(pencil('square', 7), 60);
    for (const engine of [wide, plain]) drag(engine, [at(20, 20), at(40, 30)]);
    expect(wide.canvas.equals(plain.canvas)).toBe(true);
    expect(new Bitmap(60, 60, WHITE).equals(plain.canvas)).toBe(false);
    wide.colours = { foreground: COLOUR_BLACK, background: COLOUR_BLACK };
    wide.updateSettings({ tool: 'brush', brushSize: 3, brushShape: 'round' });
    expect(wide.settings).toMatchObject({ pencilSize: 7, pencilShape: 'square' });
  });
});
