import { describe, expect, it } from 'vitest';
import type { DirtyRect, PixelPoint, ShapeKind, ToolSettings } from '../src/index.ts';
import {
  BLACK,
  Bitmap,
  CLEAR,
  COLOUR_BLACK,
  COLOUR_CLEAR,
  COLOUR_WHITE,
  PaintEngine,
  SHAPE_KINDS,
  SHAPE_NAMES,
  SHAPE_STYLES,
  STROKE_DASHES,
  WHITE,
  colourFromHex,
  colourToPixel,
  isMultiStepShape,
  paintColour,
  rectArea,
  redOf,
  unionDirty,
  unionRects,
} from '../src/index.ts';
import { Brush } from '../src/pixels/brush.ts';
import { strokeCurve } from '../src/pixels/raster.ts';
import {
  at,
  blockText,
  click,
  countWhere,
  engineWith,
  hex,
  sameOutside,
  sweep,
} from './helpers.ts';

const RED = colourToPixel(hex('FF0000'));
const ONE_DRAG = SHAPE_KINDS.filter((kind) => !isMultiStepShape(kind));

const shapeEngine = (
  shapeKind: ShapeKind,
  settings: Partial<ToolSettings> = {},
  width = 100,
  height = width,
): PaintEngine =>
  engineWith({ tool: 'shape', shapeKind, brushSize: 2, ...settings }, width, height);

const corners = (engine: PaintEngine, points: readonly PixelPoint[]): void =>
  points.forEach((p) => click(engine, p));

describe('Engine gestures', () => {
  it('A dragged shape previews without accumulating ghosts', () => {
    const engine = shapeEngine('rectangle', { brushSize: 1 }, 40);
    engine.beginStroke(at(5, 5));
    engine.continueStroke(at(35, 35));
    engine.continueStroke(at(15, 15));
    engine.endStroke();
    expect(engine.canvas.pixelAt(15, 15)).toBe(BLACK);
    expect(engine.canvas.pixelAt(35, 35)).toBe(WHITE);
    expect(engine.canvas.pixelAt(35, 20)).toBe(WHITE);
  });

  it('Cancelling a shape restores the canvas exactly', () => {
    const engine = shapeEngine('ellipse', {}, 32);
    const pristine = engine.canvas.clone();
    engine.beginStroke(at(4, 4));
    engine.continueStroke(at(28, 28));
    expect(engine.canvas.equals(pristine)).toBe(false);
    engine.cancelStroke();
    expect(engine.canvas.equals(pristine)).toBe(true);
    expect(engine.canUndo).toBe(false);
  });

  it('Shift constrains a rectangle to a square', () => {
    const engine = shapeEngine('rectangle', { brushSize: 1 }, 60);
    sweep(engine, at(5, 5), at(45, 20), { constrained: true });
    expect(engine.canvas.pixelAt(45, 45)).toBe(BLACK);
    expect(engine.canvas.pixelAt(5, 45)).toBe(BLACK);
  });

  it('Shift snaps a line to the horizontal', () => {
    const engine = shapeEngine('line', { brushSize: 1 }, 60);
    sweep(engine, at(5, 30), at(50, 33), { constrained: true });
    for (let x = 5; x <= 50; x++) expect(engine.canvas.pixelAt(x, 30)).toBe(BLACK);
    expect(engine.canvas.pixelAt(50, 33)).toBe(WHITE);
  });

  it('Shift snaps a line to the vertical and to 45 degrees, whichever way it goes', () => {
    const drawn = (to: PixelPoint): Bitmap => {
      const engine = shapeEngine('line', { brushSize: 1, smoothEdges: false }, 60);
      sweep(engine, at(30, 30), to, { constrained: true });
      return engine.canvas;
    };
    const vertical = drawn(at(33, 5));
    expect(vertical.pixelAt(30, 5)).toBe(BLACK);
    expect(countWhere(vertical, (p) => p === BLACK)).toBe(26);
    const diagonal = drawn(at(10, 48));
    for (let i = 0; i <= 20; i++) expect(diagonal.pixelAt(30 - i, 30 + i)).toBe(BLACK);
  });

  it('A rounded rectangle rounds its corners and leaves no stray arcs', () => {
    const engine = shapeEngine('roundedRectangle', { brushSize: 1, cornerRadius: 12 }, 80);
    sweep(engine, at(10, 10), at(69, 69));
    const { canvas } = engine;
    expect(canvas.pixelAt(10, 10)).toBe(WHITE);
    expect(canvas.pixelAt(69, 69)).toBe(WHITE);
    expect(canvas.pixelAt(40, 10)).toBe(BLACK);
    expect(canvas.pixelAt(10, 40)).toBe(BLACK);
    for (let y = 26; y <= 53; y++) {
      for (let x = 26; x <= 53; x++) expect(canvas.pixelAt(x, y)).toBe(WHITE);
    }
  });

  it('Outline and fill uses both colours', () => {
    const engine = shapeEngine('rectangle', { brushSize: 1, shapeStyle: 'outlineAndFill' }, 40);
    engine.colours = { foreground: COLOUR_BLACK, background: hex('FF0000') };
    sweep(engine, at(5, 5), at(34, 34));
    expect(engine.canvas.pixelAt(5, 5)).toBe(BLACK);
    expect(engine.canvas.pixelAt(20, 20)).toBe(RED);
  });

  it('A filled shape uses the colour loaded by the button', () => {
    const engine = shapeEngine('rectangle', { brushSize: 1, shapeStyle: 'filled' }, 40);
    engine.colours = { foreground: COLOUR_BLACK, background: COLOUR_WHITE };
    sweep(engine, at(5, 5), at(34, 34));
    expect(engine.canvas.pixelAt(20, 20)).toBe(BLACK);
  });
});

