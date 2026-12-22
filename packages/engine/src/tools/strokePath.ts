import type { PixelPoint } from '../pixels/geometry.ts';
import { pointsEqual } from '../pixels/geometry.ts';
import { clamp } from '../pixels/numbers.ts';
import { catmullRom } from '../pixels/raster.ts';

/** How far along the stroke, in pixels, samples have a say in where a point goes. */
const REACH = 36;
/** The furthest the line may pass from a sample. */
const TOLERANCE = 1;
/** How far whole pixels put the samples of a straight line off it. */
const STEP = 0.75;
/** Points this close to a chord are not worth a piece of their own. */
const FLATNESS = 0.05;
/** The most points one chord stands for. */
const LONGEST_RUN = 64;

/** `[p, q, r]` is p + qt + rt². */
type Parabola = readonly [number, number, number];

/** Two runs of points, each to be drawn as connected lines. */
export interface StrokePieces {
  /** Final. The next piece starts where it ends. */
  readonly settled: readonly PixelPoint[];
  /** From there to the pointer. Samples still to come can move it. */
  readonly open: readonly PixelPoint[];
}

/**
 * The line a hand drew, from samples that only say which pixel it was over.
 *
 * Joined as they come, whole pixels turn a slanted line into a staircase, and a
 * wide tip shows every step at its edge. So each sample is moved to a curve fitted
 * to its neighbours, which gives a slanted line back as a line. It never moves by
 * more than `TOLERANCE`: at a corner, where no such curve fits, fewer neighbours
 * count until one does. The first and the last sample stay where they are, and
 * samples far apart have no neighbours and stay too.
 */
export class StrokePath {
  private readonly samples: PixelPoint[] = [];
  /** The distance along the samples from the first one to each. */
  private readonly along: number[] = [];
  private readonly fitted: PixelPoint[] = [];
  /** How many of `fitted` no later sample can change. */
  private firm = 0;
  /** The sample at which `settled` has arrived. */
  private joint = 0;

  /** Add a sample; `null` when the pointer has not moved. */
  add(p: PixelPoint): StrokePieces | null {
    const { samples, along, fitted } = this;
    const last = samples.at(-1);
    if (last && pointsEqual(last, p)) return null;
    samples.push(p);
    along.push(last ? along.at(-1)! + Math.hypot(p.x - last.x, p.y - last.y) : 0);

    const end = samples.length - 1;
    for (let i = this.firm; i <= end; i++) fitted[i] = this.fit(i);
    while (this.firm < end && along[end]! - along[this.firm]! >= REACH) this.firm++;

    // The curve up to a sample is shaped by the one after it too.
    const from = this.joint;
    this.joint = Math.max(from, this.firm - 2);
    return { settled: this.curve(from, this.joint), open: this.curve(this.joint, end) };
  }

  private curve(from: number, to: number): PixelPoint[] {
    const { fitted } = this;
    const points = [fitted[from]!];
    for (let i = from; i < to; i++) {
      points.push(...catmullRom(fitted[i - 1], fitted[i]!, fitted[i + 1]!, fitted[i + 2]));
    }
    return flattened(points);
  }

  private fit(i: number): PixelPoint {
    const { samples, along } = this;
    const here = samples[i]!;
    const at = along[i]!;
    if (i === 0 || i === samples.length - 1) return here;
    for (let reach = REACH; reach >= 2; reach *= 0.75) {
      let first = i;
      let last = i;
      while (first > 0 && at - along[first - 1]! <= reach) first--;
      while (last + 1 < samples.length && along[last + 1]! - at <= reach) last++;
      if (last - first < 3) return here;
      const p = this.fitOver(first, last, i, reach);
      if (p) return p;
    }
    return here;
  }

