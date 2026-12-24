import { describe, expect, it } from 'vitest';
import { PathSize, StepBudget, countPaths, watchCanvas } from '../src/pdfDrawing.ts';

const PLAIN = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const plain = () => PLAIN;
const PAGE = { width: 1224, height: 1584 };

const budget = (end = 10, now = 0) =>
  new StepBudget(
    end,
    (why) => new Error(why),
    () => now,
  );

/** `count` lines from top to bottom and back. */
function zigzag(count: number, height = 792): PathSize {
  const size = new PathSize();
  size.moveTo(0, 0);
  for (let i = 1; i <= count; i++) size.lineTo((i * 79) % 612, i % 2 ? height : 0);
  return size;
}

/** `count` short lines, one below the other and from the top again. */
function spread(count: number): PathSize {
  const size = new PathSize();
  for (let i = 0; i < count; i++) {
    size.moveTo((i * 79) % 612, (i * 0.37) % 792);
    size.lineTo(((i * 79) % 612) + 1, ((i * 0.37) % 792) + 0.3);
  }
  return size;
}

/** That many triangles of half of a page each. */
const mesh = (count: number) => ({
  coords: Array.from({ length: count }, () => [0, 0, 612, 0, 0, 792]).flat(),
  scaleX: 2,
  scaleY: 2,
});

