import { describe, expect, it } from 'vitest';
import type { PixelPoint, PixelRect, Rgba8, StrokeDash } from '../src/index.ts';
import {
  BLACK,
  Bitmap,
  Brush,
  CLEAR,
  DEFAULT_TOOL_SETTINGS,
  EMPTY_RECT,
  STROKE_DASHES,
  WHITE,
  compositeOver,
  intersectRects,
  isEmptyRect,
  pixelRect,
  point,
  redOf,
  rgba8,
  selectionContains,
  withCoverage,
} from '../src/index.ts';
import {
  catmullRom,
  dashRuns,
  fillEllipse,
  fillPolygon,
  floodFill,
  floodSelection,
  strokeArrow,
  strokeCurve,
  strokeEllipse,
  strokeLine,
  strokeRect,
  strokeSegmentSmooth,
} from '../src/pixels/raster.ts';
import { SprayRandom } from '../src/pixels/sprayRandom.ts';
import { countWhere, sameOutside } from './helpers.ts';

const { pencil } = Brush;
const RED = rgba8(255, 0, 0);

describe('Brush coverage', () => {
  it('A size-1 brush covers exactly one pixel, whatever its shape', () => {
    for (const shape of ['round', 'square', 'soft'] as const) {
      const brush = new Brush(shape, 1);
      expect(brush.coverage(0, 0)).toBe(255);
      expect(brush.coverage(1, 0)).toBe(0);
      expect(brush.coverage(0, -1)).toBe(0);
    }
  });

  it('A square brush is fully opaque across its whole extent', () => {
    const { mask, extent } = new Brush('square', 4);
    expect(mask.length).toBe(16);
    expect(extent).toEqual(pixelRect(-2, -2, 4, 4));
    expect(mask.every((c) => c === 255)).toBe(true);
  });

  it('A round brush is symmetric about its centre', () => {
    const brush = new Brush('round', 9);
    for (let d = 1; d <= 4; d++) {
      const right = brush.coverage(d, 0);
      expect(brush.coverage(-d, 0)).toBe(right);
      expect(brush.coverage(0, d)).toBe(right);
      expect(brush.coverage(0, -d)).toBe(right);
    }
  });

  it('A soft brush falls off from the centre outward and never rises', () => {
    const brush = new Brush('soft', 11);
    let previous = brush.coverage(0, 0);
    expect(previous).toBe(255);
    for (let d = 1; d <= 6; d++) {
      const current = brush.coverage(d, 0);
      expect(current).toBeLessThanOrEqual(previous);
      previous = current;
    }
    expect(previous).toBe(0);
  });
});