  /**
   * Where a parabola through the samples `first` to `last`, by weighted least
   * squares, passes sample `i`, or a line where that does as well. `null` when the
   * parabola misses one of them by too much.
   */
  private fitOver(first: number, last: number, i: number, reach: number): PixelPoint | null {
    const { samples, along } = this;
    const { x: ox, y: oy } = samples[i]!;
    let [s0, s1, s2, s3, s4] = [0, 0, 0, 0, 0];
    let [x0, x1, x2, y0, y1, y2] = [0, 0, 0, 0, 0, 0];
    for (let k = first; k <= last; k++) {
      const t = (along[k]! - along[i]!) / (reach + 1);
      const near = 1 - t * t;
      const w = near * near;
      const x = (samples[k]!.x - ox) * w;
      const y = (samples[k]!.y - oy) * w;
      s0 += w;
      s1 += w * t;
      s2 += w * t * t;
      s3 += w * t * t * t;
      s4 += w * t * t * t * t;
      x0 += x;
      x1 += x * t;
      x2 += x * t * t;
      y0 += y;
      y1 += y * t;
      y2 += y * t * t;
    }
    // The inverse of the symmetric matrix of the sums.
    const a = s2 * s4 - s3 * s3;
    const b = s2 * s3 - s1 * s4;
    const c = s1 * s3 - s2 * s2;
    const d = s0 * s4 - s2 * s2;
    const e = s1 * s2 - s0 * s3;
    const f = s0 * s2 - s1 * s1;
    const scale = s0 * a + s1 * b + s2 * c;
    if (scale < 1e-9) return null;
    const curve = (r0: number, r1: number, r2: number): Parabola => [
      (a * r0 + b * r1 + c * r2) / scale,
      (b * r0 + d * r1 + e * r2) / scale,
      (c * r0 + e * r1 + f * r2) / scale,
    ];
    const line = (r0: number, r1: number): Parabola => [
      (s2 * r0 - s1 * r1) / f,
      (s0 * r1 - s1 * r0) / f,
      0,
    ];
    const miss = (px: Parabola, py: Parabola): number => {
      let most = 0;
      for (let k = first; k <= last; k++) {
        const t = (along[k]! - along[i]!) / (reach + 1);
        const dx = samples[k]!.x - ox - (px[0] + t * (px[1] + t * px[2]));
        const dy = samples[k]!.y - oy - (py[0] + t * (py[1] + t * py[2]));
        most = Math.max(most, dx * dx + dy * dy);
      }
      return Math.sqrt(most);
    };
    const px = curve(x0, x1, x2);
    const py = curve(y0, y1, y2);
    if (miss(px, py) > TOLERANCE) return null;
    // A line averages the steps out better. It fades in as it fits, so that the
    // stroke does not jump where a bend begins.
    const lx = line(x0, x1);
    const ly = line(y0, y1);
    const share = clamp((TOLERANCE - miss(lx, ly)) / (TOLERANCE - STEP), 0, 1);
    return {
      x: ox + px[0] + (lx[0] - px[0]) * share,
      y: oy + py[0] + (ly[0] - py[0]) * share,
    };
  }
}

/** The same line in fewer pieces: a wide tip costs as much to move by 2 px as by 20. */
function flattened(points: readonly PixelPoint[]): PixelPoint[] {
  const out = [points[0]!];
  let from = 0;
  while (from < points.length - 1) {
    let to = from + 1;
    while (to + 1 < points.length && to - from < LONGEST_RUN && isFlat(points, from, to + 1)) {
      to++;
    }
    out.push(points[to]!);
    from = to;
  }
  return out;
}

function isFlat(points: readonly PixelPoint[], from: number, to: number): boolean {
  const a = points[from]!;
  const vx = points[to]!.x - a.x;
  const vy = points[to]!.y - a.y;
  const length = Math.hypot(vx, vy);
  for (let i = from + 1; i < to; i++) {
    const qx = points[i]!.x - a.x;
    const qy = points[i]!.y - a.y;
    // A line that turns back has points beside the chord but past its end.
    const along = qx * vx + qy * vy;
    if (along < 0 || along > length * length) return false;
    if (Math.abs(qx * vy - qy * vx) > FLATNESS * length) return false;
  }
  return true;
}