describe('what one step of a PDF may cost', () => {
  it('counts the points of a mesh at the size they are drawn', () => {
    // One such triangle is a million points.
    expect(() => budget().mesh(mesh(300), 900)).not.toThrow();
    expect(() => budget().mesh(mesh(600), 1800)).toThrow('tooLarge');
    // Only the corners that are there, and only what is drawn.
    expect(() => budget().mesh(mesh(600), 900)).not.toThrow();
    expect(() => budget().mesh({ ...mesh(600), scaleX: 0.1, scaleY: 0.1 }, 1800)).not.toThrow();
    // Turned the other way round it is as large.
    expect(() => budget().mesh({ ...mesh(600), scaleY: -2 }, 1800)).toThrow('tooLarge');
  });

  it('lets a mesh of many small triangles through, and not one of no size at all', () => {
    const small = Array.from({ length: 200_000 }, (_, i) => [i % 600, 0, (i % 600) + 1, 0, i, 1]);
    const coords = small.map(([a, b, c, d, , f]) => [a!, b!, c!, d!, a!, f!]).flat();
    expect(() => budget().mesh({ coords, scaleX: 2, scaleY: 2 }, 600_000)).not.toThrow();
    expect(() =>
      budget().mesh({ coords: [0, 0, 1, 0, Number.NaN, 1], scaleX: 2, scaleY: 2 }, 3),
    ).toThrow('tooLarge');
  });

  it('counts the rows an outline crosses, more when overlaps cut holes', () => {
    expect(() => budget().fill(zigzag(5000), false, plain, PAGE)).not.toThrow();
    expect(() => budget().fill(zigzag(20_000), true, plain, PAGE)).toThrow('tooLarge');
    expect(() => budget().fill(zigzag(200_000), false, plain, PAGE)).toThrow('tooLarge');
    // A map: a million short pieces, all over the page.
    expect(() => budget().fill(spread(1_000_000), false, plain, PAGE)).not.toThrow();
    // What reaches far out of the canvas is not drawn there.
    expect(() => budget().fill(zigzag(300, 1e9), true, plain, PAGE)).not.toThrow();
    // Lying on its side, a line crosses rows by its width.
    const flat = new PathSize();
    for (let i = 0; i < 20_000; i++) flat.lineTo(i % 2 ? 792 : 0, 0);
    expect(() => budget().fill(flat, true, plain, PAGE)).not.toThrow();
    const turned = () => ({ ...PLAIN, a: 0, b: 1, c: -1, d: 0 });
    expect(() => budget().fill(flat, true, turned, PAGE)).toThrow('tooLarge');
  });

  it('counts the dashes of a line, and more for those of a curve', () => {
    const hairline = (dash: number[]) => ({ width: 0.5, dash });
    expect(() => budget().stroke(zigzag(1000), hairline([3, 3]), plain, PAGE)).not.toThrow();
    expect(() => budget().stroke(zigzag(1000), hairline([0.1]), plain, PAGE)).toThrow('tooLarge');
    const curved = () => {
      const size = zigzag(1000);
      size.curveTo(0, 0, 1, 1, 2, 2);
      return size;
    };
    expect(() => budget().stroke(zigzag(1000), hairline([0.4]), plain, PAGE)).not.toThrow();
    expect(() => budget().stroke(curved(), hairline([0.4]), plain, PAGE)).toThrow('tooLarge');
    // Even one short line can be cut into any number of them.
    expect(() => budget().stroke(zigzag(1), hairline([1e-9]), plain, PAGE)).toThrow('tooLarge');
  });

  it('counts the pieces of a wide line, as wide as it is on the canvas', () => {
    const million = zigzag(1_300_000, 0.1);
    const line = { width: 1, dash: [] };
    expect(() => budget().stroke(million, line, plain, PAGE)).not.toThrow();
    const large = () => ({ ...PLAIN, a: 4, d: 4 });
    expect(() => budget().stroke(million, line, large, PAGE)).toThrow('tooLarge');
  });

  it('counts the rows a wide line fills, for every piece and every dash', () => {
    const line = (width: number, dash: number[] = []) => ({ width, dash, join: 'round' as const });
    // Short lines in one place. Each is as high as the line is wide.
    const pile = zigzag(18_000, 0.5);
    const middle = () => ({ ...PLAIN, f: 790 });
    expect(() => budget().stroke(pile, line(8), middle, PAGE)).not.toThrow();
    expect(() => budget().stroke(pile, line(600), middle, PAGE)).toThrow('tooLarge');
    // As wide in the file, and narrow on the canvas.
    const small = () => ({ ...PLAIN, a: 0.01, d: 0.01 });
    expect(() => budget().stroke(pile, line(600), small, PAGE)).not.toThrow();
    // Lying next to each other they are not in each other's way.
    expect(() => budget().stroke(spread(100_000), line(8), plain, PAGE)).not.toThrow();
    // And what is above or below the canvas is not drawn.
    const away = () => ({ ...PLAIN, f: -5000 });
    expect(() => budget().stroke(pile, line(600), away, PAGE)).not.toThrow();
    const flat = new PathSize();
    flat.moveTo(0, 390);
    flat.lineTo(612, 390);
    expect(() => budget().stroke(flat, line(600, [3, 3]), plain, PAGE)).not.toThrow();
    expect(() => budget().stroke(flat, line(600, [0.03, 0.03]), plain, PAGE)).toThrow('tooLarge');
  });

  it('counts edges that begin in one place, which are put in order one by one', () => {
    const pile = (count: number) => zigzag(count, 0.5);
    const line = { width: 8, dash: [], join: 'round' as const };
    expect(() => budget().stroke(pile(20_000), line, plain, PAGE)).not.toThrow();
    expect(() => budget().stroke(pile(60_000), line, plain, PAGE)).toThrow('tooLarge');
    expect(() => budget().fill(pile(50_000), false, plain, PAGE)).not.toThrow();
    expect(() => budget().fill(pile(150_000), false, plain, PAGE)).toThrow('tooLarge');
    // As many side by side are a line of text, and most of that is past the right side.
    const text = new PathSize();
    for (let i = 0; i < 150_000; i++) text.lineTo(i, i % 2);
    expect(() => budget().fill(text, false, plain, PAGE)).not.toThrow();
    // One piece far away does not make room for the others.
    const away = pile(150_000);
    away.moveTo(0, 0);
    away.lineTo(0, 790);
    expect(() => budget().fill(away, false, plain, PAGE)).toThrow('tooLarge');
    // The next outline is counted on its own.
    const one = budget();
    expect(() => one.fill(pile(150_000), false, plain, PAGE)).toThrow('tooLarge');
    expect(() => one.fill(pile(50_000), false, plain, PAGE)).not.toThrow();
  });

  it('counts how far a sharp corner reaches, up and down', () => {
    // Back and forth between two points: every corner has a spike.
    const [upright, aside] = [new PathSize(), new PathSize()];
    for (let i = 0; i < 15_000; i++) {
      upright.lineTo(300 + (i % 97) / 10, 390 + (i % 2) * 100);
      aside.lineTo(300 + (i % 2) * 100, 390 + (i % 97) / 10);
    }
    const line = (miterLimit: number) => ({
      width: 120,
      dash: [],
      join: 'miter' as const,
      miterLimit,
    });
    expect(() => budget().stroke(upright, line(1), plain, PAGE)).not.toThrow();
    expect(() => budget().stroke(upright, line(1000), plain, PAGE)).toThrow('tooLarge');
    // Spikes that lie on their side cross few rows.
    expect(() => budget().stroke(aside, line(1000), plain, PAGE)).not.toThrow();
  });

  it('looks at the clock at every step, however small', () => {
    const late = budget(10, 11);
    expect(() => late.tick()).toThrow('tooLate');
    expect(() => late.fill(new PathSize(), false, plain, PAGE)).toThrow('tooLate');
    expect(() => late.text('a')).toThrow('tooLate');
  });

  it('adds up outlines made of others, at the size they come in', () => {
    const whole = new PathSize();
    whole.add(zigzag(10, 100), { a: 1, b: 0, c: 0, d: 3 });
    whole.add(zigzag(10, 100), { a: 0, b: 1, c: 1, d: 0 });
    expect(whole.pieces).toBe(22);
    // A side of 79 or, round the end, 533 for each piece.
    const { across } = zigzag(10, 100);
    expect(whole.down).toBe(3000 + across);
    expect(whole.across).toBe(across + 1000);
    // The corners go along: the last one lies on its side.
    expect([...whole.corners.slice(-2)]).toEqual([0, 790 - 612]);
  });
});

