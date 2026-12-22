import { describe, expect, it } from 'vitest';
import { PathSize, StepBudget, countPaths, watchCanvas } from '../src/pdfDrawing.ts';

const PLAIN = { a: 1, b: 0, c: 0, d: 1 };
const plain = () => PLAIN;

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
    expect(() => budget().fill(zigzag(5000), false, plain, 1584)).not.toThrow();
    expect(() => budget().fill(zigzag(20_000), true, plain, 1584)).toThrow('tooLarge');
    expect(() => budget().fill(zigzag(200_000), false, plain, 1584)).toThrow('tooLarge');
    // A map: a million short pieces.
    expect(() => budget().fill(zigzag(1_000_000, 0.5), false, plain, 1584)).not.toThrow();
    // What reaches far out of the canvas is not drawn there.
    expect(() => budget().fill(zigzag(300, 1e9), true, plain, 1584)).not.toThrow();
    // Lying on its side, a line crosses rows by its width.
    const flat = new PathSize();
    for (let i = 0; i < 20_000; i++) flat.lineTo(i % 2 ? 792 : 0, 0);
    expect(() => budget().fill(flat, true, plain, 1584)).not.toThrow();
    const turned = () => ({ a: 0, b: 1, c: -1, d: 0 });
    expect(() => budget().fill(flat, true, turned, 1584)).toThrow('tooLarge');
  });

  it('counts the dashes of a line, and more for those of a curve', () => {
    const hairline = (dash: number[]) => ({ width: 0.5, dash });
    expect(() => budget().stroke(zigzag(1000), hairline([3, 3]), plain, 1584)).not.toThrow();
    expect(() => budget().stroke(zigzag(1000), hairline([0.1]), plain, 1584)).toThrow('tooLarge');
    const curved = () => {
      const size = zigzag(1000);
      size.curveTo(0, 0, 1, 1, 2, 2);
      return size;
    };
    expect(() => budget().stroke(zigzag(1000), hairline([0.4]), plain, 1584)).not.toThrow();
    expect(() => budget().stroke(curved(), hairline([0.4]), plain, 1584)).toThrow('tooLarge');
    // Even one short line can be cut into any number of them.
    expect(() => budget().stroke(zigzag(1), hairline([1e-9]), plain, 1584)).toThrow('tooLarge');
  });

  it('counts the pieces of a wide line, as wide as it is on the canvas', () => {
    const million = zigzag(1_300_000, 0.1);
    const line = { width: 1, dash: [] };
    expect(() => budget().stroke(million, line, plain, 1584)).not.toThrow();
    const large = () => ({ a: 4, b: 0, c: 0, d: 4 });
    expect(() => budget().stroke(million, line, large, 1584)).toThrow('tooLarge');
  });

  it('looks at the clock at every step, however small', () => {
    const late = budget(10, 11);
    expect(() => late.tick()).toThrow('tooLate');
    expect(() => late.fill(new PathSize(), false, plain, 9)).toThrow('tooLate');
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
  addPath(): void {
    this.calls.push('add');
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
      canvas: { height: 1584 },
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