describe('Line rasterisation', () => {
  it('A 1px horizontal line touches exactly the pixels it crosses', () => {
    const bmp = new Bitmap(10, 3);
    expect(strokeLine(bmp, point(2, 1), point(6, 1), pencil, BLACK)).toEqual(pixelRect(2, 1, 5, 1));
    for (let x = 0; x < 10; x++) {
      expect(bmp.pixelAt(x, 1)).toBe(x >= 2 && x <= 6 ? BLACK : WHITE);
      expect(bmp.pixelAt(x, 0)).toBe(WHITE);
    }
  });

  it('A 45° diagonal produces one pixel per step', () => {
    const bmp = new Bitmap(8, 8);
    strokeLine(bmp, point(0, 0), point(7, 7), pencil, BLACK);
    for (let i = 0; i < 8; i++) expect(bmp.pixelAt(i, i)).toBe(BLACK);
    expect(countWhere(bmp, (p) => p === BLACK)).toBe(8);
  });

  it('A line is drawn identically in both directions', () => {
    const a = point(1, 2);
    const b = point(9, 5);
    const forward = new Bitmap(12, 8);
    const backward = new Bitmap(12, 8);
    strokeLine(forward, a, b, pencil, BLACK);
    strokeLine(backward, b, a, pencil, BLACK);
    expect(forward.equals(backward)).toBe(true);
  });

  it('A zero-length line still marks its single pixel', () => {
    const bmp = new Bitmap(4, 4);
    expect(strokeLine(bmp, point(2, 2), point(2, 2), pencil, BLACK)).toEqual(pixelRect(2, 2, 1, 1));
    expect(bmp.pixelAt(2, 2)).toBe(BLACK);
  });

  it('Strokes running off-canvas clip instead of crashing', () => {
    const bmp = new Bitmap(5, 5);
    const dirty = strokeLine(bmp, point(-50, 2), point(50, 2), new Brush('round', 3), BLACK);
    expect(isEmptyRect(dirty)).toBe(false);
    expect(dirty.x).toBeGreaterThanOrEqual(0);
    expect(dirty.x + dirty.width).toBeLessThanOrEqual(5);
  });

  it('Dashes and dots leave their gaps, scaled with the weight', () => {
    const row = (dash: StrokeDash): string => {
      const bmp = new Bitmap(20, 1);
      strokeLine(bmp, point(0, 0), point(19, 0), pencil, BLACK, dash);
      return [...bmp.words].map((p) => (p === BLACK ? '#' : '.')).join('');
    };
    expect(row('dashed')).toBe('######....######....');
    expect(row('dotted')).toBe('#....#....#....#....');
    expect(dashRuns('dashed', 10)).toEqual({ on: 30, off: 20 });
    expect(dashRuns('dotted', 9)).toEqual({ on: 4, off: 18 });
  });
});

describe('Shape rasterisation', () => {
  it('A stroked rect paints its border and leaves the middle alone', () => {
    const bmp = new Bitmap(10, 10);
    strokeRect(bmp, pixelRect(2, 2, 6, 6), pencil, BLACK);
    expect(bmp.pixelAt(2, 2)).toBe(BLACK);
    expect(bmp.pixelAt(7, 7)).toBe(BLACK);
    expect(bmp.pixelAt(4, 4)).toBe(WHITE);
  });

  it('A filled ellipse is symmetric on both axes', () => {
    const bmp = new Bitmap(21, 21);
    fillEllipse(bmp, bmp.bounds, BLACK);
    for (let y = 0; y < 21; y++) {
      for (let x = 0; x < 21; x++) {
        expect(bmp.pixelAt(20 - x, y)).toBe(bmp.pixelAt(x, y));
        expect(bmp.pixelAt(x, 20 - y)).toBe(bmp.pixelAt(x, y));
      }
    }
  });

  it('A filled ellipse covers its centre and misses its corners', () => {
    const bmp = new Bitmap(21, 21);
    fillEllipse(bmp, bmp.bounds, BLACK);
    expect(bmp.pixelAt(10, 10)).toBe(BLACK);
    expect(bmp.pixelAt(0, 0)).toBe(WHITE);
    expect(bmp.pixelAt(20, 20)).toBe(WHITE);
  });

  it('A stroked ellipse is hollow but its outline matches the fill', () => {
    const stroked = new Bitmap(31, 31);
    const filled = new Bitmap(31, 31);
    strokeEllipse(stroked, stroked.bounds, pencil, BLACK);
    fillEllipse(filled, filled.bounds, BLACK);
    expect(stroked.pixelAt(15, 15)).toBe(WHITE);
    stroked.words.forEach((p, i) => {
      if (p === BLACK) expect(filled.words[i]).toBe(BLACK);
    });
  });

  it('A dashed ellipse has gaps along its outline, not across it', () => {
    const solid = new Bitmap(41, 41);
    const dashed = new Bitmap(41, 41);
    strokeEllipse(solid, solid.bounds, pencil, BLACK);
    strokeEllipse(dashed, dashed.bounds, pencil, BLACK, { dash: 'dashed' });
    const ink = countWhere(dashed, (p) => p === BLACK);
    expect(ink).toBeGreaterThan(40);
    expect(dashed.pixelAt(20, 20)).toBe(WHITE);
  });

  it('A filled polygon covers its interior', () => {
    const bmp = new Bitmap(12, 12);
    fillPolygon(bmp, [point(6, 1), point(10, 9), point(2, 9)], BLACK);
    expect(bmp.pixelAt(6, 7)).toBe(BLACK);
    expect(bmp.pixelAt(1, 1)).toBe(WHITE);
  });

  it('A polygon that crosses itself is hollow where it overlaps', () => {
    // A five-point star drawn as one line: even-odd leaves the middle empty.
    const bmp = new Bitmap(41, 41);
    const star = [0, 2, 4, 1, 3].map((i) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * i) / 5;
      return point(20 + Math.round(19 * Math.cos(angle)), 20 + Math.round(19 * Math.sin(angle)));
    });
    fillPolygon(bmp, star, BLACK);
    expect(bmp.pixelAt(20, 20)).toBe(WHITE);
    expect(bmp.pixelAt(20, 6)).toBe(BLACK);
  });

  it('An arrow is wider at its head than along its shaft', () => {
    const bmp = new Bitmap(60, 21);
    const dirty = strokeArrow(bmp, point(4, 10), point(55, 10), new Brush('round', 2), BLACK);
    const ink = (x: number): number => {
      let n = 0;
      for (let y = 0; y < 21; y++) if (bmp.pixelAt(x, y) !== WHITE) n++;
      return n;
    };
    expect(ink(15)).toBe(2);
    expect(ink(48)).toBeGreaterThan(5);
    expect(sameOutside(bmp, new Bitmap(60, 21), dirty)).toBe(true);
  });

  it('A curve ends on its ends and passes through the point it was bent to', () => {
    const bmp = new Bitmap(60, 40);
    strokeCurve(bmp, point(5, 30), point(30, 8), point(55, 30), pencil, BLACK);
    for (const [x, y] of [
      [5, 30],
      [30, 8],
      [55, 30],
    ] as const) {
      expect(bmp.pixelAt(x, y)).toBe(BLACK);
    }
  });
});