/** Stands in for the browser's own, which there is none of here. */
class NativePath {
  readonly calls: string[] = [];
  readonly from: unknown[];
  constructor(...from: unknown[]) {
    this.from = from;
  }
  moveTo(...args: number[]): void {
    this.calls.push(`m${args.join()}`);
  }
  lineTo(...args: number[]): void {
    this.calls.push(`l${args.join()}`);
  }
  bezierCurveTo(...args: number[]): void {
    this.calls.push(`c${args.join()}`);
  }
  quadraticCurveTo(...args: number[]): void {
    this.calls.push(`q${args.join()}`);
  }
  rect(...args: number[]): void {
    this.calls.push(`r${args.join()}`);
  }
  /** The longest path closed so far, in calls. */
  static longestClosed = 0;
  closePath(): void {
    NativePath.longestClosed = Math.max(NativePath.longestClosed, this.calls.length);
    this.calls.push('h');
  }
  addPath(path?: NativePath): void {
    this.calls.push('add', ...(path?.calls ?? []));
  }
}

describe('the canvas and the outlines of the worker', () => {
  const scope: Record<string, unknown> = { Path2D: NativePath };
  countPaths(scope);
  const Path = scope['Path2D'] as new (from?: unknown) => Path2D & NativePath;

  it('replaces the outlines once, and they still do what they did', () => {
    countPaths(scope);
    expect(scope['Path2D']).toBe(Path);
    const path = new Path();
    expect(path.from).toEqual([]);
    path.moveTo(1, 2);
    path.lineTo(3, 4);
    path.bezierCurveTo(1, 2, 3, 4, 5, 6);
    path.quadraticCurveTo(1, 2, 3, 4);
    path.rect(1, 2, 3, 4);
    path.addPath(new Path());
    expect(path.calls).toEqual(['m1,2', 'l3,4', 'c1,2,3,4,5,6', 'q1,2,3,4', 'r1,2,3,4', 'add']);
  });

  it('asks before it fills, clips, draws a line or writes', () => {
    const done: string[] = [];
    const native = (name: string) => () => void done.push(name);
    const context = {
      canvas: PAGE,
      lineWidth: 1,
      getTransform: plain,
      getLineDash: () => [0.0001],
      ...Object.fromEntries(
        ['fill', 'clip', 'stroke', 'fillText', 'strokeText', 'fillRect', 'drawImage'].map(
          (name) => [name, native(name)],
        ),
      ),
      createPattern: native('createPattern'),
      getImageData: native('getImageData'),
      putImageData: native('putImageData'),
    } as unknown as OffscreenCanvasRenderingContext2D;
    let now = 0;
    const clock = new StepBudget(
      10,
      (why) => new Error(why),
      () => now,
    );
    watchCanvas(context, clock);

    const large = new Path();
    for (let i = 0; i < 20_000; i++) large.lineTo(i % 600, i % 2 ? 792 : 0);
    // Copied, and as a part of another: it is as large.
    const holder = new Path();
    holder.addPath(large);
    for (const path of [large, new Path(large), holder]) {
      expect(() => context.fill(path, 'evenodd')).toThrow('tooLarge');
      expect(() => context.clip(path, 'evenodd')).toThrow('tooLarge');
      expect(() => context.stroke(path)).toThrow('tooLarge');
    }
    expect(done).toEqual([]);
    context.fill(large);
    context.clip(new Path());
    context.fillText('a', 1, 2);
    context.fillRect(0, 0, 1, 1);
    expect(done).toEqual(['fill', 'clip', 'fillText', 'fillRect']);
    now = 11;
    for (const late of [
      () => context.fillRect(0, 0, 1, 1),
      () => context.drawImage({} as ImageBitmap, 0, 0),
      () => context.strokeText('a', 1, 2),
    ]) {
      expect(late).toThrow('tooLate');
    }
    expect(done).toHaveLength(4);
  });
});

