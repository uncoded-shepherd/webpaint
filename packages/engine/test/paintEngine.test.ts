import { describe, expect, it } from 'vitest';
import type { DirtyRect, PixelPoint, ToolKind } from '../src/index.ts';
import {
  BLACK,
  BRUSH_SHAPES,
  Bitmap,
  CLEAR,
  COLOUR_BLACK,
  COLOUR_CLEAR,
  COLOUR_WHITE,
  PENCIL_SHAPES,
  PaintEngine,
  UndoStack,
  WHITE,
  alphaOf,
  blueOf,
  colourToPixel,
  paintColour,
  pixelRect,
  redOf,
  rgba8,
  unionDirty,
} from '../src/index.ts';
import { SprayRandom } from '../src/pixels/sprayRandom.ts';
import { Brush } from '../src/pixels/brush.ts';
import { stamp } from '../src/pixels/raster.ts';
import { at, countWhere, drag, engineWith, hex, sameOutside } from './helpers.ts';

const FREEHAND = ['pencil', 'brush', 'eraser'] as const satisfies readonly ToolKind[];

describe('Undo stack', () => {
  it('A stroke can be undone and redone exactly', () => {
    const engine = engineWith({ tool: 'pencil' });
    const pristine = engine.canvas.clone();
    drag(engine, [at(4, 4), at(20, 20)]);
    const painted = engine.canvas.clone();
    expect(painted.equals(pristine)).toBe(false);
    engine.undo();
    expect(engine.canvas.equals(pristine)).toBe(true);
    engine.redo();
    expect(engine.canvas.equals(painted)).toBe(true);
  });

  it("Undo names the tool so the Edit menu can read 'Undo Pencil'", () => {
    const engine = engineWith({ tool: 'pencil' });
    drag(engine, [at(2, 2)]);
    expect(engine.undoStack.undoActionName).toBe('Pencil');
  });

  it('A new edit discards the redo branch', () => {
    const engine = engineWith({ tool: 'pencil' });
    drag(engine, [at(1, 1)]);
    engine.undo();
    expect(engine.canRedo).toBe(true);
    drag(engine, [at(8, 8)]);
    expect(engine.canRedo).toBe(false);
  });

  it('A dropped redo branch gives its bytes back', () => {
    const engine = engineWith({ tool: 'pencil' });
    drag(engine, [at(1, 1)]);
    const one = engine.undoStack.byteCount;
    drag(engine, [at(2, 2), at(20, 20)]);
    engine.undo();
    engine.undo();
    drag(engine, [at(3, 3)]);
    expect(engine.undoStack.byteCount).toBe(one);
  });

  it('Ten strokes undo back to a pristine canvas', () => {
    const engine = engineWith({ tool: 'pencil' }, 40);
    const pristine = engine.canvas.clone();
    for (let i = 0; i < 10; i++) drag(engine, [at(i, i), at(i + 5, i + 5)]);
    expect(engine.undoStack.undoCount).toBe(10);
    for (let i = 0; i < 10; i++) engine.undo();
    expect(engine.canvas.equals(pristine)).toBe(true);
    expect(engine.canUndo).toBe(false);
    expect(engine.undo()).toBeNull();
  });

  it('Undo history is bounded by bytes, and always keeps one step', () => {
    const engine = new PaintEngine(new Bitmap(64, 64), {
      undoByteBudget: 1_024,
      settings: { tool: 'fill' },
    });
    for (let i = 0; i < 5; i++) {
      engine.colours = { ...engine.colours, foreground: paintColour(i / 5, 0.2, 0.4) };
      engine.beginStroke(at(10, 10));
    }
    expect(engine.undoStack.undoCount).toBeGreaterThanOrEqual(1);
    expect(engine.undoStack.undoCount).toBeLessThan(5);
    expect(engine.undoStack.recordedCount).toBe(5);
    engine.undo();
    engine.redo();
    engine.reset(engine.canvas);
    expect(engine.undoStack.recordedCount).toBe(5);
    expect(engine.undoStack.byteCount).toBe(0);
  });

  it('The history budget follows the canvas instead of a fixed ceiling', () => {
    expect(UndoStack.budgetFor(1200 * 800 * 4)).toBe(1200 * 800 * 4 * 12);
    expect(UndoStack.budgetFor(64 * 64 * 4)).toBe(UndoStack.minimumByteBudget);
    expect(UndoStack.budgetFor(Bitmap.maximumPixelCount * 4)).toBe(UndoStack.maximumByteBudget);

    const engine = new PaintEngine(new Bitmap(1400, 1000));
    for (let i = 0; i < 8; i++) {
      engine.replaceCanvas(new Bitmap(1400, 1000), 'Resize');
      engine.replaceCanvas(new Bitmap(1000, 700), 'Resize');
    }
    expect(engine.undoStack.byteCount).toBeLessThanOrEqual(engine.undoStack.byteBudget);
    expect(engine.undoStack.byteBudget).toBeLessThanOrEqual(UndoStack.maximumByteBudget);
  });

  it('The largest canvas cannot push the history past its ceiling', () => {
    // 128 MB a canvas. A step holds one of them, not both sides, so even here
    // two size changes can be undone inside 256 MB.
    const engine = new PaintEngine(new Bitmap(8192, 4096));
    for (let i = 0; i < 4; i++) {
      engine.replaceCanvas(new Bitmap(8192, 4096), 'Resize');
      expect(engine.undoStack.byteCount).toBeLessThanOrEqual(UndoStack.maximumByteBudget);
    }
    expect(engine.undoStack.undoCount).toBe(2);
  });

  it('Read-only tools never enter undo history', () => {
    const engine = engineWith({ tool: 'eyedropper' });
    drag(engine, [at(2, 2)]);
    expect(engine.canUndo).toBe(false);
  });

  it('Resizing the canvas is undoable, and the work before it survives', () => {
    const engine = engineWith({ tool: 'pencil' }, 20);
    drag(engine, [at(3, 3)]);
    const painted = engine.canvas.clone();
    const resized = new Bitmap(40, 30, rgba8(0, 0, 255));
    const wanted = resized.clone();
    expect(engine.replaceCanvas(resized, 'Resize')).toEqual(pixelRect(0, 0, 40, 30));
    drag(engine, [at(35, 25)]);
    expect(engine.canvas.pixelAt(35, 25)).toBe(BLACK);
    const bytes = engine.undoStack.byteCount;

    engine.undo();
    expect(engine.canvas.equals(wanted)).toBe(true);
    expect(engine.undo()).toEqual(pixelRect(0, 0, 40, 30));
    expect(engine.canvas.equals(painted)).toBe(true);
    engine.undo();
    expect(engine.canvas.words.every((p) => p === WHITE)).toBe(true);

    engine.redo();
    engine.redo();
    expect(engine.canvas.equals(wanted)).toBe(true);
    engine.redo();
    expect(engine.canvas.pixelAt(35, 25)).toBe(BLACK);
    expect(engine.undoStack.byteCount).toBe(bytes);
  });
});