describe('Flood fill', () => {
  const canvasWithBox = (): Bitmap => {
    const bmp = new Bitmap(12, 12);
    strokeRect(bmp, pixelRect(2, 2, 8, 8), pencil, BLACK);
    return bmp;
  };

  it('Fill stays inside a closed border', () => {
    const bmp = canvasWithBox();
    floodFill(bmp, point(5, 5), RED);
    expect(bmp.pixelAt(5, 5)).toBe(RED);
    expect(bmp.pixelAt(2, 2)).toBe(BLACK);
    expect(bmp.pixelAt(0, 0)).toBe(WHITE);
  });

  it('Fill leaks through a one-pixel gap, as a bucket should', () => {
    const bmp = canvasWithBox();
    bmp.setPixel(5, 2, WHITE);
    floodFill(bmp, point(5, 5), RED);
    expect(bmp.pixelAt(0, 0)).toBe(RED);
  });

  it('Filling with the colour already there terminates immediately', () => {
    const bmp = new Bitmap(64, 64);
    expect(floodFill(bmp, point(10, 10), WHITE)).toEqual(EMPTY_RECT);
    expect(bmp.words.every((p) => p === WHITE)).toBe(true);
  });

  it('Tolerance absorbs near-matching neighbours', () => {
    const strict = new Bitmap(8, 8);
    strict.setPixel(4, 4, rgba8(250, 250, 250));
    const loose = strict.clone();
    floodFill(strict, point(0, 0), RED, { tolerance: 0 });
    expect(strict.pixelAt(4, 4)).not.toBe(RED);
    floodFill(loose, point(0, 0), RED, { tolerance: 10 });
    expect(loose.pixelAt(4, 4)).toBe(RED);
  });

  it('A fill tells black from transparent, which differ in alpha alone', () => {
    const bmp = new Bitmap(8, 8, CLEAR);
    bmp.setPixel(4, 4, BLACK);
    floodFill(bmp, point(0, 0), RED, { tolerance: 32 });
    expect(bmp.pixelAt(0, 0)).toBe(RED);
    expect(bmp.pixelAt(4, 4)).toBe(BLACK);
  });

  it('Non-contiguous fill reaches isolated regions', () => {
    const bmp = canvasWithBox();
    floodFill(bmp, point(0, 0), RED, { contiguous: false });
    expect(bmp.pixelAt(0, 0)).toBe(RED);
    expect(bmp.pixelAt(5, 5)).toBe(RED);
    expect(bmp.pixelAt(2, 2)).toBe(BLACK);
  });

  it('Flood selection finds the same connected region without changing pixels', () => {
    const bmp = canvasWithBox();
    const before = bmp.clone();
    const selection = floodSelection(bmp, point(0, 0))!;
    expect(selectionContains(selection, point(0, 0))).toBe(true);
    expect(selectionContains(selection, point(5, 5))).toBe(false);
    expect(selection.mask).not.toBeNull();
    expect(bmp.equals(before)).toBe(true);
  });

  it('A solid region is a plain rectangle, trimmed to itself', () => {
    expect(floodSelection(canvasWithBox(), point(5, 5))).toEqual({
      bounds: pixelRect(3, 3, 6, 6),
      mask: null,
    });
  });

  it('Filling a large open canvas completes without recursing', () => {
    const bmp = new Bitmap(400, 400);
    expect(floodFill(bmp, point(200, 200), RED)).toEqual(bmp.bounds);
    expect(bmp.words.every((p) => p === RED)).toBe(true);
  });

  it('Filling outside the canvas is a no-op', () => {
    expect(floodFill(new Bitmap(4, 4), point(-1, -1), BLACK)).toEqual(EMPTY_RECT);
  });

  it('Matches a plain four-way search on random mazes', () => {
    const random = new SprayRandom(0, 77);
    for (let round = 0; round < 60; round++) {
      const bmp = new Bitmap(23, 17);
      for (let i = 0; i < bmp.words.length; i++) {
        const level = 200 + (random.next()[1] % 4) * 8;
        bmp.words[i] = rgba8(level, level, level);
      }
      const origin = point(random.next()[1] % 23, random.next()[1] % 17);
      const tolerance = [0, 8, 16][round % 3]!;
      const target = redOf(bmp.pixelAt(origin.x, origin.y)!);
      const expected = new Set<number>();
      const queue: PixelPoint[] = [origin];
      for (let p = queue.pop(); p; p = queue.pop()) {
        const pixel = bmp.pixelAt(p.x, p.y);
        const key = p.y * 23 + p.x;
        if (pixel === undefined || expected.has(key)) continue;
        if (Math.abs(redOf(pixel) - target) > tolerance) continue;
        expected.add(key);
        queue.push(point(p.x + 1, p.y), point(p.x - 1, p.y));
        queue.push(point(p.x, p.y + 1), point(p.x, p.y - 1));
      }
      const dirty = floodFill(bmp, origin, RED, { tolerance });
      const filled = new Set<number>();
      bmp.words.forEach((p, i) => p === RED && filled.add(i));
      expect(filled).toEqual(expected);
      const xs = [...expected].map((i) => i % 23);
      const ys = [...expected].map((i) => Math.floor(i / 23));
      const left = Math.min(...xs);
      const top = Math.min(...ys);
      expect(dirty).toEqual(
        pixelRect(left, top, Math.max(...xs) - left + 1, Math.max(...ys) - top + 1),
      );
    }
  });
});