describe('Every shape', () => {
  it('Every drawn shape marks its own box and no more', () => {
    for (const kind of ONE_DRAG) {
      const engine = shapeEngine(kind, { shapeStyle: 'outlineAndFill' });
      sweep(engine, at(20, 20), at(80, 80));
      expect(
        countWhere(engine.canvas, (p) => p !== WHITE),
        `${kind} drew nothing`,
      ).toBeGreaterThan(0);
      // A couple of pixels of slack for the stroke's own width.
      expect(
        sameOutside(engine.canvas, new Bitmap(100, 100), { x: 16, y: 16, width: 69, height: 69 }),
        `${kind} painted outside its box`,
      ).toBe(true);
    }
  });

  it.each(ONE_DRAG)('%s is one step with its own name, and undo restores it exactly', (kind) => {
    const engine = shapeEngine(kind, { shapeStyle: 'outlineAndFill' });
    const pristine = engine.canvas.clone();
    engine.beginStroke(at(20, 20));
    engine.continueStroke(at(90, 60));
    engine.endStroke(at(70, 80));
    expect(engine.undoStack.undoCount).toBe(1);
    expect(engine.undoStack.undoActionName).toBe(SHAPE_NAMES[kind]);
    const drawn = engine.canvas.clone();
    engine.undo();
    expect(engine.canvas.equals(pristine)).toBe(true);
    engine.redo();
    expect(engine.canvas.equals(drawn)).toBe(true);
  });

  it.each(SHAPE_KINDS)('%s: a click, or a drag back to where it began, leaves nothing', (kind) => {
    const engine = shapeEngine(kind, { shapeStyle: 'outlineAndFill', brushSize: 12 });
    const pristine = engine.canvas.clone();
    engine.beginStroke(at(50, 50));
    engine.continueStroke(at(80, 70));
    engine.continueStroke(at(50, 50));
    engine.endStroke(at(50, 50));
    engine.commitPendingShape();
    expect(engine.canvas.equals(pristine)).toBe(true);
    expect(engine.canUndo, 'an empty step in the history').toBe(false);
  });

  it.each(ONE_DRAG)('%s: a right-button drag swaps the pair', (kind) => {
    const colours = { foreground: hex('CC3300'), background: hex('0055CC') };
    const left = shapeEngine(kind, { shapeStyle: 'outlineAndFill' });
    left.colours = colours;
    const right = shapeEngine(kind, { shapeStyle: 'outlineAndFill' });
    right.colours = { foreground: colours.background, background: colours.foreground };
    sweep(left, at(20, 20), at(80, 70));
    sweep(right, at(20, 20), at(80, 70), { button: 'secondary' });
    expect(left.canvas.equals(right.canvas)).toBe(true);
  });

  it.each(ONE_DRAG)('%s draws the same whichever corner the drag starts from', (kind) => {
    if (kind === 'line' || kind === 'arrow') return;
    const drawn = (a: PixelPoint, b: PixelPoint): Bitmap => {
      const engine = shapeEngine(kind, { shapeStyle: 'outlineAndFill' });
      sweep(engine, a, b);
      return engine.canvas;
    };
    const expected = drawn(at(20, 20), at(81, 70));
    expect(drawn(at(81, 70), at(20, 20)).equals(expected)).toBe(true);
    expect(drawn(at(20, 70), at(81, 20)).equals(expected)).toBe(true);
  });

  it('A fill reaches the outline of every closed shape, in every weight, dash and edge', () => {
    // Clear paper, so a pixel the fill and the outline both missed is a hole.
    const flood = (bitmap: Bitmap): number => {
      const engine = new PaintEngine(bitmap, { settings: { tool: 'fill', fillTolerance: 0 } });
      engine.beginStroke(at(0, 0));
      return countWhere(engine.canvas, (p) => p === CLEAR);
    };
    for (const shapeKind of ONE_DRAG) {
      if (shapeKind === 'line' || shapeKind === 'arrow') continue;
      for (const smoothEdges of [true, false]) {
        const drags = [1, 2, 5, 12].flatMap((brushSize) =>
          [at(99, 95), at(72, 60), at(75, 67), at(61, 98)].map((far) => ({ brushSize, far })),
        );
        for (const { brushSize, far } of drags) {
          const canvas = new Bitmap(120, 120, CLEAR);
          const engine = new PaintEngine(canvas, {
            settings: {
              tool: 'shape',
              shapeKind,
              brushSize,
              smoothEdges,
              shapeStyle: 'outlineAndFill',
            },
            colours: { foreground: COLOUR_BLACK, background: hex('FF0000') },
          });
          sweep(engine, at(20, 20), far);
          const what = `${shapeKind} to ${far.x}, ${brushSize} px, ${smoothEdges ? 'smooth' : 'hard'}`;
          expect(
            countWhere(canvas, (p) => p === RED),
            `${what}: no fill`,
          ).toBeGreaterThan(5);
          expect(flood(canvas.clone()), `${what}: a gap inside`).toBe(0);
        }
      }
    }
  });

  it('A filled box covers exactly what was dragged, whatever the weight', () => {
    for (const shapeKind of ['rectangle', 'roundedRectangle', 'ellipse'] as const) {
      const engine = shapeEngine(shapeKind, { shapeStyle: 'filled', brushSize: 40 });
      sweep(engine, at(20, 30), at(59, 49));
      expect(
        sameOutside(engine.canvas, new Bitmap(100, 100), { x: 19, y: 29, width: 42, height: 22 }),
      ).toBe(true);
      for (const [x, y] of [
        [40, 30],
        [40, 49],
        [20, 40],
        [59, 40],
      ] as const) {
        expect(
          redOf(engine.canvas.pixelAt(x, y)!),
          `${shapeKind} stops short at ${x}, ${y}`,
        ).toBeLessThan(128);
      }
    }
  });

  it('A translucent shape is one tone: no part is laid down twice', () => {
    for (const shapeKind of ONE_DRAG) {
      for (const shapeStyle of SHAPE_STYLES) {
        for (const smoothEdges of [true, false]) {
          const engine = shapeEngine(shapeKind, { shapeStyle, smoothEdges, brushSize: 7 });
          const half = paintColour(0, 0, 0, 0.5);
          engine.colours = { foreground: half, background: COLOUR_WHITE };
          sweep(engine, at(20, 20), at(80, 80));
          const darkest = redOf(colourToPixel(half) >>> 0) + 127;
          expect(
            countWhere(engine.canvas, (p) => redOf(p) < darkest - 1),
            `${shapeKind}, ${shapeStyle}`,
          ).toBe(0);
          expect(countWhere(engine.canvas, (p) => redOf(p) <= darkest + 1)).toBeGreaterThan(20);
        }
      }
    }
  });

  it('A transparent colour cuts the shape out instead of doing nothing', () => {
    for (const shapeKind of ONE_DRAG) {
      const engine = new PaintEngine(new Bitmap(100, 100, RED), {
        settings: { tool: 'shape', shapeKind, brushSize: 6, shapeStyle: 'filled' },
        colours: { foreground: COLOUR_CLEAR, background: COLOUR_WHITE },
      });
      sweep(engine, at(20, 20), at(80, 80));
      expect(
        countWhere(engine.canvas, (p) => p === CLEAR),
        shapeKind,
      ).toBeGreaterThan(50);
    }
  });

  it('Dashes and dots leave gaps in every outline that takes them', () => {
    for (const shapeKind of ONE_DRAG) {
      for (const smoothEdges of [true, false]) {
        const ink = STROKE_DASHES.map((strokeDash) => {
          const engine = shapeEngine(shapeKind, { strokeDash, smoothEdges, brushSize: 3 }, 160);
          sweep(engine, at(20, 20), at(139, 120));
          return countWhere(engine.canvas, (p) => redOf(p) < 128);
        });
        const [solid, dashed, dotted] = ink as [number, number, number];
        const what = `${shapeKind}, ${smoothEdges ? 'smooth' : 'hard'}: ${ink.join(' ')}`;
        expect(dashed, what).toBeLessThan(solid * 0.92);
        expect(dotted, what).toBeLessThan(dashed);
        expect(dotted, what).toBeGreaterThan(0);
      }
    }
  });

  it('A dash pattern runs on through the pieces of a curve', () => {
    const ink = STROKE_DASHES.map((dash) => {
      const canvas = new Bitmap(200, 100);
      strokeCurve(canvas, at(10, 80), at(100, 20), at(190, 80), new Brush('round', 2), BLACK, {
        dash,
      });
      return countWhere(canvas, (p) => p === BLACK);
    });
    expect(ink[1], 'a dashed curve came out solid').toBeLessThan(ink[0]! * 0.85);
    expect(ink[2]).toBeLessThan(ink[1]! * 0.75);
  });

  it('Smooth edges have partial tones and hard edges have none', () => {
    for (const shapeKind of ONE_DRAG) {
      if (shapeKind === 'rectangle') continue;
      for (const shapeStyle of SHAPE_STYLES) {
        const tones = (smoothEdges: boolean): number => {
          const engine = shapeEngine(shapeKind, { smoothEdges, shapeStyle });
          sweep(engine, at(20, 20), at(80, 71));
          return countWhere(engine.canvas, (p) => p !== WHITE && p !== BLACK);
        };
        expect(tones(false), `${shapeKind}, ${shapeStyle}, hard`).toBe(0);
        expect(tones(true), `${shapeKind}, ${shapeStyle}, smooth`).toBeGreaterThan(0);
      }
    }
  });

  it('The speech bubble is open where its tail joins', () => {
    const engine = shapeEngine(
      'callout',
      { brushSize: 1, smoothEdges: false, cornerRadius: 8 },
      120,
    );
    sweep(engine, at(10, 10), at(109, 109));
    // The body is 74 rows of the 100. Its bottom edge is the last of them.
    const edge = 10 + 74 - 1;
    const row = Array.from(
      { length: 100 },
      (_, i) => engine.canvas.pixelAt(10 + i, edge) === BLACK,
    );
    const mouth = row.indexOf(false, 10);
    const closes = row.indexOf(true, mouth);
    expect(mouth, 'no gap in the bottom edge').toBeGreaterThan(0);
    expect(closes - mouth).toBeGreaterThan(5);
    expect(row.slice(closes, 90).every(Boolean), 'the rest of the edge is broken').toBe(true);
    // And the inside runs on down into the tail.
    const inside = new PaintEngine(engine.canvas.clone(), { settings: { tool: 'fill' } });
    inside.colours = { ...inside.colours, foreground: hex('FF0000') };
    inside.beginStroke(at(60, 40));
    expect(countWhere(inside.canvas, (p) => p === RED)).toBeGreaterThan(74 * 90);
    expect(inside.canvas.pixelAt(33, edge + 5)).toBe(RED);
    expect(inside.canvas.pixelAt(100, edge + 10)).toBe(WHITE);
  });

  it('A bubble too small to have a tail draws nothing', () => {
    const engine = shapeEngine('callout');
    sweep(engine, at(10, 10), at(17, 60));
    expect(engine.canUndo).toBe(false);
  });

  it('A corner radius past half the box stops there', () => {
    const drawn = (cornerRadius: number): Bitmap => {
      const engine = shapeEngine('roundedRectangle', { cornerRadius });
      sweep(engine, at(20, 20), at(80, 50));
      return engine.canvas;
    };
    expect(drawn(15).equals(drawn(1_000_000))).toBe(true);
    expect(drawn(15).equals(drawn(4))).toBe(false);
  });

  it('Shift makes squares and circles of the boxes, and keeps the direction of the drag', () => {
    const engine = shapeEngine('ellipse', { shapeStyle: 'filled', smoothEdges: false });
    sweep(engine, at(60, 60), at(21, 50), { constrained: true });
    expect(countWhere(engine.canvas, (p) => p === BLACK)).toBeGreaterThan(1200);
    expect(engine.canvas.pixelAt(40, 21)).toBe(BLACK);
    expect(
      sameOutside(engine.canvas, new Bitmap(100, 100), { x: 21, y: 21, width: 40, height: 40 }),
    ).toBe(true);
  });

  it('A shape starts and ends on the grid', () => {
    const engine = shapeEngine(
      'rectangle',
      { snapGrid: 16, brushSize: 1, shapeStyle: 'filled' },
      200,
    );
    sweep(engine, at(21, 27), at(105, 89));
    const expected = new Bitmap(200, 200);
    expected.fill({ x: 16, y: 32, width: 96, height: 64 }, BLACK);
    expect(engine.canvas.equals(expected)).toBe(true);
  });
});

