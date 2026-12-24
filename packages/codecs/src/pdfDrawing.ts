// How long one step of a drawing can take.
//
// pdf.js draws a page step by step, and looks at the clock between two of them. One step
// can say as much as the file likes, though: a shading of any number of triangles over
// each other, a path of any number of lines, or one line cut into millions of dashes.
// Nothing can stop such a step. All that is left is to end the worker from the page, and
// Safari can lose the whole tab over that, with the work of the user in it.
//
// So what a step costs is worked out from its sizes before it is drawn, and one that is
// too much is refused. The numbers were measured in three browsers, for bad drawings of
// each kind, so most cost less. They are an estimate all the same: a step that is let
// through can still take up to the 45 s stop from outside (docs/PDF_LIMITS.md).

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
  /**
   * An edge of the line itself crossing one row, and the more edges are in that row, the
   * more each takes. Between dashes every edge is the end of an area.
   */
  lineRow: 40,
  crowdedRow: 0.03,
  dashedRow: 0.12,
  mostDashedRow: 1600,
  /**
   * For every edge that begins in a row, each one that is there: they are kept in order.
   * Of a line that is at its sharpest corners, which have many edges.
   */
  order: 7,
  dash: 1000,
  /** On a curve every dash is a small curve of its own. */
  curvedDash: 5000,
  letter: 1000,
} as const;

/**
 * The most one step may cost. Far above the largest map or plan, and below the time
 * that is left between the end from inside and the end from outside (pdf.ts).
 */
export const MAXIMUM_STEP_MS = 5000;
/** Outlines up to this size cannot come near it, on any canvas. */
const SMALL = 200;
/** Lines up to this many pixels wide have no corners to speak of. */
const NARROW = 1.5;
/** And up to one pixel they are drawn the quick way, point by point. */
const HAIRLINE = 1.01;
/** How much of a sharp corner's edges a piece without one has. */
const STRAIGHT = 0.15;

type Matrix = Pick<DOMMatrix, 'a' | 'b' | 'c' | 'd' | 'e' | 'f'>;

/** What an outline is made of, as far as it costs time. */
export class PathSize {
  pieces = 0;
  hasCurves = false;
  /** All the ways to the side and down, added up. A curve counts as the way around it. */
  across = 0;
  down = 0;
  private x = 0;
  private y = 0;
  /** The corners, two numbers each. One that is no number ends the line before it. */
  private ways = new Float32Array(16);
  private length = 0;

  get corners(): Float32Array {
    return this.ways.subarray(0, this.length);
  }

  private keep(x: number, y: number): void {
    if (this.length + 2 > this.ways.length) {
      const larger = new Float32Array(this.ways.length * 2);
      larger.set(this.ways);
      this.ways = larger;
    }
    this.ways[this.length++] = x;
    this.ways[this.length++] = y;
  }

  moveTo(x: number, y: number): void {
    this.pieces++;
    this.keep(Number.NaN, 0);
    this.keep(x, y);
    this.x = x;
    this.y = y;
  }