describe('Bucket default tolerance', () => {
  // A flat field with the noise a screenshot carries, beside a real edge.
  const noisyPair = (): Bitmap => {
    const bmp = new Bitmap(40, 20);
    for (let y = 0; y < 20; y++) {
      for (let x = 0; x < 40; x++) {
        const level = (x < 20 ? 100 : 160) + ((x * 7 + y * 13) % 7);
        bmp.setPixel(x, y, rgba8(level, level, level));
      }
    }
    return bmp;
  };
  const tolerance = DEFAULT_TOOL_SETTINGS.fillTolerance;

  it('Exact match fills almost nothing on noisy artwork', () => {
    const filled = floodFill(noisyPair(), point(4, 4), RED);
    expect(filled.width * filled.height).toBeLessThan(40);
  });

  it('The shipped default covers the whole noisy field', () => {
    expect(tolerance).toBeGreaterThan(6);
    const filled = floodFill(noisyPair(), point(4, 4), RED, { tolerance });
    expect([filled.width, filled.height]).toEqual([20, 20]);
  });

  it('The shipped default still stops at a real edge', () => {
    const bmp = noisyPair();
    floodFill(bmp, point(4, 4), RED, { tolerance });
    expect(bmp.pixelAt(30, 10)).not.toBe(RED);
  });
});