describe('Curve, polygon and badges', () => {
  it('A curve is a chord first, then a bend, then one undo step', () => {
    const engine = shapeEngine('curve');
    const pristine = engine.canvas.clone();
    sweep(engine, at(10, 50), at(90, 50));
    // The chord is drawn but not yet committed: it is still a preview.
    expect(engine.hasPendingShape).toBe(true);
    expect(engine.canUndo).toBe(false);
    const chord = engine.canvas.clone();

    engine.beginStroke(at(50, 20));
    engine.continueStroke(at(50, 20));
    engine.endStroke(at(50, 20));
    expect(engine.hasPendingShape).toBe(false);
    expect(engine.undoStack.undoActionName).toBe('Curve');
    expect(engine.undoStack.undoCount).toBe(1);
    expect(engine.canvas.equals(chord), 'the bend changed nothing').toBe(false);
    // The curve now passes near the point it was dragged to.
    expect(engine.canvas.pixelAt(50, 20)).toBe(BLACK);

    engine.undo();
    expect(engine.canvas.equals(pristine), 'undo left part of the curve behind').toBe(true);
  });

  it('A curve bends between the ends that were drawn, also when the release had no point', () => {
    const drawn = (release: (engine: PaintEngine) => void): Bitmap => {
      const engine = shapeEngine('curve');
      engine.beginStroke(at(10, 80));
      engine.continueStroke(at(90, 80));
      release(engine);
      sweep(engine, at(50, 20), at(50, 20));
      return engine.canvas;
    };
    const expected = drawn((engine) => engine.endStroke(at(90, 80)));
    expect(expected.pixelAt(90, 80)).not.toBe(WHITE);
    expect(drawn((engine) => engine.endStroke()).equals(expected)).toBe(true);
  });

  it('Escape throws away a half-built curve', () => {
    const engine = shapeEngine('curve');
    const pristine = engine.canvas.clone();
    const chord = (): void => sweep(engine, at(10, 50), at(90, 50));
    chord();
    engine.cancelStroke();
    expect(engine.canvas.equals(pristine)).toBe(true);
    expect(engine.hasPendingShape).toBe(false);
    // And in the middle of the bend.
    chord();
    engine.beginStroke(at(50, 20));
    engine.cancelStroke();
    expect(engine.canvas.equals(pristine)).toBe(true);
    expect(engine.hasPendingShape).toBe(false);
    expect(engine.canUndo).toBe(false);
  });

  it('A polygon closes when the first corner is clicked again', () => {
    const engine = shapeEngine('polygon', { shapeStyle: 'filled' });
    engine.colours = { ...engine.colours, background: hex('FF0000') };
    corners(engine, [at(20, 20), at(80, 20), at(50, 80)]);
    expect(engine.pendingPolygonCorners).toBe(3);
    click(engine, at(21, 21));
    expect(engine.hasPendingShape).toBe(false);
    expect(engine.undoStack.undoActionName).toBe('Polygon');
    // With no outline, the loaded primary colour is the whole shape.
    expect(engine.canvas.pixelAt(50, 40)).toBe(BLACK);
  });

  it('A stray click or two leaves no polygon behind', () => {
    for (const points of [[at(20, 20)], [at(20, 20), at(60, 60)]]) {
      const engine = shapeEngine('polygon');
      const pristine = engine.canvas.clone();
      corners(engine, points);
      engine.previewPolygon(at(70, 20));
      engine.closePolygon();
      expect(engine.canvas.equals(pristine)).toBe(true);
      expect(engine.canUndo).toBe(false);
    }
  });

  it('A double click is one corner', () => {
    const engine = shapeEngine('polygon');
    corners(engine, [at(20, 20), at(80, 20), at(80, 20)]);
    expect(engine.pendingPolygonCorners).toBe(2);
  });

  it('A small polygon on a large canvas is recorded and repainted at its own size', () => {
    const engine = shapeEngine('polygon', {}, 3000, 2000);
    const pristine = engine.canvas.clone();
    corners(engine, [at(1000, 1000), at(1040, 1000), at(1020, 1040)]);
    const preview = engine.previewPolygon(at(1010, 1050));
    expect(preview).not.toBeNull();
    expect(rectArea(preview!), 'a rubber-band move repainted too much').toBeLessThan(10_000);
    engine.closePolygon();
    // Before and after patches of a ~50px box, not two 24 MB canvases.
    expect(engine.undoStack.byteCount).toBeLessThan(64 * 1024);
    engine.undo();
    expect(engine.canvas.equals(pristine), 'undo left part of the polygon behind').toBe(true);
  });

  it('Rubber-banding a polygon leaves nothing behind once it is closed', () => {
    const points = [at(20, 20), at(80, 25), at(55, 85)];
    const drawn = (wandering: boolean): Bitmap => {
      const engine = shapeEngine('polygon', { shapeStyle: 'outlineAndFill', brushSize: 4 });
      points.forEach((corner, index) => {
        click(engine, corner);
        // Swing the loose edge right across the canvas and leave it there.
        if (!wandering || index === 0) return;
        for (let step = 0; step < 40; step++) {
          engine.previewPolygon(at(((step * 37) % 130) - 15, ((step * 53) % 130) - 15));
        }
      });
      engine.closePolygon();
      return engine.canvas;
    };
    expect(drawn(true).equals(drawn(false))).toBe(true);
  });

  const prepared = (): Bitmap => {
    // A dark block off to one side, so a trim has a border to take away.
    const canvas = new Bitmap(120, 100);
    canvas.fill({ x: 96, y: 60, width: 10, height: 10 }, BLACK);
    return canvas;
  };
  const pendingEngine = (shape: 'polygon' | 'curve'): PaintEngine => {
    const engine = new PaintEngine(prepared(), {
      settings: { tool: 'shape', shapeKind: shape, brushSize: 2 },
      textRasterizer: blockText,
    });
    if (shape === 'polygon') {
      corners(engine, [at(20, 20), at(70, 24), at(44, 66)]);
      engine.previewPolygon(at(30, 60));
    } else {
      sweep(engine, at(15, 40), at(80, 45));
    }
    expect(engine.hasPendingShape).toBe(true);
    return engine;
  };
  // Text joins this list with the text tool.
  const commands: Record<string, (engine: PaintEngine) => DirtyRect> = {
    invert: (engine) => engine.invertColours(),
    resize: (engine) => engine.replaceCanvas(new Bitmap(140, 110), 'Resize'),
    paste: (engine) => engine.paste(new Bitmap(140, 110, BLACK)),
    trim: (engine) => {
      const { applied, dirty } = engine.trimBorders();
      expect(applied).toBe(true);
      return dirty;
    },
    'remove background': (engine) => engine.removeBackground().dirty,
    cut: (engine) => {
      const selected = engine.selectAll();
      return unionDirty(selected, engine.cutSelection());
    },
    badge: (engine) => {
      engine.updateSettings({ tool: 'badge' });
      return engine.beginStroke(at(104, 14));
    },
    brush: (engine) => {
      engine.updateSettings({ tool: 'brush' });
      const dirty = engine.beginStroke(at(104, 14));
      engine.endStroke();
      return dirty;
    },
    highlighter: (engine) => {
      engine.updateSettings({ tool: 'highlighter' });
      const dirty = engine.beginStroke(at(104, 14));
      engine.endStroke();
      return dirty;
    },
  };

  it.each(
    (['polygon', 'curve'] as const).flatMap((shape) =>
      Object.keys(commands).map((command) => [shape, command] as const),
    ),
  )(
    'A pending %s lands as its own undo step before a command writes the canvas: %s',
    (shape, command) => {
      // What landing the shape on its own records and reports.
      const alone = pendingEngine(shape);
      const shapeRect = alone.commitPendingShape();
      expect(shapeRect).not.toBeNull();

      const engine = pendingEngine(shape);
      const reported = commands[command]!(engine);
      expect(engine.hasPendingShape, `${command} left the ${shape} pending`).toBe(false);
      expect(reported && unionRects(reported, shapeRect!)).toEqual(reported);
      expect(engine.undoStack.undoCount).toBe(2);

      // Rubber-banding afterwards has nothing left to roll back.
      const after = engine.canvas.clone();
      engine.previewPolygon(at(5, 5));
      expect(engine.canvas.equals(after)).toBe(true);

      engine.undo();
      expect(engine.undoStack.undoActionName).toBe(SHAPE_NAMES[shape]);
      expect(
        engine.canvas.equals(alone.canvas),
        `undoing ${command} did not leave the ${shape}`,
      ).toBe(true);
      engine.undo();
      expect(engine.canvas.equals(prepared()), `undoing the ${shape} missed pixels`).toBe(true);
    },
  );

  it.each(['polygon', 'curve'] as const)(
    'A reset drops a pending shape instead of painting it over the new canvas: %s',
    (shape) => {
      const engine = pendingEngine(shape);
      const reverted = new Bitmap(100, 100, colourToPixel(colourFromHex('FFE24D')!));
      engine.reset(reverted.clone());
      expect(engine.hasPendingShape).toBe(false);
      expect(engine.previewPolygon(at(40, 40))).toBeNull();
      expect(engine.commitPendingShape()).toBeNull();
      expect(engine.canvas.equals(reverted)).toBe(true);
      expect(engine.canUndo).toBe(false);
    },
  );

  const badgeEngine = (width = 300): PaintEngine => {
    const engine = new PaintEngine(new Bitmap(width, 100), {
      settings: { tool: 'badge', brushSize: 10 },
      textRasterizer: blockText,
    });
    engine.colours = { ...engine.colours, foreground: hex('FF3B30') };
    return engine;
  };

  it('Badges number themselves, and keep counting', () => {
    const engine = badgeEngine(200);
    expect(engine.nextBadgeNumber).toBe(1);
    engine.beginStroke(at(40, 50));
    expect(engine.nextBadgeNumber).toBe(2);
    engine.beginStroke(at(120, 50));
    expect(engine.nextBadgeNumber).toBe(3);
    // Each badge is its own undo step, named for what it dropped.
    expect(engine.undoStack.undoActionName).toBe('Badge 2');

    // A disc in the loaded colour, with a numeral in the contrasting one inside it.
    const disc = colourToPixel(hex('FF3B30'));
    const inside = engine.canvas.extract({ x: 35, y: 35, width: 10, height: 30 }).pixels;
    expect(inside.includes(disc), 'no badge disc was drawn').toBe(true);
    expect(inside.includes(BLACK) || inside.includes(WHITE), 'the number never landed').toBe(true);

    engine.setNextBadgeNumber(1);
    expect(engine.nextBadgeNumber).toBe(1);
  });

  it('Undo and redo carry the badge counter with them', () => {
    const engine = badgeEngine();
    for (const x of [40, 120, 200]) engine.beginStroke(at(x, 50));
    expect(engine.nextBadgeNumber).toBe(4);
    engine.undo();
    expect(engine.nextBadgeNumber, 'undo did not hand back the number it used').toBe(3);
    engine.undo();
    expect(engine.nextBadgeNumber).toBe(2);
    engine.redo();
    expect(engine.nextBadgeNumber, 'redo did not re-consume the number').toBe(3);
    // And a badge dropped after undoing reuses the freed number.
    engine.undo();
    engine.beginStroke(at(260, 50));
    expect(engine.undoStack.undoActionName).toBe('Badge 2');
    expect(engine.nextBadgeNumber).toBe(3);
  });

  it('Undoing a non-badge edit leaves the counter alone', () => {
    const engine = badgeEngine(200);
    engine.beginStroke(at(40, 50));
    engine.updateSettings({ tool: 'brush' });
    sweep(engine, at(150, 20), at(180, 40));
    engine.undo();
    expect(engine.nextBadgeNumber, 'a brush undo moved the badge counter').toBe(2);
  });

  it('A badge takes its size from the brush, its colour from the button, and stays in its disc', () => {
    for (const [brushSize, diameter] of [
      [2, 18],
      [20, 60],
    ] as const) {
      const engine = badgeEngine(200);
      engine.updateSettings({ brushSize });
      engine.colours = { ...engine.colours, background: hex('003366') };
      const pristine = engine.canvas.clone();
      engine.beginStroke(at(100, 50), 'secondary');
      const box = {
        x: 100 - diameter / 2,
        y: 50 - diameter / 2,
        width: diameter,
        height: diameter,
      };
      expect(sameOutside(engine.canvas, pristine, box)).toBe(true);
      expect(engine.canvas.pixelAt(100, box.y)).toBe(colourToPixel(hex('003366')));
      expect(engine.canvas.pixelAt(100, box.y + diameter - 1)).toBe(colourToPixel(hex('003366')));
      // White on dark blue.
      expect(countWhere(engine.canvas, (p) => p === BLACK)).toBe(0);
      engine.undo();
      expect(engine.canvas.equals(pristine)).toBe(true);
    }
  });

  it('A badge dropped off the canvas uses up no number', () => {
    const engine = badgeEngine();
    expect(engine.beginStroke(at(-200, 50))).toBeNull();
    expect(engine.nextBadgeNumber).toBe(1);
    expect(engine.canUndo).toBe(false);
  });

  it('Without a rasterizer the disc still lands', () => {
    const engine = engineWith({ tool: 'badge' });
    engine.beginStroke(at(16, 16));
    expect(engine.canvas.pixelAt(16, 16)).toBe(BLACK);
    expect(engine.nextBadgeNumber).toBe(2);
  });
});

describe('A step that covers the whole canvas', () => {
  it('Holds one canvas and not two', () => {
    const engine = engineWith({ tool: 'shape', shapeStyle: 'filled' }, 200);
    sweep(engine, at(0, 0), at(199, 199));
    expect(engine.undoStack.byteCount).toBe(200 * 200 * 4);
    engine.undo();
    expect(engine.canvas.words.every((p) => p === WHITE)).toBe(true);
    engine.redo();
    expect(engine.canvas.words.every((p) => p === BLACK)).toBe(true);
    // And the next gesture starts from the canvas that is there now.
    engine.updateSettings({ tool: 'eraser', brushSize: 10 });
    engine.beginStroke(at(50, 50));
    engine.cancelStroke();
    expect(engine.canvas.words.every((p) => p === BLACK)).toBe(true);
  });
});
