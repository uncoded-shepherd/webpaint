import { afterAll, describe, expect, it } from 'vitest';
import { Brush } from '../src/pixels/brush.ts';
import { floodFill, stamp } from '../src/pixels/raster.ts';
import { SprayRandom } from '../src/pixels/sprayRandom.ts';
import type { PixelPoint } from '../src/index.ts';
import {
  BLACK,
  Bitmap,
  PaintEngine,
  WHITE,
  colourToPixel,
  pixelRect,
  point,
  rgba8,
  toImageData,
} from '../src/index.ts';
import { bestOf, writeResults } from './measure.ts';

afterAll(writeResults);

const INK = colourToPixel({ red: 0.2, green: 0.4, blue: 0.9, alpha: 1 });

describe('The throughput guards of the reference', () => {
  it('A long freehand stroke on a large canvas stays interactive', () => {
    const path: PixelPoint[] = [];
    for (let x = 20; x < 1980; x += 4) {
      path.push(point(x, Math.round(750 + Math.sin(x / 60) * 400)));
    }
    let engine: PaintEngine;
    const ms = bestOf(
      'freehand stroke, 2000x1500, soft 24 px',
      5,
      () => {
        engine.beginStroke(path[0]!);
        for (const p of path) engine.continueStroke(p);
        engine.endStroke();
      },
      () => {
        engine = new PaintEngine(new Bitmap(2000, 1500), {
          settings: { tool: 'brush', brushShape: 'soft', brushSize: 24 },
        });
      },
    );
    expect(ms, 'a stroke this slow drops frames on a large canvas').toBeLessThan(500);
  });

  it('Stamping is not dominated by per-pixel transcendental maths', () => {
    const bitmap = new Bitmap(1200, 1200);
    const brush = new Brush('soft', 48);
    const ms = bestOf('400 soft stamps, 48 px', 5, () => {
      for (let i = 0; i < 400; i++) {
        stamp(bitmap, brush, INK, point(100 + ((i * 7) % 1000), 100 + ((i * 13) % 1000)));
      }
    });
    expect(ms).toBeLessThan(400);
  });

  it('Filling a large region completes promptly', () => {
    const bitmap = new Bitmap(2000, 1500, WHITE);
    let colour = WHITE;
    const ms = bestOf(
      'flood fill, 2000x1500',
      5,
      () => floodFill(bitmap, point(0, 0), colour, { tolerance: 0 }),
      () => {
        colour = colour === INK ? BLACK : INK;
      },
    );
    expect(bitmap.pixelAt(1999, 1499)).toBe(colour);
    expect(ms).toBeLessThan(600);
  });

  it('Undo capture is proportional to the stroke, not the canvas', () => {
    const engine = new PaintEngine(new Bitmap(3000, 2000), { settings: { tool: 'pencil' } });
    engine.beginStroke(point(1500, 1000));
    engine.endStroke();
    expect(engine.undoStack.byteCount, 'one dot must not store the canvas').toBeLessThan(4096);
  });

  it('Building a display image from a large canvas is fast enough to be per-frame', () => {
    const bitmap = new Bitmap(2000, 1500, INK);
    const ms = bestOf('20 display images, 2000x1500', 3, () => {
      for (let i = 0; i < 20; i++) toImageData(bitmap);
    });
    expect(ms).toBeLessThan(900);
  });
});

describe('Gestures on large canvases', () => {
  it('Shape preview redraws without copying the whole canvas each time', () => {
    let engine: PaintEngine;
    const ms = bestOf(
      '60 shape previews, 2000x1500',
      5,
      () => {
        engine.beginStroke(point(100, 100));
        for (let i = 0; i < 60; i++) engine.continueStroke(point(200 + i * 20, 200 + i * 15));
        engine.endStroke();
      },
      () => {
        engine = new PaintEngine(new Bitmap(2000, 1500), {
          settings: { tool: 'shape', shapeKind: 'ellipse', brushSize: 4 },
        });
      },
    );
    expect(ms).toBeLessThan(900);
  });

  it.each(['highlighter', 'clone', 'soften'] as const)(
    'A %s stroke on an 8K canvas costs what it paints, not what the canvas holds',
    (kind) => {
      let engine: PaintEngine;
      const ms = bestOf(
        `300 ${kind} moves, 7680x4320`,
        3,
        () => {
          for (let i = 0; i < 300; i++) engine.continueStroke(point(1000 + i * 4, 1000 + (i % 7)));
        },
        () => {
          engine = new PaintEngine(new Bitmap(7680, 4320), {
            settings: {
              tool: kind === 'highlighter' ? kind : 'clone',
              cloneMode: kind === 'soften' ? 'soften' : 'clone',
              brushSize: 24,
            },
          });
          engine.setCloneSource(point(3000, 3000));
          engine.beginStroke(point(1000, 1000));
        },
      );
      expect(ms).toBeLessThan(120);
    },
  );

  it('Resizing a large paste does not render it on every mouse move', () => {
    const engine = new PaintEngine(new Bitmap(4000, 3000));
    engine.paste(new Bitmap(2880, 1800, BLACK));
    const { x, y, width, height } = engine.floating!.frame;
    const corner = point(x + width - 1, y + height - 1);
    engine.beginStroke(corner);
    let sixty = 0;
    const ms = bestOf('60 resize moves of a 2880x1800 paste', 5, () => {
      sixty++;
      for (let step = 1; step <= 60; step++) {
        engine.continueStroke(point(corner.x - step * 10 - sixty, corner.y - step * 6));
      }
    });
    expect(ms).toBeLessThan(60);
  });

  it('Dragging a spotlight on a 4K canvas repaints only what changed', () => {
    const engine = new PaintEngine(new Bitmap(3840, 2160), { settings: { tool: 'spotlight' } });
    engine.beginStroke(point(1000, 600));
    engine.continueStroke(point(1200, 800));
    let i = 0;
    const ms = bestOf('spotlight move, 4K, 600x400', 50, () => {
      engine.continueStroke(point(1600 + (++i % 9), 1000 + (i % 5)));
    });
    expect(ms).toBeLessThan(16);
  });
});