describe('Smooth segment band', () => {
  /** The same stroke with every pixel of the padded box visited: what the banded rows must match. */
  function fullBox(
    bitmap: Bitmap,
    a: PixelPoint,
    b: PixelPoint,
    width: number,
    colour: Rgba8,
    dash: StrokeDash,
  ): PixelRect {
    const half = width / 2;
    const [ax, ay, bx, by] = [a.x + 0.5, a.y + 0.5, b.x + 0.5, b.y + 0.5];
    const [vx, vy] = [bx - ax, by - ay];
    const lengthSquared = vx * vx + vy * vy;
    const length = Math.sqrt(lengthSquared);
    const pad = Math.ceil(half) + 1;
    const box = intersectRects(
      pixelRect(
        Math.min(a.x, b.x) - pad,
        Math.min(a.y, b.y) - pad,
        Math.abs(a.x - b.x) + 1 + pad * 2,
        Math.abs(a.y - b.y) + 1 + pad * 2,
      ),
      bitmap.bounds,
    );
    const runs = dashRuns(dash, width);
    const touched: PixelPoint[] = [];
    for (let y = box.y; y < box.y + box.height; y++) {
      for (let x = box.x; x < box.x + box.width; x++) {
        const [px, py] = [x + 0.5, y + 0.5];
        let t = 0;
        if (lengthSquared > 0) {
          t = Math.min(Math.max(((px - ax) * vx + (py - ay) * vy) / lengthSquared, 0), 1);
        }
        const [dx, dy] = [px - (ax + t * vx), py - (ay + t * vy)];
        const coverage = Math.min(1, half + 0.5 - Math.sqrt(dx * dx + dy * dy));
        if (coverage <= 0) continue;
        if (runs && Math.trunc(t * length) % (runs.on + runs.off) >= runs.on) continue;
        const under = bitmap.pixelAt(x, y)!;
        if (colour === CLEAR) {
          bitmap.setPixel(x, y, withCoverage(under, Math.round((1 - coverage) * 255)));
        } else {
          const scaled = [0, 8, 16, 24].map((s) => Math.round(((colour >>> s) & 255) * coverage));
          if (scaled[3] === 0) continue;
          const src = rgba8(scaled[0]!, scaled[1]!, scaled[2]!, scaled[3]);
          bitmap.setPixel(x, y, compositeOver(src, under));
        }
        touched.push(point(x, y));
      }
    }
    if (touched.length === 0) return EMPTY_RECT;
    const xs = touched.map((p) => p.x);
    const ys = touched.map((p) => p.y);
    const [left, top] = [Math.min(...xs), Math.min(...ys)];
    return pixelRect(left, top, Math.max(...xs) - left + 1, Math.max(...ys) - top + 1);
  }

  function check(random: SprayRandom, cases: number, width: number, height: number, reach: number) {
    const colours = [rgba8(20, 90, 200), rgba8(120, 30, 60, 150), CLEAR];
    const below = (n: number): number => random.next()[1] % n;
    const coordinate = (extent: number): number => below(extent + 2 * reach) - reach;
    for (let i = 0; i < cases; i++) {
      const a = point(coordinate(width), coordinate(height));
      const b = i % 9 === 0 ? a : point(coordinate(width), coordinate(height));
      const weight = below(24) + 1;
      const colour = colours[i % 3]!;
      const dash = STROKE_DASHES[(i * 2 + Math.floor(i / 3)) % 3]!;
      const expected = new Bitmap(width, height, rgba8(100, 100, 100, 200));
      expected.fill(pixelRect(0, 0, width / 2, height), WHITE);
      const actual = expected.clone();
      const expectedDirty = fullBox(expected, a, b, weight, colour, dash);
      expect(strokeSegmentSmooth(actual, a, b, weight, colour, dash)).toEqual(expectedDirty);
      expect(actual.equals(expected)).toBe(true);
    }
  }

  it("Clipping rows to the line's band draws exactly what the full box drew", () => {
    const random = new SprayRandom(0, 0x5e6ba4d);
    check(random, 360, 64, 48, 30);
    check(random, 24, 200, 150, 2_000);
  });

  it('Absurdly distant endpoints still draw what the full box drew', () => {
    const far = Number.MAX_SAFE_INTEGER - 101;
    for (const [a, b] of [
      [point(0, 0), point(far, 1)],
      [point(-(far - 1) / 2, 20), point((far - 1) / 2, 30)],
      [point(10, -3_000_000), point(40, 3_000_000)],
      [point(-1_000_000_000_000, 5), point(30, 25)],
    ] as const) {
      const expected = new Bitmap(64, 48);
      const actual = new Bitmap(64, 48);
      const expectedDirty = fullBox(expected, a, b, 3, BLACK, 'solid');
      expect(strokeSegmentSmooth(actual, a, b, 3, BLACK)).toEqual(expectedDirty);
      expect(actual.equals(expected)).toBe(true);
    }
  });
});