describe('Engine gestures', () => {
  it('A freehand stroke paints a connected path', () => {
    const engine = engineWith({ tool: 'pencil' });
    drag(engine, [at(2, 2), at(10, 2)]);
    for (let x = 2; x <= 10; x++) expect(engine.canvas.pixelAt(x, 2)).toBe(BLACK);
  });

  it('The secondary button paints the background colour', () => {
    const engine = engineWith({ tool: 'pencil' });
    engine.colours = { foreground: COLOUR_BLACK, background: hex('FF0000') };
    drag(engine, [at(5, 5)], 'secondary');
    expect(engine.canvas.pixelAt(5, 5)).toBe(rgba8(255, 0, 0));
  });

  it('A brush stroke keeps the colour of its button to the very end', () => {
    // The last gap is drawn on release, and has to be the same ink.
    const engine = engineWith({ tool: 'brush', brushSize: 4 }, 60);
    engine.colours = { foreground: COLOUR_BLACK, background: hex('FF0000') };
    drag(engine, [at(10, 30), at(25, 30), at(40, 30)], 'secondary');
    expect(engine.canvas.pixelAt(40, 30)).toBe(rgba8(255, 0, 0));
    expect(countWhere(engine.canvas, (p) => redOf(p) < 250)).toBe(0);
  });

  it('The eraser lays down the background colour', () => {
    const engine = engineWith({ tool: 'pencil' });
    drag(engine, [at(5, 5)]);
    expect(engine.canvas.pixelAt(5, 5)).toBe(BLACK);
    engine.updateSettings({ tool: 'eraser', brushSize: 1 });
    drag(engine, [at(5, 5)]);
    expect(engine.canvas.pixelAt(5, 5)).toBe(WHITE);
    drag(engine, [at(5, 5)], 'secondary');
    expect(engine.canvas.pixelAt(5, 5)).toBe(BLACK);
  });

  it('The eyedropper loads the sampled colour as foreground', () => {
    const engine = engineWith({ tool: 'pencil' });
    const red = hex('FF0000');
    engine.colours = { ...engine.colours, foreground: red };
    drag(engine, [at(8, 8)]);
    engine.colours = { ...engine.colours, foreground: COLOUR_BLACK };
    engine.updateSettings({ tool: 'eyedropper' });
    expect(engine.beginStroke(at(8, 8))).toBeNull();
    expect(engine.colours.foreground).toEqual(red);
    expect(engine.lastSampledColour).toEqual(red);
    engine.beginStroke(at(8, 8), 'secondary');
    expect(engine.colours.background).toEqual(red);
  });

  it('Sampling off the canvas changes nothing', () => {
    const engine = engineWith();
    const { colours } = engine;
    expect(engine.sampleColour(at(-1, 0))).toBeNull();
    expect(engine.colours).toBe(colours);
  });

  it('Fill commits in one gesture and is undoable as one step', () => {
    const engine = engineWith({ tool: 'fill' });
    const pristine = engine.canvas.clone();
    engine.colours = { ...engine.colours, foreground: hex('00FF00') };
    drag(engine, [at(16, 16)]);
    expect(engine.undoStack.undoCount).toBe(1);
    expect(engine.undoStack.undoActionName).toBe('Fill');
    engine.undo();
    expect(engine.canvas.equals(pristine)).toBe(true);
  });

  it('A fill that changes nothing is not a step', () => {
    const engine = engineWith({ tool: 'fill' });
    expect(engine.beginStroke(at(4, 4), 'secondary')).toBeNull();
    expect(engine.canUndo).toBe(false);
  });

  it('A dropped mouse-up commits rather than losing the stroke', () => {
    const engine = engineWith({ tool: 'pencil' });
    engine.beginStroke(at(2, 2));
    engine.continueStroke(at(10, 2));
    engine.beginStroke(at(20, 20));
    engine.endStroke();
    expect(engine.undoStack.undoCount).toBe(2);
    expect(engine.canvas.pixelAt(5, 2)).toBe(BLACK);
    // The lost stroke is not joined to the new press.
    expect(engine.canvas.pixelAt(15, 11)).toBe(WHITE);
  });

  it.each(FREEHAND)('Escape during a %s stroke leaves no trace', (tool) => {
    const engine = engineWith({ tool, brushSize: 5 });
    engine.colours = { foreground: COLOUR_BLACK, background: hex('0000FF') };
    const pristine = engine.canvas.clone();
    let painted: DirtyRect = engine.beginStroke(at(4, 4));
    for (const p of [at(12, 9), at(20, 25), at(6, 28)]) {
      painted = unionDirty(painted, engine.continueStroke(p));
    }
    expect(engine.isDrawing).toBe(true);
    expect(engine.cancelStroke()).toEqual(painted);
    expect(engine.isDrawing).toBe(false);
    expect(engine.canvas.equals(pristine)).toBe(true);
    expect(engine.canUndo).toBe(false);
    expect(engine.cancelStroke()).toBeNull();
  });

  it('Escape then a new stroke still undoes to the right pixels', () => {
    const engine = engineWith({ tool: 'pencil' });
    drag(engine, [at(1, 1), at(9, 9)]);
    const first = engine.canvas.clone();
    engine.beginStroke(at(20, 1));
    engine.continueStroke(at(1, 20));
    engine.cancelStroke();
    drag(engine, [at(20, 1), at(1, 20)]);
    engine.undo();
    expect(engine.canvas.equals(first)).toBe(true);
  });

  it('Escape after an undo does not bring the undone stroke back', () => {
    const engine = engineWith({ tool: 'pencil' });
    drag(engine, [at(5, 5), at(9, 5)]);
    engine.undo();
    engine.beginStroke(at(5, 5));
    engine.continueStroke(at(9, 5));
    engine.cancelStroke();
    expect(engine.canvas.words.every((p) => p === WHITE)).toBe(true);
  });

  it('Undo during a stroke abandons it first', () => {
    const engine = engineWith({ tool: 'pencil' });
    drag(engine, [at(1, 1)]);
    engine.beginStroke(at(20, 20));
    engine.undo();
    expect(engine.canvas.words.every((p) => p === WHITE)).toBe(true);
    expect(engine.isDrawing).toBe(false);
  });

  it('Moves and releases without a press do nothing', () => {
    const engine = engineWith();
    expect(engine.continueStroke(at(3, 3))).toBeNull();
    expect(engine.endStroke(at(3, 3))).toBeNull();
    expect(engine.canUndo).toBe(false);
  });

  it('A stroke wholly off the canvas is not a step', () => {
    const engine = engineWith({ tool: 'pencil' });
    expect(engine.beginStroke(at(-20, -20))).toBeNull();
    expect(engine.continueStroke(at(-10, -30))).toBeNull();
    expect(engine.endStroke()).toBeNull();
    expect(engine.canUndo).toBe(false);
  });

  it('Changing the settings mid-stroke does not change the stroke', () => {
    const engine = engineWith({ tool: 'pencil' });
    engine.beginStroke(at(2, 2));
    engine.updateSettings({ tool: 'brush', brushSize: 20 });
    engine.continueStroke(at(10, 2));
    engine.endStroke();
    expect(countWhere(engine.canvas, (p) => p === BLACK)).toBe(9);
    expect(engine.undoStack.undoActionName).toBe('Pencil');
  });

  it('Freehand ignores the grid entirely', () => {
    const engine = engineWith({ tool: 'pencil', snapGrid: 32 }, 100);
    drag(engine, [at(5, 5)]);
    expect(engine.canvas.pixelAt(5, 5)).toBe(BLACK);
  });

  it('Every call reports exactly what it changed, and undo replays it all', () => {
    const random = new SprayRandom(1, 2);
    const below = (n: number): number => random.next()[1] % n;
    const engine = engineWith({}, 48, 36);
    engine.colours = { foreground: hex('CC3300'), background: paintColour(0, 0.2, 1, 0.5) };
    const history = [engine.canvas.clone()];
    const somewhere = (): PixelPoint => at(below(68) - 10, below(56) - 10);
    for (let round = 0; round < 80; round++) {
      engine.updateSettings({
        tool: (['pencil', 'brush', 'spray', 'eraser', 'fill'] as const)[below(5)]!,
        brushShape: BRUSH_SHAPES[below(5)]!,
        pencilShape: PENCIL_SHAPES[below(4)]!,
        pencilSize: below(4) + 1,
        brushSize: below(12) + 1,
        smoothEdges: below(2) === 0,
        fillTolerance: below(60),
      });
      const button = below(3) === 0 ? 'secondary' : 'primary';
      const steps: (() => DirtyRect)[] = [() => engine.beginStroke(somewhere(), button)];
      for (let i = below(6); i > 0; i--) steps.push(() => engine.continueStroke(somewhere()));
      const cancels = below(5) === 0;
      steps.push(
        cancels
          ? () => engine.cancelStroke()
          : () => engine.endStroke(below(2) === 0 ? somewhere() : undefined),
      );
      const recorded = engine.undoStack.undoCount;
      for (const step of steps) {
        const before = engine.canvas.clone();
        expect(sameOutside(engine.canvas, before, step())).toBe(true);
      }
      if (engine.undoStack.undoCount > recorded) history.push(engine.canvas.clone());
      else expect(engine.canvas.equals(history.at(-1)!)).toBe(true);
    }
    expect(history.length).toBeGreaterThan(30);
    for (let i = history.length - 2; i >= 0; i--) {
      engine.undo();
      expect(engine.canvas.equals(history[i]!)).toBe(true);
    }
    for (const later of history.slice(1)) {
      engine.redo();
      expect(engine.canvas.equals(later)).toBe(true);
    }
  });
});