// ARCHITECTURE section 11. The rest of each budget (the blit, the browser) is
// measured end to end, so these leave it room.
describe('Budgets on a 4K canvas', () => {
  const WIDTH = 3840;
  const HEIGHT = 2160;

  it('A brush stamp and the conversion of its dirty rect take under 2 ms', () => {
    const engine = new PaintEngine(new Bitmap(WIDTH, HEIGHT, WHITE), {
      settings: { tool: 'brush', brushShape: 'soft', brushSize: 96 },
    });
    engine.beginStroke(point(100, 1000));
    let x = 100;
    const ms = bestOf('stamp and convert, 4K, soft 96 px', 200, () => {
      const dirty = engine.continueStroke(point((x += 12), 1000));
      if (dirty) toImageData(engine.canvas, dirty);
    });
    expect(ms).toBeLessThan(2);
  });

  it.each([
    ['brush', { tool: 'brush', brushShape: 'slash', brushSize: 96 }],
    ['pencil', { tool: 'pencil', pencilShape: 'slash', pencilSize: 96 }],
    ['spray can', { tool: 'spray', spraySize: 96, sprayDensity: 0.6 }],
  ] as const)('So does the widest %s', (name, settings) => {
    const engine = new PaintEngine(new Bitmap(WIDTH, HEIGHT, WHITE), { settings });
    engine.beginStroke(point(100, 1000));
    let x = 100;
    const ms = bestOf(`stamp and convert, 4K, ${name} 96 px`, 200, () => {
      const dirty = engine.continueStroke(point((x += 12), 1000 + (x % 7)));
      if (dirty) toImageData(engine.canvas, dirty);
    });
    expect(ms).toBeLessThan(2);
  });

  it('Landing a full-canvas paste and dragging out a lasso stay quick', () => {
    let engine: PaintEngine;
    const landing = bestOf(
      'land a full-canvas paste, 4K',
      3,
      () => engine.commitFloating(),
      () => {
        engine = new PaintEngine(new Bitmap(WIDTH, HEIGHT, WHITE));
        engine.paste(new Bitmap(WIDTH, HEIGHT, 0x80000000));
      },
    );
    expect(landing).toBeLessThan(400);
    engine!.updateSettings({ tool: 'select', selectionKind: 'lasso' });
    engine!.beginStroke(point(1920, 100));
    let turn = 0;
    const move = bestOf('lasso move, 4K', 60, () => {
      const angle = (++turn / 60) * 2 * Math.PI;
      engine.continueStroke(point(1920 + 1800 * Math.sin(angle), 1080 - 980 * Math.cos(angle)));
    });
    expect(move).toBeLessThan(16);
  });

  it('A flood fill of the whole canvas takes under 150 ms', () => {
    let engine: PaintEngine;
    const ms = bestOf(
      'flood fill, 4K',
      5,
      () => engine.beginStroke(point(0, 0)),
      () => {
        engine = new PaintEngine(new Bitmap(WIDTH, HEIGHT, WHITE), { settings: { tool: 'fill' } });
      },
    );
    expect(engine!.canvas.pixelAt(WIDTH - 1, HEIGHT - 1)).toBe(BLACK);
    expect(ms).toBeLessThan(150);
  });

  /** Lines all over a page, and a grid that fences in many parts of it. */
  function drawing(width: number, height: number): Bitmap {
    const engine = new PaintEngine(new Bitmap(width, height, WHITE), {
      settings: { tool: 'brush', brushSize: 6, smoothEdges: true },
    });
    for (let i = 1; i < 12; i++) {
      engine.beginStroke(point(Math.round((width * i) / 12), 60));
      engine.endStroke(point(Math.round((width * (i + 0.5)) / 13), height - 60));
      engine.beginStroke(point(60, Math.round((height * i) / 12)));
      engine.endStroke(point(width - 60, Math.round((height * (i + 0.4)) / 13)));
    }
    return engine.canvas;
  }
  function noisy(width: number, height: number): Bitmap {
    const out = new Bitmap(width, height, WHITE);
    const random = new SprayRandom(3, 5);
    // Every other pixel near white is kept, so that edges are everywhere.
    for (let i = 0; i < out.words.length; i++) {
      const level = 200 + (random.next()[1] % 56);
      out.words[i] = rgba8(level, level, level);
    }
    out.fill(pixelRect(0, 0, width, 40), WHITE);
    return out;
  }

  it.each([
    ['a drawing, 4K', WIDTH, HEIGHT, drawing, 400],
    ['noise, 4K', WIDTH, HEIGHT, noisy, 1500],
    ['a drawing, the largest canvas', 8192, 4096, drawing, 1600],
  ])('Remove background in time: %s', { timeout: 60_000 }, (name, width, height, make, budget) => {
    const picture = make(width, height);
    let engine: PaintEngine;
    const fresh = (): void => {
      engine = new PaintEngine(picture.clone());
    };
    const ms = bestOf(`remove background, ${name}`, 5, () => engine.removeBackground(), fresh);
    expect(engine!.closedAreas!.count).toBeGreaterThan(1);
    const again = bestOf(
      `clear closed-in areas, ${name}`,
      3,
      () => engine.clearClosedAreas(),
      () => {
        fresh();
        engine.removeBackground();
      },
    );
    expect(ms).toBeLessThan(budget);
    // It takes the step back first and makes it again.
    expect(again).toBeLessThan(budget * 1.5);
  });
});