describe('Smooth edges', () => {
  // Partial coverage over opaque paint shows in the channels, never in alpha.
  const midTones = (bmp: Bitmap): number => countWhere(bmp, (p) => redOf(p) > 8 && redOf(p) < 247);

  it('An aliased diagonal has no mid tones', () => {
    const bmp = new Bitmap(60, 40);
    strokeLine(bmp, point(4, 6), point(55, 33), new Brush('round', 3), BLACK);
    expect(midTones(bmp)).toBe(0);
  });

  it('A smooth diagonal fills the steps with mid tones', () => {
    const bmp = new Bitmap(60, 40);
    strokeSegmentSmooth(bmp, point(4, 6), point(55, 33), 3, BLACK);
    expect(midTones(bmp)).toBeGreaterThan(40);
  });

  it('A smooth stroke is the same both ways', () => {
    const forward = new Bitmap(40, 30);
    const backward = new Bitmap(40, 30);
    strokeSegmentSmooth(forward, point(3, 4), point(36, 25), 3, BLACK);
    strokeSegmentSmooth(backward, point(36, 25), point(3, 4), 3, BLACK);
    expect(forward.equals(backward)).toBe(true);
  });

  it('A zero-length segment is one round cap', () => {
    const dirty = strokeSegmentSmooth(new Bitmap(20, 20), point(10, 10), point(10, 10), 4, BLACK);
    expect(isEmptyRect(dirty)).toBe(false);
    expect(dirty.width).toBeLessThanOrEqual(6);
    expect(dirty.height).toBeLessThanOrEqual(6);
  });

  it('Smoothing stays inside the canvas', () => {
    const bmp = new Bitmap(12, 12);
    const dirty = strokeSegmentSmooth(bmp, point(-20, -20), point(30, 30), 6, BLACK);
    expect(dirty).toEqual(bmp.bounds);
  });

  it('The curve through the samples ends on the sample, in small steps', () => {
    const path = catmullRom(point(0, 0), point(10, 0), point(30, 20), point(30, 40));
    expect(path.at(-1)).toEqual(point(30, 20));
    expect(path.length).toBe(14);
    expect(catmullRom(point(0, 0), point(5, 5), point(6, 5), point(9, 9))).toEqual([point(6, 5)]);
  });
});