describe('Whole-canvas commands', () => {
  it('Invert twice returns the original image', () => {
    const engine = engineWith({ tool: 'pencil' });
    engine.colours = { ...engine.colours, foreground: hex('3A7BD5') };
    drag(engine, [at(4, 4), at(20, 12)]);
    const before = engine.canvas.clone();
    engine.invertColours();
    expect(engine.canvas.pixelAt(0, 0)).toBe(BLACK);
    expect(engine.undoStack.undoActionName).toBe('Invert colors');
    engine.invertColours();
    expect(engine.canvas.equals(before)).toBe(true);
  });

  it('Invert keeps transparency', () => {
    const engine = engineWith({}, 4, 4, CLEAR);
    engine.invertColours();
    expect(engine.canvas.words.every((p) => p === CLEAR)).toBe(true);
  });

  it('Clear fills with the background colour and is undoable', () => {
    const engine = engineWith({ tool: 'pencil' });
    drag(engine, [at(4, 4), at(20, 12)]);
    const before = engine.canvas.clone();
    engine.colours = { ...engine.colours, background: hex('FF0000') };
    expect(engine.clearCanvas()).toEqual(engine.canvas.bounds);
    expect(engine.canvas.words.every((p) => p === rgba8(255, 0, 0))).toBe(true);
    engine.undo();
    expect(engine.canvas.equals(before)).toBe(true);
  });

  it('A reset takes the new canvas and drops the history', () => {
    const engine = engineWith({ tool: 'pencil' });
    drag(engine, [at(4, 4)]);
    engine.beginStroke(at(9, 9));
    engine.reset(new Bitmap(10, 10, BLACK));
    expect(engine.isDrawing).toBe(false);
    expect(engine.canUndo).toBe(false);
    expect(engine.canvas.width).toBe(10);
    drag(engine, [at(1, 1)], 'secondary');
    engine.undo();
    expect(engine.canvas.words.every((p) => p === BLACK)).toBe(true);
  });
});

