// How long one step of a drawing can take.
//
// pdf.js draws a page step by step, and looks at the clock between two of them. One step
// can say as much as the file likes, though: a shading of any number of triangles over
// each other, a path of any number of lines, or one line cut into millions of dashes.
// Nothing can stop such a step. All that is left is to end the worker from the page, and
// Safari can lose the whole tab over that, with the work of the user in it.
//
// So what a step costs is worked out from its sizes before it is drawn, and one that is
// too much is refused. The numbers were measured in three browsers. They are for the
// worst drawing of each kind, so most cost less.

/** What the worst of each kind takes, in nanoseconds. */
const COST = {
  /** A point of a mesh. pdf.js works each one out in JavaScript. */
  meshPoint: 12,
  /** One line of points of one triangle. */
  meshLine: 100,
  /** A piece of an outline, however short. */
  piece: 700,
  /** One edge crossing one row of the canvas, with every crossing the end of an area. */
  evenOddRow: 800,
  /** The same with overlaps joined. */
  row: 60,
  /** A piece of a hairline, and of a wide line with its corners. */
  thinPiece: 150,
  widePiece: 4000,
  /** An edge of the line itself crossing one row. */
  lineRow: 40,
  dash: 1000,
  /** On a curve every dash is a small curve of its own. */
  curvedDash: 5000,
  letter: 1000,
} as const;

/**
 * The most one step may cost. Far above the largest map or plan, and far enough below
 * the time that is left between the end from inside and the end from outside (pdf.ts).
 */
export const MAXIMUM_STEP_MS = 5000;
/** Outlines up to this size cannot come near it, on any canvas. */
const SMALL = 200;
/** Lines up to this many pixels wide are drawn the quick way. */
const HAIRLINE = 1.5;

type Matrix = Pick<DOMMatrix, 'a' | 'b' | 'c' | 'd'>;

/** What an outline is made of, as far as it costs time. */
export class PathSize {
  pieces = 0;
  hasCurves = false;
  /** All the ways to the side and down, added up. A curve counts as the way around it. */
  across = 0;
  down = 0;
  private x = 0;
  private y = 0;

  moveTo(x: number, y: number): void {
    this.pieces++;
    this.x = x;
    this.y = y;
  }

  lineTo(x: number, y: number): void {
    this.pieces++;
    this.across += Math.abs(x - this.x);
    this.down += Math.abs(y - this.y);
    this.x = x;
    this.y = y;
  }

  curveTo(...points: readonly number[]): void {
    this.hasCurves = true;
    this.pieces += 2;
    for (let i = 0; i + 1 < points.length; i += 2) this.lineTo(points[i]!, points[i + 1]!);
  }

  rect(width: number, height: number): void {
    this.pieces += 4;
    this.across += 2 * Math.abs(width);
    this.down += 2 * Math.abs(height);
  }

  add(other: PathSize, m: Partial<Matrix> = {}): void {
    const { a = 1, b = 0, c = 0, d = 1 } = m;
    this.pieces += other.pieces;
    this.hasCurves ||= other.hasCurves;
    this.across += other.across * Math.abs(a) + other.down * Math.abs(c);
    this.down += other.across * Math.abs(b) + other.down * Math.abs(d);
  }
}

export interface MeshSize {
  readonly coords: ArrayLike<number>;
  readonly scaleX: number;
  readonly scaleY: number;
}

export interface LineStyle {
  readonly width: number;
  readonly dash: readonly number[];
}

/** Watches over the drawing of one page. `refuse` makes the error for a step too large. */
export class StepBudget {
  private readonly end: number;
  private readonly refuse: (why: 'tooLarge' | 'tooLate') => Error;
  private readonly now: () => number;

  constructor(
    end: number,
    refuse: (why: 'tooLarge' | 'tooLate') => Error,
    now: () => number = () => Date.now(),
  ) {
    this.end = end;
    this.refuse = refuse;
    this.now = now;
  }

  /**
   * Before anything is drawn. pdf.js only looks at the clock between the steps of the
   * page itself, and not between those of a pattern or the letters of a text.
   */
  tick(): void {
    if (this.now() > this.end) throw this.refuse('tooLate');
  }

  /** The triangles of a mesh, three corners each, at the size they are about to be drawn. */
  mesh({ coords, scaleX, scaleY }: MeshSize, corners: number): void {
    this.tick();
    let cost = 0;
    for (let i = 0; i + 2 < corners; i += 3) {
      const [x1, y1] = [coords[2 * i]!, coords[2 * i + 1]!];
      const [x2, y2] = [coords[2 * i + 2]! - x1, coords[2 * i + 3]! - y1];
      const [x3, y3] = [coords[2 * i + 4]! - x1, coords[2 * i + 5]! - y1];
      const rows = (Math.max(0, y2, y3) - Math.min(0, y2, y3)) * Math.abs(scaleY) + 1;
      const points = Math.abs((x2 * y3 - x3 * y2) * scaleX * scaleY) / 2;
      cost += points * COST.meshPoint + rows * COST.meshLine;
    }
    this.charge(cost);
  }