  lineTo(x: number, y: number): void {
    this.pieces++;
    if (this.length === 0) this.keep(this.x, this.y);
    this.keep(x, y);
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

  rect(x: number, y: number, width: number, height: number): void {
    this.pieces += 4;
    this.keep(Number.NaN, 0);
    this.keep(x, y);
    this.keep(x + width, y);
    this.keep(x + width, y + height);
    this.keep(x, y + height);
    this.keep(x, y);
    this.keep(Number.NaN, 0);
    this.keep(x, y);
    this.across += 2 * Math.abs(width);
    this.down += 2 * Math.abs(height);
  }

  add(other: PathSize, m: Partial<Matrix> = {}): void {
    const { a = 1, b = 0, c = 0, d = 1, e = 0, f = 0 } = m;
    if (other.length > 0) this.keep(Number.NaN, 0);
    const { ways, length } = other;
    for (let i = 0; i < length; i += 2) {
      const [x, y] = [ways[i]!, ways[i + 1]!];
      this.keep(a * x + c * y + e, b * x + d * y + f);
    }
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
  readonly join?: CanvasLineJoin;
  readonly miterLimit?: number;
}

/** Watches over the drawing of one page. `refuse` makes the error for a step too large. */
export class StepBudget {
  private readonly end: number;
  private readonly refuse: (why: 'tooLarge' | 'tooLate') => Error;
  private readonly now: () => number;
  private readonly crowd = new Crowd();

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
  fill(size: PathSize, isEvenOdd: boolean, matrix: () => Matrix, canvas: Size): void {
    this.tick();
    if (size.pieces <= SMALL) return;
    const rows = rowsOf(size, matrix(), canvas.height);
    this.crowd.count(size, matrix(), canvas);
    this.charge(
      size.pieces * COST.piece +
        rows * (isEvenOdd ? COST.evenOddRow : COST.row) +
        this.crowd.cost(() => 0),
    );
  }

  stroke(
    size: PathSize,
    { width, dash, join, miterLimit = 10 }: LineStyle,
    matrix: () => Matrix,
    canvas: Size,
  ): void {
    this.tick();
    if (size.pieces <= SMALL && dash.length === 0) return;
    const m = matrix();
    const pixels = width * Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
    let period = 0;
    for (const part of dash) period += part;
    const isDashed = period > 0;
    let cost = size.pieces * (pixels > NARROW ? COST.widePiece : COST.thinPiece);
    if (isDashed) {
      const dashes = ((size.across + size.down) / period) * dash.length;
      cost += dashes * (size.hasCurves ? COST.curvedDash : COST.dash);
    }
    if (pixels > HAIRLINE) {
      this.crowd.count(size, m, canvas, {
        reach: (width / 2) * Math.hypot(m.b, m.d),
        reachAcross: (width / 2) * Math.hypot(m.a, m.c),
        miterLimit: join === undefined || join === 'miter' ? miterLimit : 1,
        dashes: isDashed ? dash.length / period : 0,
      });
      cost += this.crowd.cost(
        isDashed
          ? (edges) => Math.min(COST.lineRow + edges * COST.dashedRow, COST.mostDashedRow)
          : (edges) => COST.lineRow + edges * COST.crowdedRow,
      );
    } else cost += rowsOf(size, m, canvas.height) * COST.lineRow;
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

type Size = Pick<OffscreenCanvas, 'width' | 'height'>;

interface Reach {
  /** Half of the width of the line, up and down, in rows of the canvas. */
  readonly reach: number;
  /** The same to the sides. */
  readonly reachAcross: number;
  readonly miterLimit: number;
  /** How many for each unit of the way. */
  readonly dashes: number;
}
const AREA: Reach = { reach: 0, reachAcross: 0, miterLimit: 1, dashes: 0 };

/**
 * How many edges are in each row of the canvas, and how many begin there. A thousand
 * lines next to each other cost little, and a thousand in one place a great deal.
 */
class Crowd {
  /** What changes from the row before to this one. */
  private edges = new Float64Array(0);
  private begun = new Float64Array(0);
  private first = 0;
  private last = -1;
  private height = 0;

  count(size: PathSize, m: Matrix, { width, height }: Size, line: Reach = AREA): void {
    this.height = height;
    this.first = height;
    this.last = -1;
    if (this.edges.length < height + 1) {
      this.edges = new Float64Array(height + 1);
      this.begun = new Float64Array(height + 1);
    }
    const { reach, reachAcross, miterLimit, dashes } = line;
    // Browsers leave out what is past the right side: a line of text without an end.
    const right = width + reachAcross * Math.max(1, miterLimit);
    const { corners } = size;
    let [px, py] = [Number.NaN, Number.NaN];
    let [dx, dy] = [0, 0];
    for (let i = 0; i < corners.length; i += 2) {
      const [ux, uy] = [corners[i]!, corners[i + 1]!];
      const [x, y] = [m.a * ux + m.c * uy + m.e, m.b * ux + m.d * uy + m.f];
      const [wx, wy] = [x - px, y - py];
      if (Math.min(px, x) > right) {
        [dx, dy] = [0, 0];
      } else if (wx + wy === wx + wy) {
        const way = dashes > 0 ? Math.hypot(ux - corners[i - 2]!, uy - corners[i - 1]!) : 0;
        let part = reach > 0 ? STRAIGHT : 1;
        if (dx + dy !== 0 && reach > 0) {
          // 1 straight on, -1 straight back.
          const cos = (dx * wx + dy * wy) / (Math.hypot(dx, dy) * Math.hypot(wx, wy)) || 0;
          part += ((1 - STRAIGHT) * (1 - cos)) / 2;
          const spike = 1 / Math.sqrt((1 + cos) / 2);
          if (spike > 1.5 && spike <= miterLimit) {
            // The tip points away from the turn, and reaches only so far up or down.
            const [ax, ay] = [dx / Math.hypot(dx, dy), dy / Math.hypot(dx, dy)];
            const [bx, by] = [wx / Math.hypot(wx, wy), wy / Math.hypot(wx, wy)];
            const tip = py + (spike * reach * (ay - by)) / (Math.hypot(ax - bx, ay - by) || 1);
            this.add(Math.min(py, tip), Math.max(py, tip), 0, 1, 1);
          }
        }
        const [top, bottom] = [Math.min(py, y) - reach, Math.max(py, y) + reach];
        this.add(top, bottom, way * dashes, reach > 0 ? 2 * reach + 1 : 0, part);
        [dx, dy] = [wx, wy];
      } else [dx, dy] = [0, 0];
      [px, py] = [x, y];
    }
  }

  /** `part` is how much of the edges of a sharp corner it has. */
  private add(top: number, bottom: number, dashes: number, dashRows: number, part: number): void {
    const [first, last] = [Math.floor(top), Math.floor(bottom)];
    if (!(last >= 0 && first < this.height)) return;
    const from = Math.max(first, 0);
    const to = Math.min(last, this.height - 1);
    const rows = last - first + 1;
    // An area has no edge in a row that it does not get to the middle of.
    const share = dashRows > 0 ? 1 : Math.min(1, (bottom - top) / rows);
    const edges = share + dashes * Math.min(1, dashRows / rows);
    const begun =
      (Math.min(1, share * rows) * part ** 2 + dashes * STRAIGHT ** 2) / (to - from + 1);
    this.edges[from]! += edges;
    this.edges[to + 1]! -= edges;
    this.begun[from]! += begun;
    this.begun[to + 1]! -= begun;
    this.first = Math.min(this.first, from);
    this.last = Math.max(this.last, to);
  }

  /** `row` is what an edge takes in a row with that many. Ready for the next outline then. */
  cost(row: (edges: number) => number): number {
    let [cost, edges, begun] = [0, 0, 0];
    for (let y = this.first; y <= this.last; y++) {
      edges += this.edges[y]!;
      begun += this.begun[y]!;
      cost += edges * (row(edges) + begun * COST.order);
    }
    if (this.last >= 0) {
      this.edges.fill(0, this.first, this.last + 2);
      this.begun.fill(0, this.first, this.last + 2);
    }
    return cost;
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
 * Closed subpaths a path takes before the next ones go into a piece of their own.
 * Chromium's closePath() takes as long as the whole path so far, so 50,000 small closed
 * shapes took 9 s to build, before anything was drawn. In pieces of this many they take
 * 0.02 s, and the browser joins the pieces quickly.
 */
const PIECE_CLOSES = 64;
/** What a path does with the subpaths it holds back. */
const SETTLE = Symbol('settle');
type Settles = { [SETTLE]?: () => void };
/** Puts what a path holds back into the path itself, before anything reads it. */
const settle = (path: unknown): void => (path as Settles | null | undefined)?.[SETTLE]?.();

/** The methods that add to a path. */
type Drawing =
  | 'moveTo'
  | 'lineTo'
  | 'bezierCurveTo'
  | 'quadraticCurveTo'
  | 'rect'
  | 'closePath'
  | 'addPath'
  | 'arc'
  | 'arcTo'
  | 'ellipse'
  | 'roundRect';

/** What reads a path. Each of them must see all of it. */
const READING = ['fill', 'clip', 'stroke', 'isPointInPath', 'isPointInStroke'] as const;

/**
 * Outlines cannot be asked what is in them, so those of this worker keep count. pdf.js
 * makes all of its own with these methods.
 */
export function countPaths(scope: Record<string, unknown>): void {
  const Native = scope['Path2D'] as typeof Path2D;
  if (sizes.has(new Native())) return;
  const native = Native.prototype as unknown as Record<Drawing, Method>;
  class CountedPath extends Native {
    private readonly size: PathSize;
    /** The latest subpaths, while this path has many closed ones. */
    private piece: Path2D | null;
    /** Closed subpaths since the path or the piece began. */
    private closes: number;

    constructor(from?: Path2D | string) {
      settle(from);
      // "undefined" is a text of its own to one of the browsers.
      super(...((from === undefined ? [] : [from]) as [Path2D]));
      this.size = new PathSize();
      this.piece = null;
      this.closes = 0;
      if (typeof from === 'object') this.size.add(sizeOf(from));
      sizes.set(this, this.size);
    }

    [SETTLE](): void {
      if (!this.piece) return;
      native.addPath.call(this, this.piece);
      this.piece = null;
    }

    /** Into the piece, if there is one. A new subpath can begin a piece: nothing joins it to the one before. */
    private draw(name: Drawing, args: unknown[], isNewSubpath = false): void {
      if (isNewSubpath && this.closes >= PIECE_CLOSES) {
        this[SETTLE]();
        this.piece = new Native();
        this.closes = 0;
      }
      native[name].apply(this.piece ?? this, args);
    }

    override moveTo(x: number, y: number): void {
      this.size.moveTo(x, y);
      this.draw('moveTo', [x, y], true);
    }
    override lineTo(x: number, y: number): void {
      this.size.lineTo(x, y);
      this.draw('lineTo', [x, y]);
    }
    override bezierCurveTo(...points: Parameters<Path2D['bezierCurveTo']>): void {
      this.size.curveTo(...points);
      this.draw('bezierCurveTo', points);
    }
    override quadraticCurveTo(...points: Parameters<Path2D['quadraticCurveTo']>): void {
      this.size.curveTo(...points);
      this.draw('quadraticCurveTo', points);
    }
    override rect(x: number, y: number, width: number, height: number): void {
      this.size.rect(x, y, width, height);
      this.closes++;
      this.draw('rect', [x, y, width, height], true);
    }
    override closePath(): void {
      this.closes++;
      this.draw('closePath', []);
    }
    override addPath(path: Path2D, transform?: DOMMatrix2DInit): void {
      settle(path);
      this.size.add(sizeOf(path), transform);
      this.draw('addPath', transform === undefined ? [path] : [path, transform]);
    }
    override arc(...args: Parameters<Path2D['arc']>): void {
      this.draw('arc', args);
    }
    override arcTo(...args: Parameters<Path2D['arcTo']>): void {
      this.draw('arcTo', args);
    }
    override ellipse(...args: Parameters<Path2D['ellipse']>): void {
      this.draw('ellipse', args);
    }
    override roundRect(...args: Parameters<Path2D['roundRect']>): void {
      this.draw('roundRect', args);
    }
  }
  scope['Path2D'] = CountedPath;
  // Every canvas of the worker, those pdf.js makes past the factory too.
  for (const name of ['OffscreenCanvasRenderingContext2D', 'CanvasRenderingContext2D']) {
    const target = (scope[name] as { prototype?: Record<string, Method> } | undefined)?.prototype;
    for (const method of READING) {
      const reads = target?.[method];
      if (!target || !reads) continue;
      target[method] = function (this: unknown, ...args: unknown[]) {
        settle(args[0]);
        return reads.apply(this, args);
      };
    }
  }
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
    budget.fill(sizeOf(path), rule === 'evenodd', matrix, canvas);
  };
  before('fill', inside);
  before('clip', inside);
  before('stroke', (path) => {
    const style = {
      width: context.lineWidth,
      dash: context.getLineDash(),
      join: context.lineJoin,
      miterLimit: context.miterLimit,
    };
    budget.stroke(sizeOf(path), style, matrix, canvas);
  });
  const text = (letters: unknown): void => budget.text(String(letters));
  before('fillText', text);
  before('strokeText', text);
  for (const name of ['fillRect', 'drawImage', 'createPattern', 'getImageData', 'putImageData']) {
    before(name, () => budget.tick());
  }
}