describe('Spray can', () => {
  const sprayed = (density = 0.5, size = 20): PaintEngine =>
    engineWith({ tool: 'spray', spraySize: size, sprayDensity: density }, 80);
  const marks = (engine: PaintEngine): number => countWhere(engine.canvas, (p) => p !== WHITE);

  it('Spray lands inside the nib and nowhere else', () => {
    const engine = sprayed();
    drag(engine, [at(40, 40)]);
    expect(marks(engine)).toBeGreaterThan(0);
    for (let y = 0; y < 80; y++) {
      for (let x = 0; x < 80; x++) {
        if (engine.canvas.pixelAt(x, y) === WHITE) continue;
        expect(Math.abs(x - 40) <= 11 && Math.abs(y - 40) <= 11).toBe(true);
      }
    }
  });

  it('Holding still keeps building coverage', () => {
    const engine = sprayed(0.15);
    engine.beginStroke(at(40, 40));
    const afterFirst = marks(engine);
    for (let i = 0; i < 12; i++) engine.continueStroke(at(40, 40));
    expect(marks(engine)).toBeGreaterThan(afterFirst);
    engine.endStroke();
  });

  it('A spray is one undoable stroke', () => {
    const engine = sprayed();
    const before = engine.canvas.clone();
    drag(engine, [at(30, 30), at(50, 50)]);
    expect(engine.undoStack.undoActionName).toBe('Spray can');
    engine.undo();
    expect(engine.canvas.equals(before)).toBe(true);
  });

  it('The brush keeps out of it: its size and tip change nothing', () => {
    const run = (more: object): Bitmap => {
      const engine = sprayed();
      engine.updateSettings(more);
      drag(engine, [at(40, 40), at(50, 45)]);
      return engine.canvas;
    };
    expect(run({ brushSize: 60, brushShape: 'square' }).equals(run({}))).toBe(true);
  });

  it('The right button sprays Color 2, and off the canvas there is no step', () => {
    const engine = sprayed();
    engine.colours = { foreground: COLOUR_BLACK, background: hex('CC3300') };
    drag(engine, [at(40, 40)], 'secondary');
    expect(marks(engine)).toBe(countWhere(engine.canvas, (p) => p === rgba8(0xcc, 0x33, 0)));
    engine.undo();
    drag(engine, [at(300, 300), at(340, 300)]);
    expect(engine.undoStack.canUndo).toBe(false);
    expect(marks(engine)).toBe(0);
  });

  it('Escape takes all of it back and leaves no step', () => {
    const engine = sprayed();
    engine.beginStroke(at(40, 40));
    engine.continueStroke(at(60, 40));
    engine.cancelStroke();
    expect(marks(engine)).toBe(0);
    expect(engine.undoStack.canUndo).toBe(false);
  });

  it('The same seed sprays the same dots', () => {
    const run = (): Bitmap => {
      const engine = sprayed();
      drag(engine, [at(40, 40)]);
      return engine.canvas;
    };
    expect(run().equals(run())).toBe(true);
  });
});