  /** The inside of an outline, to be painted or to be cut to. */
  fill(size: PathSize, isEvenOdd: boolean, matrix: () => Matrix, canvasHeight: number): void {
    this.tick();
    if (size.pieces <= SMALL) return;
    const rows = rowsOf(size, matrix(), canvasHeight);
    this.charge(size.pieces * COST.piece + rows * (isEvenOdd ? COST.evenOddRow : COST.row));
  }

  stroke(
    size: PathSize,
    { width, dash }: LineStyle,
    matrix: () => Matrix,
    canvasHeight: number,
  ): void {
    this.tick();
    if (size.pieces <= SMALL && dash.length === 0) return;
    const m = matrix();
    const isWide = width * Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d)) > HAIRLINE;
    let cost =
      size.pieces * (isWide ? COST.widePiece : COST.thinPiece) +
      rowsOf(size, m, canvasHeight) * COST.lineRow;
    let period = 0;
    for (const part of dash) period += part;
    if (period > 0) {
      const dashes = ((size.across + size.down) / period) * dash.length;
      cost += dashes * (size.hasCurves ? COST.curvedDash : COST.dash);
    }
    this.charge(cost);
  }

  text(text: string): void {
    this.tick();
    this.charge(text.length * COST.letter);
  }

  private charge(nanoseconds: number): void {
    // Sizes that are no numbers do not pass.
    if (!(nanoseconds <= MAXIMUM_STEP_MS * 1e6)) throw this.refuse('tooLarge');
  }
}

/** How often an edge crosses a row of the canvas. What lies outside is not drawn. */
const rowsOf = ({ across, down, pieces }: PathSize, m: Matrix, height: number): number =>
  Math.min(across * Math.abs(m.b) + down * Math.abs(m.d), pieces * height);

const sizes = new WeakMap<Path2D, PathSize>();
const NOTHING = new PathSize();
const sizeOf = (path: unknown): PathSize => sizes.get(path as Path2D) ?? NOTHING;

type Method = (...args: unknown[]) => unknown;

/**
 * Outlines cannot be asked what is in them, so those of this worker keep count. pdf.js
 * makes all of its own with these methods.
 */
export function countPaths(scope: Record<string, unknown>): void {
  const Native = scope['Path2D'] as typeof Path2D;
  if (sizes.has(new Native())) return;
  class CountedPath extends Native {
    private readonly size: PathSize;

    constructor(from?: Path2D | string) {
      // "undefined" is a text of its own to one of the browsers.
      super(...((from === undefined ? [] : [from]) as [Path2D]));
      this.size = new PathSize();
      if (typeof from === 'object') this.size.add(sizeOf(from));
      sizes.set(this, this.size);
    }
    override moveTo(x: number, y: number): void {
      this.size.moveTo(x, y);
      super.moveTo(x, y);
    }
    override lineTo(x: number, y: number): void {
      this.size.lineTo(x, y);
      super.lineTo(x, y);
    }
    override bezierCurveTo(...points: Parameters<Path2D['bezierCurveTo']>): void {
      this.size.curveTo(...points);
      super.bezierCurveTo(...points);
    }
    override quadraticCurveTo(...points: Parameters<Path2D['quadraticCurveTo']>): void {
      this.size.curveTo(...points);
      super.quadraticCurveTo(...points);
    }
    override rect(x: number, y: number, width: number, height: number): void {
      this.size.rect(width, height);
      super.rect(x, y, width, height);
    }
    override addPath(path: Path2D, transform?: DOMMatrix2DInit): void {
      this.size.add(sizeOf(path), transform);
      super.addPath(path, transform);
    }
  }
  scope['Path2D'] = CountedPath;
}

/** Asks `budget` before everything that is drawn on this canvas. */
export function watchCanvas(context: OffscreenCanvasRenderingContext2D, budget: StepBudget): void {
  const { canvas } = context;
  const matrix = (): DOMMatrix => context.getTransform();
  const before = (name: string, check: (first: unknown, second: unknown) => void): void => {
    const target = context as unknown as Record<string, Method>;
    const native = target[name]!;
    target[name] = function (this: unknown, ...args: unknown[]) {
      check(args[0], args[1]);
      return native.apply(this, args);
    };
  };
  const inside = (path: unknown, rule: unknown): void => {
    budget.fill(sizeOf(path), rule === 'evenodd', matrix, canvas.height);
  };
  before('fill', inside);
  before('clip', inside);
  before('stroke', (path) => {
    const style = { width: context.lineWidth, dash: context.getLineDash() };
    budget.stroke(sizeOf(path), style, matrix, canvas.height);
  });
  const text = (letters: unknown): void => budget.text(String(letters));
  before('fillText', text);
  before('strokeText', text);
  for (const name of ['fillRect', 'drawImage', 'createPattern', 'getImageData', 'putImageData']) {
    before(name, () => budget.tick());
  }
}