describe('a path of many closed shapes', () => {
  /** What reads a path, as the browser's canvas has it. */
  class NativeContext {
    readonly read: string[][] = [];
    fill(path: NativePath): void {
      this.read.push([...path.calls]);
    }
  }
  const scope: Record<string, unknown> = {
    Path2D: class extends NativePath {},
    OffscreenCanvasRenderingContext2D: NativeContext,
  };
  countPaths(scope);
  const Path = scope['Path2D'] as new (from?: unknown) => Path2D & NativePath;
  const squares = (path: Path2D, count: number) => {
    for (let i = 0; i < count; i++) {
      path.moveTo(i, 0);
      path.lineTo(i + 1, 0);
      path.lineTo(i + 1, 1);
      path.closePath();
    }
    // A line from where the last one began, without a move: it belongs to that one.
    path.lineTo(5, 5);
  };
  const whole = new NativePath();
  squares(whole as unknown as Path2D, 300);

  it('is built in pieces, and whatever reads it gets all of it, in order', () => {
    NativePath.longestClosed = 0;
    const path = new Path();
    squares(path, 300);
    // Chromium's closePath() takes as long as the path it closes, so each piece is short.
    expect(NativePath.longestClosed).toBeLessThan(64 * 4);
    const context = new NativeContext();
    context.fill(path);
    expect(context.read[0]!.filter((call) => call !== 'add')).toEqual(whole.calls);
    // And again, once it has all been put together.
    context.fill(path);
    expect(context.read[1]).toEqual(context.read[0]);
  });

  it('is all there when it is copied, or added to another', () => {
    for (const read of [
      (path: Path2D) => new Path(path) as NativePath,
      (path: Path2D) => {
        const other = new Path();
        other.addPath(path);
        return other as NativePath;
      },
    ]) {
      const path = new Path();
      squares(path, 300);
      const copy = read(path);
      const context = new NativeContext();
      context.fill(copy as unknown as NativePath);
      const calls = [
        ...copy.from.flatMap((from) => (from as NativePath).calls),
        ...context.read[0]!,
      ];
      expect(calls.filter((call) => call !== 'add')).toEqual(whole.calls);
    }
  });

  it('stays one piece while it has few', () => {
    const path = new Path();
    squares(path, 60);
    expect(path.calls).toHaveLength(60 * 4 + 1);
  });
});