describe('Short and degenerate strokes', () => {
  const brush = (): PaintEngine => engineWith({ tool: 'brush', brushSize: 4 }, 80);
  const ink = (engine: PaintEngine): number => countWhere(engine.canvas, (p) => redOf(p) < 200);

  it('A click with no movement still marks', () => {
    const engine = brush();
    engine.beginStroke(at(40, 40));
    engine.endStroke(at(40, 40));
    expect(ink(engine)).toBeGreaterThan(0);
  });

  it('Repeated identical samples do not crash or spread', () => {
    const engine = brush();
    drag(engine, Array<PixelPoint>(21).fill(at(40, 40)));
    expect(ink(engine)).toBeLessThan(144);
  });

  it.each([2, 3, 4, 5])('A stroke of %d samples reaches its final point', (samples) => {
    const engine = brush();
    const last = 10 + (samples - 1) * 12;
    drag(
      engine,
      Array.from({ length: samples }, (_, i) => at(10 + i * 12, 40)),
    );
    expect(redOf(engine.canvas.pixelAt(last, 40)!)).toBeLessThan(200);
  });

  it('A stroke has no hole along its length', () => {
    const engine = brush();
    drag(
      engine,
      Array.from({ length: 8 }, (_, i) => at(8 + i * 8, 40)),
    );
    for (let x = 10; x <= 62; x++) {
      let any = false;
      for (let y = 0; y < 80; y++) any ||= redOf(engine.canvas.pixelAt(x, y)!) < 200;
      expect(any).toBe(true);
    }
  });

  it('No part of a translucent stroke is laid down twice', () => {
    // With a hard square tip each pixel of a straight horizontal stroke gets the
    // same number of stamps wherever it lies, unless a gap is drawn again at the end.
    const engine = engineWith({ tool: 'brush', brushShape: 'square', brushSize: 1 }, 80);
    engine.colours = { foreground: paintColour(0, 0, 0, 0.2), background: COLOUR_WHITE };
    drag(
      engine,
      Array.from({ length: 6 }, (_, i) => at(10 + i, 40)),
    );
    const tones = [11, 12, 13, 14].map((x) => redOf(engine.canvas.pixelAt(x, 40)!));
    expect(new Set(tones).size).toBe(1);
  });
});

describe('Painting with a transparent colour', () => {
  const RED = rgba8(255, 0, 0);

  it('A hard brush loaded with a transparent colour clears what it covers', () => {
    const canvas = new Bitmap(16, 16, RED);
    stamp(canvas, new Brush('square', 4), CLEAR, at(8, 8));
    expect(canvas.pixelAt(8, 8)).toBe(CLEAR);
    expect(canvas.pixelAt(0, 0)).toBe(RED);
  });

  it.each(FREEHAND)(
    'Every freehand tool erases along a whole drag when its colour is transparent: %s',
    (tool) => {
      const engine = engineWith({ tool, brushSize: 6 }, 64, 32, BLACK);
      // The eraser paints Colour 2, everything else Colour 1.
      engine.colours = { foreground: COLOUR_CLEAR, background: COLOUR_CLEAR };
      drag(engine, [at(8, 16), at(32, 16), at(56, 16)]);
      // The middle of the drag is what a press and release cannot see.
      for (const x of [8, 32, 56]) {
        expect(alphaOf(engine.canvas.pixelAt(x, 16)!), `paint left at x ${x}`).toBe(0);
      }
    },
  );

  it('A soft brush erases by the same coverage it would have painted by', () => {
    const painted = new Bitmap(16, 16, RED);
    const erased = new Bitmap(16, 16, RED);
    const brush = new Brush('soft', 9);
    stamp(painted, brush, rgba8(0, 0, 255), at(8, 8));
    stamp(erased, brush, CLEAR, at(8, 8));
    for (let i = 0; i < painted.words.length; i++) {
      const laid = blueOf(painted.words[i]!);
      expect(Math.abs(255 - laid - alphaOf(erased.words[i]!))).toBeLessThanOrEqual(1);
    }
  });

  it('A filled shape in a transparent colour cuts a hole rather than doing nothing', () => {
    const canvas = new Bitmap(16, 16, RED);
    canvas.blend(pixelRect(2, 2, 4, 4), CLEAR);
    expect(canvas.pixelAt(3, 3)).toBe(CLEAR);
    expect(canvas.pixelAt(10, 10)).toBe(RED);
  });

  it.each(FREEHAND)('%s erases along a whole drag when its colour is transparent', (tool) => {
    const engine = engineWith({ tool, brushSize: 6 }, 64, 32, BLACK);
    engine.colours = { foreground: COLOUR_CLEAR, background: COLOUR_CLEAR };
    engine.beginStroke(at(8, 16));
    engine.continueStroke(at(32, 16));
    engine.endStroke(at(56, 16));
    for (const x of [8, 32, 56]) expect(alphaOf(engine.canvas.pixelAt(x, 16)!)).toBe(0);
  });

  it('A transparent spray takes paint out', () => {
    const engine = engineWith({ tool: 'spray', spraySize: 16, sprayDensity: 0.6 }, 48, 48, BLACK);
    engine.colours = { ...engine.colours, foreground: COLOUR_CLEAR };
    drag(engine, [at(24, 24), at(24, 24)]);
    expect(countWhere(engine.canvas, (p) => p === CLEAR)).toBeGreaterThan(0);
  });

  it('A transparent bucket makes a hole', () => {
    const engine = engineWith({ tool: 'fill' });
    engine.colours = { ...engine.colours, foreground: COLOUR_CLEAR };
    drag(engine, [at(4, 4)]);
    expect(engine.canvas.words.every((p) => p === CLEAR)).toBe(true);
  });

  it('Partial alpha still composites, and still darkens what is under it', () => {
    const canvas = new Bitmap(8, 8);
    canvas.blend(canvas.bounds, colourToPixel(paintColour(0, 0, 0, 0.5)));
    expect(canvas.pixelAt(4, 4)).toBe(rgba8(127, 127, 127));
  });
});
