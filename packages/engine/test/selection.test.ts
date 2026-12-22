import { describe, expect, it } from 'vitest';
import type { PixelPoint, PixelRect, Selection, ToolSettings } from '../src/index.ts';
import {
  BLACK,
  Bitmap,
  CLEAR,
  PaintEngine,
  TOOL_KINDS,
  WHITE,
  alphaOf,
  colourToPixel,
  createSelection,
  extractSelection,
  freeformSelection,
  pixelRect,
  rectArea,
  rectFromCorners,
  rgba8,
  selectionContains,
  selectionCoverage,
  unionRects,
} from '../src/index.ts';
import { floodSelection } from '../src/pixels/raster.ts';
import { SprayRandom } from '../src/pixels/sprayRandom.ts';
import { at, click, countWhere, drag, engineWith, hex, sameOutside, sweep } from './helpers.ts';

const RED = colourToPixel(hex('FF0000'));
const BLUE = colourToPixel(hex('0000FF'));
const SUBJECT = rgba8(200, 30, 30);

/** A select tool over a white canvas with one red block on it. */
function marked(block: PixelRect, side: number, settings: Partial<ToolSettings> = {}): PaintEngine {
  const engine = engineWith({ tool: 'select', ...settings }, side);
  engine.canvas.fill(block, RED);
  return engine;
}

const every = (bitmap: Bitmap | null | undefined, pixel: number): boolean =>
  bitmap?.words.every((p) => p === pixel) ?? false;

describe('Selection, clipboard and crop', () => {
  const markedEngine = (settings: Partial<ToolSettings> = {}): PaintEngine =>
    marked(pixelRect(5, 5, 16, 16), 60, settings);

  it('Dragging the select tool produces a marquee', () => {
    const engine = markedEngine();
    sweep(engine, at(4, 4), at(21, 21));
    expect(engine.selection).toEqual({ bounds: pixelRect(4, 4, 18, 18), mask: null });
    expect(engine.hasSelection).toBe(true);
  });

  it('A click without a drag clears the marquee', () => {
    const engine = markedEngine();
    sweep(engine, at(4, 4), at(21, 21));
    click(engine, at(40, 40));
    expect(engine.selection).toBeNull();
    expect(engine.hasSelection).toBe(false);
  });

  it('Instant Alpha selects a connected color without editing', () => {
    const engine = markedEngine({ selectionKind: 'instantAlpha' });
    const before = engine.canvas.clone();
    engine.beginStroke(at(0, 0));
    expect(selectionContains(engine.selection!, at(0, 0))).toBe(true);
    expect(selectionContains(engine.selection!, at(10, 10))).toBe(false);
    expect(engine.canvas.equals(before)).toBe(true);
    expect(engine.canUndo).toBe(false);
  });

  it('Instant Alpha adds and subtracts disconnected color regions', () => {
    const engine = new PaintEngine(new Bitmap(30, 10));
    engine.canvas.fill(pixelRect(0, 0, 10, 10), RED);
    engine.canvas.fill(pixelRect(20, 0, 10, 10), BLUE);
    const has = (x: number): boolean => selectionContains(engine.selection!, at(x, 2));
    engine.selectInstantAlpha(at(2, 2));
    engine.selectInstantAlpha(at(22, 2), 'add');
    expect([has(2), has(22), has(15)]).toEqual([true, true, false]);
    engine.selectInstantAlpha(at(2, 2), 'subtract');
    expect([has(2), has(22)]).toEqual([false, true]);
    // Down to one solid block, so a plain rectangle again.
    expect(engine.selection).toEqual({ bounds: pixelRect(20, 0, 10, 10), mask: null });
  });

  it('Instant Alpha combines through the pointer, also inside the marquee', () => {
    const engine = engineWith({ tool: 'select', selectionKind: 'instantAlpha' }, 30, 10);
    engine.canvas.fill(pixelRect(0, 0, 10, 10), RED);
    engine.canvas.fill(pixelRect(20, 0, 10, 10), BLUE);
    click(engine, at(2, 2));
    engine.beginStroke(at(22, 2), 'primary', 'add');
    engine.endStroke();
    expect(engine.selection!.bounds).toEqual(pixelRect(0, 0, 30, 10));
    engine.beginStroke(at(2, 2), 'primary', 'subtract');
    engine.endStroke();
    expect(engine.selection!.bounds).toEqual(pixelRect(20, 0, 10, 10));
    engine.beginStroke(at(22, 2), 'primary', 'subtract');
    engine.endStroke();
    expect(engine.selection).toBeNull();
    engine.selectInstantAlpha(at(2, 2), 'subtract');
    expect(engine.selection).toBeNull();
    // A point off the canvas adds nothing and takes nothing.
    engine.selectInstantAlpha(at(2, 2));
    const { selection } = engine;
    engine.selectInstantAlpha(at(-5, 2), 'add');
    engine.selectInstantAlpha(at(99, 2), 'subtract');
    expect(engine.selection).toEqual(selection);
  });

  it('Instant Alpha tolerance includes connected near colors', () => {
    const engine = new PaintEngine(new Bitmap(8, 8));
    engine.canvas.setPixel(4, 4, rgba8(248, 248, 248));
    for (const [tolerance, included] of [
      [0, false],
      [8, true],
    ] as const) {
      engine.updateSettings({ selectionTolerance: tolerance });
      engine.selectInstantAlpha(at(0, 0));
      expect(selectionContains(engine.selection!, at(4, 4))).toBe(included);
    }
  });

  it("Make transparent clears only Instant Alpha's mask and undoes", () => {
    const engine = markedEngine({ selectionTolerance: 0 });
    const before = engine.canvas.clone();
    engine.selectInstantAlpha(at(0, 0));
    const dirty = engine.makeSelectionTransparent();
    expect(sameOutside(engine.canvas, before, dirty)).toBe(true);
    expect(engine.canvas.pixelAt(0, 0)).toBe(CLEAR);
    expect(engine.canvas.pixelAt(10, 10)).toBe(RED);
    expect(engine.selection).toBeNull();
    expect(engine.undoStack.undoActionName).toBe('Make transparent');
    expect(engine.undoStack.undoCount).toBe(1);
    engine.undo();
    expect(engine.canvas.equals(before)).toBe(true);
  });

  it('Selecting does not modify a single pixel', () => {
    const engine = markedEngine();
    const before = engine.canvas.clone();
    sweep(engine, at(4, 4), at(21, 21));
    engine.selectAll();
    engine.invertSelection();
    engine.deselect();
    expect(engine.canvas.equals(before)).toBe(true);
    expect(engine.canUndo).toBe(false);
  });

  it('Copy returns the selected pixels without changing the canvas', () => {
    const engine = markedEngine();
    const before = engine.canvas.clone();
    sweep(engine, at(5, 5), at(14, 14));
    const content = engine.selectedContent()!;
    expect([content.width, content.height]).toEqual([10, 10]);
    expect(every(content, RED)).toBe(true);
    // The caller's to keep: writing to it reaches nothing here.
    content.fillAll(BLACK);
    expect(engine.canvas.equals(before)).toBe(true);
    expect(engine.selection).not.toBeNull();
  });

  it('Cut lifts the pixels and backfills with the background color', () => {
    const engine = markedEngine();
    sweep(engine, at(5, 5), at(14, 14));
    const dirty = engine.cutSelection();
    expect(every(engine.floating!.bitmap, RED)).toBe(true);
    expect(engine.floating!.frame).toEqual(pixelRect(5, 5, 10, 10));
    expect(engine.canvas.pixelAt(8, 8)).toBe(WHITE);
    expect(engine.canvas.pixelAt(18, 18)).toBe(RED);
    expect(dirty).toMatchObject({ x: 0, y: 0 });
    expect(engine.selection).toBeNull();
    expect(engine.undoStack.undoActionName).toBe('Cut');
    // Undo brings the pixels back and takes the lifted copy away.
    engine.undo();
    expect(engine.floating).toBeNull();
    expect(engine.canvas.pixelAt(8, 8)).toBe(RED);
  });

  it('Delete clears the selected region to the background color', () => {
    const engine = markedEngine();
    const before = engine.canvas.clone();
    sweep(engine, at(5, 5), at(14, 14));
    engine.colours = { ...engine.colours, background: hex('0000FF') };
    const dirty = engine.deleteSelection();
    expect(countWhere(engine.canvas, (p) => p === BLUE)).toBe(100);
    expect(engine.canvas.pixelAt(8, 8)).toBe(BLUE);
    expect(sameOutside(engine.canvas, before, dirty)).toBe(true);
    expect(engine.selection).toBeNull();
    expect(engine.undoStack.undoActionName).toBe('Delete');
    engine.undo();
    expect(engine.canvas.equals(before)).toBe(true);
  });

  it('With nothing selected, the selection commands do nothing', () => {
    const engine = markedEngine();
    const before = engine.canvas.clone();
    expect(engine.cutSelection()).toBeNull();
    expect(engine.deleteSelection()).toBeNull();
    expect(engine.makeSelectionTransparent()).toBeNull();
    expect(engine.deselect()).toBeNull();
    expect(engine.selectedContent()).toBeNull();
    expect(engine.canvas.equals(before)).toBe(true);
    expect(engine.canUndo).toBe(false);
  });
});

describe('Commands honor the marquee', () => {
  it('Invert honors the marquee instead of hitting the whole canvas', () => {
    const engine = engineWith({ tool: 'select' }, 40);
    const before = engine.canvas.clone();
    sweep(engine, at(5, 5), at(20, 20));
    const dirty = engine.invertColours();
    expect(engine.canvas.pixelAt(10, 10)).toBe(BLACK);
    expect(sameOutside(engine.canvas, before, pixelRect(5, 5, 16, 16))).toBe(true);
    expect(dirty).toEqual(pixelRect(5, 5, 16, 16));
  });

  it.each(['clone', 'soften'] as const)('%s changes nothing outside it', (cloneMode) => {
    const paint = (isSelected: boolean): PaintEngine => {
      const engine = engineWith({ tool: 'clone', cloneMode, brushSize: 20 }, 60);
      for (let x = 0; x < 60; x += 2) engine.canvas.fill(pixelRect(x, 0, 1, 60), RED);
      if (isSelected) {
        engine.updateSettings({ tool: 'select' });
        sweep(engine, at(20, 20), at(39, 39));
        engine.updateSettings({ tool: 'clone' });
      }
      // An odd shift, so every copied column differs from the one it covers.
      engine.setCloneSource(at(11, 30));
      drag(engine, [at(10, 30), at(50, 30)]);
      return engine;
    };
    const before = engineWith({}, 60).canvas;
    for (let x = 0; x < 60; x += 2) before.fill(pixelRect(x, 0, 1, 60), RED);
    const box = pixelRect(20, 20, 20, 20);
    const held = paint(true).canvas;
    const free = paint(false).canvas;
    expect(sameOutside(free, before, box)).toBe(false);
    expect(sameOutside(held, before, box)).toBe(true);
    // And inside it the stroke is the same one.
    let changed = 0;
    for (let y = 20; y < 40; y++) {
      for (let x = 20; x < 40; x++) {
        expect(held.pixelAt(x, y)).toBe(free.pixelAt(x, y));
        if (held.pixelAt(x, y) !== before.pixelAt(x, y)) changed++;
      }
    }
    expect(changed).toBeGreaterThan(300);
  });
});

describe('Selection interaction', () => {
  const markedEngine = (): PaintEngine => marked(pixelRect(20, 20, 51, 51), 120);

  it('Dragging inside a marquee lifts and moves it with no separate Cut', () => {
    const engine = markedEngine();
    const before = engine.canvas.clone();
    sweep(engine, at(20, 20), at(60, 60));
    engine.beginStroke(at(40, 40));
    engine.continueStroke(at(90, 90));
    expect(engine.isMovingContent).toBe(true);
    expect(engine.activeRegionSize).toEqual({ width: 41, height: 41 });
    engine.endStroke();
    expect(engine.floating).not.toBeNull();
    expect(engine.undoStack.undoActionName).toBe('Cut');
    engine.commitFloating();
    expect(engine.canvas.pixelAt(30, 30)).toBe(WHITE);
    expect(engine.canvas.pixelAt(80, 80)).toBe(RED);
    expect(engine.undoStack.undoCount).toBe(2);
    engine.undo();
    engine.undo();
    expect(engine.canvas.equals(before)).toBe(true);
  });

  it('A click inside a marquee keeps it and records nothing', () => {
    const engine = markedEngine();
    const before = engine.canvas.clone();
    sweep(engine, at(20, 20), at(60, 60));
    const { selection } = engine;
    click(engine, at(40, 40));
    expect(engine.selection).toEqual(selection);
    expect(engine.floating).toBeNull();
    expect(engine.canvas.equals(before)).toBe(true);
    expect(engine.canUndo).toBe(false);
  });

  it('Escape while a marquee is being moved puts pixels and marquee back', () => {
    const engine = markedEngine();
    const before = engine.canvas.clone();
    sweep(engine, at(10, 10), at(60, 60));
    const { selection } = engine;
    engine.beginStroke(at(40, 40));
    engine.continueStroke(at(90, 90));
    const moved = engine.canvas.clone();
    expect(moved.equals(before)).toBe(false);
    const dirty = engine.cancelStroke();
    expect(engine.canvas.equals(before)).toBe(true);
    expect(sameOutside(engine.canvas, moved, dirty)).toBe(true);
    expect(engine.floating).toBeNull();
    expect(engine.selection).toEqual(selection);
    expect(engine.isDrawing || engine.canUndo).toBe(false);
  });

  it.each(['rectangle', 'ellipse', 'lasso'] as const)(
    'Escape while dragging out a new %s brings the old marquee back',
    (selectionKind) => {
      const engine = markedEngine();
      sweep(engine, at(10, 10), at(30, 30));
      const { selection } = engine;
      engine.updateSettings({ selectionKind });
      engine.beginStroke(at(50, 50));
      engine.continueStroke(at(90, 60));
      engine.continueStroke(at(90, 90));
      expect(engine.selection).not.toEqual(selection);
      engine.cancelStroke();
      expect(engine.selection).toEqual(selection);
      expect(engine.marqueeBox).toBeNull();
      expect(engine.lassoPath).toEqual([]);
    },
  );

  it('The live region size is reported while dragging and cleared after', () => {
    const engine = markedEngine();
    expect(engine.activeRegionSize).toBeNull();
    engine.beginStroke(at(10, 10));
    engine.continueStroke(at(39, 29));
    expect(engine.activeRegionSize).toEqual({ width: 30, height: 20 });
    engine.endStroke();
    expect(engine.activeRegionSize).toBeNull();
  });

  it('Shift drags a square, and the right button selects like the left', () => {
    const engine = markedEngine();
    sweep(engine, at(10, 10), at(49, 29), { constrained: true });
    expect(engine.selection!.bounds).toEqual(pixelRect(10, 10, 40, 40));
    click(engine, at(100, 100), 'secondary');
    expect(engine.selection).toBeNull();
    sweep(engine, at(10, 10), at(19, 14), { button: 'secondary' });
    expect(engine.selection!.bounds).toEqual(pixelRect(10, 10, 10, 5));
  });

  it('A drag repaints what the ants leave and reach', () => {
    const engine = markedEngine();
    engine.beginStroke(at(10, 10));
    engine.continueStroke(at(60, 60));
    const dirty = engine.continueStroke(at(20, 20))!;
    expect(unionRects(dirty, pixelRect(9, 9, 53, 53))).toEqual(dirty);
  });

  it('Invert selection selects everything the marquee did not', () => {
    const engine = markedEngine();
    sweep(engine, at(10, 10), at(50, 50));
    const dirty = engine.invertSelection()!;
    expect(selectionCoverage(engine.selection!, at(30, 30))).toBe(0);
    expect(selectionCoverage(engine.selection!, at(100, 100))).toBe(255);
    expect(unionRects(dirty, engine.canvas.bounds)).toEqual(dirty);
  });

  it('Invert twice returns the original region', () => {
    const engine = markedEngine();
    sweep(engine, at(10, 10), at(50, 50));
    const { selection } = engine;
    engine.invertSelection();
    engine.invertSelection();
    expect(engine.selection).toEqual(selection);
  });

  it('Selecting everything then inverting clears the selection', () => {
    const engine = markedEngine();
    engine.selectAll();
    expect(engine.selection).toEqual({ bounds: pixelRect(0, 0, 120, 120), mask: null });
    engine.invertSelection();
    expect(engine.selection).toBeNull();
    // With nothing selected, everything is what is not.
    engine.invertSelection();
    expect(engine.selection!.bounds).toEqual(pixelRect(0, 0, 120, 120));
  });
});

describe('Instant Alpha selections can be moved', () => {
  function engineWithSelection(): PaintEngine {
    const engine = marked(pixelRect(10, 10, 20, 20), 60, { selectionKind: 'instantAlpha' });
    click(engine, at(20, 20));
    return engine;
  }

  it('Dragging inside the marquee lifts it and moves it', () => {
    const engine = engineWithSelection();
    expect(engine.selection).not.toBeNull();
    sweep(engine, at(20, 20), at(40, 35));
    expect(engine.canvas.pixelAt(20, 20)).toBe(WHITE);
    expect(engine.floating!.frame).toEqual(pixelRect(30, 25, 20, 20));
  });

  it('Clicking without moving still re-selects at that point', () => {
    const engine = engineWithSelection();
    const before = engine.canvas.clone();
    engine.updateSettings({ selectionTolerance: 255 });
    click(engine, at(22, 22));
    expect(engine.canvas.equals(before)).toBe(true);
    // With everything in tolerance the second click takes the whole canvas.
    expect(engine.selection!.bounds).toEqual(engine.canvas.bounds);
  });

  it('A press inside the marquee that never moves leaves the canvas alone', () => {
    const engine = engineWithSelection();
    const before = engine.canvas.clone();
    engine.beginStroke(at(20, 20));
    engine.continueStroke(at(23, 17));
    expect(engine.canvas.equals(before)).toBe(true);
    expect(engine.floating).toBeNull();
    engine.continueStroke(at(24, 20));
    expect(engine.floating).not.toBeNull();
  });
});

describe('Lasso: freeform selection', () => {
  const markedEngine = (): PaintEngine =>
    marked(pixelRect(20, 20, 60, 60), 100, { selectionKind: 'lasso' });

  /** Apex (50, 20), base from (80, 80) to (20, 80). */
  function traceTriangle(engine: PaintEngine): readonly PixelPoint[] {
    engine.beginStroke(at(50, 20));
    for (let step = 1; step <= 30; step++) engine.continueStroke(at(50 + step, 20 + step * 2));
    for (let step = 1; step <= 60; step++) engine.continueStroke(at(80 - step, 80));
    const path = engine.lassoPath;
    engine.endStroke(at(50, 20));
    return path;
  }

  it('A traced outline produces a mask, not a bounding box', () => {
    const engine = markedEngine();
    traceTriangle(engine);
    const selection = engine.selection!;
    expect(selection.mask).not.toBeNull();
    expect(selectionCoverage(selection, at(55, 70))).toBe(255);
    expect(selectionCoverage(selection, at(25, 30))).toBe(0);
  });

  it('A click with no drag selects nothing', () => {
    const engine = markedEngine();
    click(engine, at(40, 40));
    expect(engine.selection).toBeNull();
    // Nor does a straight line there and back.
    drag(engine, [at(40, 40), at(60, 40), at(40, 40)]);
    expect(engine.selection).toBeNull();
    expect(engine.isDrawing).toBe(false);
  });

  it('The traced path is exposed while it is traced', () => {
    const engine = markedEngine();
    expect(traceTriangle(engine)).toHaveLength(91);
    // From then on the mask is what the ants follow.
    expect(engine.lassoPath).toEqual([]);
  });

  it('Copying a lasso yields the traced shape, not its bounding box', () => {
    const engine = markedEngine();
    traceTriangle(engine);
    const content = engine.selectedContent()!;
    expect(content.pixelAt(1, 1)).toBe(CLEAR);
    expect(countWhere(content, (p) => p === RED)).toBeGreaterThan(1000);
  });

  it('Cutting a lasso clears only the traced shape, and undoes', () => {
    const engine = markedEngine();
    const before = engine.canvas.clone();
    traceTriangle(engine);
    engine.cutSelection();
    expect(engine.canvas.pixelAt(55, 70)).toBe(WHITE);
    expect(engine.canvas.pixelAt(25, 30)).toBe(RED);
    engine.undo();
    expect(engine.canvas.equals(before)).toBe(true);
  });

  it('Deleting a lasso clears only the traced shape', () => {
    const engine = markedEngine();
    traceTriangle(engine);
    engine.colours = { ...engine.colours, background: hex('0000FF') };
    engine.deleteSelection();
    expect(engine.canvas.pixelAt(55, 70)).toBe(BLUE);
    expect(engine.canvas.pixelAt(25, 30)).toBe(RED);
  });

  it('Inverting colors inside a lasso leaves the rest alone', () => {
    const engine = markedEngine();
    traceTriangle(engine);
    engine.invertColours();
    expect(engine.canvas.pixelAt(55, 70)).toBe(rgba8(0, 255, 255));
    expect(engine.canvas.pixelAt(25, 30)).toBe(RED);
  });

  it('Dragging inside a lasso lifts the traced shape', () => {
    const engine = markedEngine();
    traceTriangle(engine);
    drag(engine, [at(55, 70), at(60, 72)]);
    expect(engine.floating!.bitmap.pixelAt(1, 1)).toBe(CLEAR);
    engine.commitFloating();
    // The corner it does not cover did not come along.
    expect(engine.canvas.pixelAt(25, 30)).toBe(RED);
  });
});

describe('Selection kinds', () => {
  const engine = (selectionKind: ToolSettings['selectionKind']): PaintEngine =>
    engineWith({ tool: 'select', selectionKind }, 100);

  it('An elliptical marquee selects an ellipse, not its box', () => {
    const e = engine('ellipse');
    sweep(e, at(20, 20), at(79, 79));
    const selection = e.selection!;
    expect(selection.bounds).toEqual(pixelRect(20, 20, 60, 60));
    expect(selectionContains(selection, at(50, 50))).toBe(true);
    for (const corner of [at(21, 21), at(78, 78), at(21, 78), at(78, 21)]) {
      expect(selectionContains(selection, corner)).toBe(false);
    }
    // Half a pixel of rounding round the rim, and no more.
    const area = selection.mask!.filter((v) => v > 0).length;
    expect(Math.abs(area - Math.PI * 900)).toBeLessThan(30);
  });

  it('The marquee box is the one being dragged, and only while it is', () => {
    const e = engine('ellipse');
    expect(e.marqueeBox).toBeNull();
    e.beginStroke(at(60, 70));
    e.continueStroke(at(130, 20));
    expect(e.marqueeBox).toEqual(rectFromCorners(at(60, 70), at(130, 20)));
    // The mask keeps the curve of the whole ellipse, cut off by the canvas.
    expect(e.selection!.bounds).toEqual(pixelRect(60, 20, 40, 51));
    expect(selectionContains(e.selection!, at(99, 21))).toBe(true);
    expect(selectionContains(e.selection!, at(61, 21))).toBe(false);
    e.endStroke(at(130, 20));
    expect(e.marqueeBox).toBeNull();
  });

  it('The rectangular marquee stays a plain rectangle', () => {
    const e = engine('rectangle');
    sweep(e, at(10, 10), at(60, 40));
    expect(e.selection).toEqual({ bounds: pixelRect(10, 10, 51, 31), mask: null });
  });

  it('The lasso is a kind of selection, not a tool of its own', () => {
    const e = engine('lasso');
    drag(e, [at(20, 20), at(70, 20), at(70, 70), at(20, 20)]);
    expect(e.selection!.mask).not.toBeNull();
    expect(TOOL_KINDS as readonly string[]).not.toContain('lasso');
  });

  it.each(['rectangle', 'ellipse', 'lasso', 'instantAlpha'] as const)(
    'A %s drag wholly off the canvas selects nothing',
    (kind) => {
      const e = engine(kind);
      drag(e, [at(-50, -50), at(-10, -50), at(-10, -10), at(-40, -10)]);
      expect(e.selection).toBeNull();
      expect(e.hasSelection || e.isDrawing).toBe(false);
    },
  );
});

describe('Snap to grid', () => {
  const snapping = (snapGrid: number, side = 200): PaintEngine =>
    engineWith({ tool: 'select', snapGrid }, side);

  it('A marquee starts and ends on the grid', () => {
    const engine = snapping(16);
    sweep(engine, at(21, 27), at(105, 89));
    expect(engine.selection!.bounds).toEqual(pixelRect(16, 32, 96, 64));
  });

  it('Two rectangles drawn by hand share an edge', () => {
    const engine = snapping(32, 300);
    sweep(engine, at(30, 30), at(130, 130));
    const first = engine.selection!.bounds;
    sweep(engine, at(35, 132), at(126, 220));
    const second = engine.selection!.bounds;
    expect(second.x).toBe(first.x);
    expect(second.y).toBe(first.y + first.height);
  });

  it('Freehand ignores the grid entirely, and so does a lasso', () => {
    const engine = snapping(32, 100);
    engine.updateSettings({ tool: 'pencil' });
    click(engine, at(5, 5));
    expect(engine.canvas.pixelAt(5, 5)).toBe(BLACK);
    engine.updateSettings({ tool: 'select', selectionKind: 'lasso' });
    drag(engine, [at(5, 5), at(25, 5), at(25, 25), at(5, 25)]);
    expect(engine.selection!.bounds.x).toBe(5);
  });

  it('Off by default, and zero means off', () => {
    const engine = engineWith({}, 100);
    expect(engine.settings.snapGrid).toBe(0);
    engine.updateSettings({ tool: 'select' });
    sweep(engine, at(7, 9), at(53, 61));
    expect(engine.selection!.bounds).toEqual(pixelRect(7, 9, 47, 53));
  });

  it('Snapping near an edge stays on the canvas', () => {
    const engine = snapping(64, 100);
    sweep(engine, at(95, 95), at(99, 99));
    const { bounds } = engine.selection ?? { bounds: engine.canvas.bounds };
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(100);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(100);
  });

  it('Lifted content lands on the grid', () => {
    const engine = snapping(16);
    sweep(engine, at(16, 16), at(48, 48));
    sweep(engine, at(20, 20), at(55, 41));
    expect(engine.floating!.frame).toMatchObject({ x: 48, y: 32 });
  });
});

describe('Masked extraction', () => {
  it('A masked selection hanging off the canvas extracts the right rows', () => {
    const canvas = new Bitmap(20, 20);
    canvas.fill(pixelRect(0, 0, 20, 10), RED);
    const bounds = pixelRect(-5, 0, 10, 10);
    const mask = new Uint8Array(100).map((_, i) => (i % 10 >= 7 ? 255 : 0));
    const extracted = extractSelection(canvas, createSelection(bounds, mask))!;
    expect([extracted.width, extracted.height]).toEqual([5, 10]);
    for (let y = 0; y < 10; y++) {
      for (let x = 0; x < 5; x++) expect(extracted.pixelAt(x, y)).toBe(x >= 2 ? RED : CLEAR);
    }
    expect(extractSelection(canvas, createSelection(pixelRect(30, 0, 5, 5)))).toBeNull();
  });
});

describe('Freeform selection solver', () => {
  /** The solver with no buckets: every row tests every edge. */
  function everyEdge(points: readonly PixelPoint[], canvas: PixelRect): Selection | null {
    if (points.length < 3) return null;
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const left = Math.max(canvas.x, Math.min(...xs));
    const top = Math.max(canvas.y, Math.min(...ys));
    const right = Math.min(canvas.x + canvas.width, Math.max(...xs) + 1);
    const bottom = Math.min(canvas.y + canvas.height, Math.max(...ys) + 1);
    if (right <= left || bottom <= top) return null;
    const bounds = pixelRect(left, top, right - left, bottom - top);
    const mask = new Uint8Array(rectArea(bounds));
    for (let y = top; y < bottom; y++) {
      const scan = y + 0.5;
      const crossings: number[] = [];
      points.forEach((a, i) => {
        const b = points[(i + 1) % points.length]!;
        if (!((a.y <= scan && b.y > scan) || (b.y <= scan && a.y > scan))) return;
        crossings.push(a.x + ((scan - a.y) / (b.y - a.y)) * (b.x - a.x));
      });
      crossings.sort((p, q) => p - q);
      const round = (v: number): number => Math.sign(v) * Math.floor(Math.abs(v) + 0.5);
      for (let i = 0; i + 1 < crossings.length; i += 2) {
        const from = Math.max(left, round(crossings[i]!));
        const to = Math.min(right, round(crossings[i + 1]!));
        for (let x = from; x < to; x++) mask[(y - top) * bounds.width + x - left] = 255;
      }
    }
    return mask.includes(255) ? { bounds, mask } : null;
  }

  it('Bucketing edges by row selects exactly what testing every edge did', () => {
    const random = new SprayRandom(0x1a55, 0x0f);
    const below = (n: number): number => random.next()[1] % n;
    const canvas = pixelRect(0, 0, 120, 90);
    for (let index = 0; index < 400; index++) {
      const grid = [1, 1, 5, 20][index % 4]!;
      const on = (span: number): number => Math.trunc((below(span) - 30) / grid) * grid;
      const points = Array.from({ length: 3 + below(60) }, () => at(on(180), on(150)));
      expect(freeformSelection(points, canvas), `outline ${index}`).toEqual(
        everyEdge(points, canvas),
      );
    }
  });

  it('A long traced loop on a large canvas matches the reference', () => {
    const canvas = pixelRect(0, 0, 800, 600);
    const points = Array.from({ length: 600 }, (_, i) => {
      const angle = (i / 600) * 2 * Math.PI;
      const wobble = 1 + 0.2 * Math.sin(angle * 17);
      return at(
        400 + Math.trunc(460 * wobble * Math.cos(angle)),
        300 + Math.trunc(250 * wobble * Math.sin(angle)),
      );
    });
    expect(freeformSelection(points, canvas)).toEqual(everyEdge(points, canvas));
  });

  it('Outlines at the limits of whole numbers solve', () => {
    const canvas = pixelRect(0, 0, 20, 20);
    const { MAX_SAFE_INTEGER: most, MIN_SAFE_INTEGER: least } = Number;
    for (const points of [
      [at(0, least), at(10, least), at(5, 10)],
      [at(2, most), at(18, most), at(10, 3)],
      [at(-1e9, 2), at(1e9, 4), at(9, 19)],
    ]) {
      expect(freeformSelection(points, canvas)).toEqual(everyEdge(points, canvas));
    }
  });
});

describe('Combining selections', () => {
  function shrunk(bounds: PixelRect, isIn: (p: PixelPoint) => boolean): Selection | null {
    const inside: PixelPoint[] = [];
    for (let y = bounds.y; y < bounds.y + bounds.height; y++) {
      for (let x = bounds.x; x < bounds.x + bounds.width; x++)
        if (isIn(at(x, y))) inside.push(at(x, y));
    }
    if (inside.length === 0) return null;
    const tight = inside.reduce<PixelRect>(
      (box, p) => unionRects(box, { ...p, width: 1, height: 1 }),
      pixelRect(0, 0, 0, 0),
    );
    if (inside.length === rectArea(tight)) return { bounds: tight, mask: null };
    const mask = new Uint8Array(rectArea(tight));
    for (const p of inside) mask[(p.y - tight.y) * tight.width + p.x - tight.x] = 255;
    return { bounds: tight, mask };
  }

  /** Asks both selections at every pixel. */
  function perPixel(
    current: Selection | null,
    found: Selection | null,
    add: boolean,
  ): Selection | null {
    if (!current) return add ? found : null;
    const area = add && found ? unionRects(current.bounds, found.bounds) : current.bounds;
    return shrunk(area, (p) => {
      const was = selectionContains(current, p);
      const is = found !== null && selectionContains(found, p);
      return add ? was || is : was && !is;
    });
  }

  const palette = [
    WHITE,
    rgba8(240, 240, 240),
    rgba8(222, 222, 222),
    rgba8(200, 40, 40),
    rgba8(180, 60, 50),
    BLACK,
    CLEAR,
  ];
  const generator = (seed: number): ((n: number) => number) => {
    const random = new SprayRandom(seed, 3);
    return (n) => random.next()[1] % n;
  };
  function randomCanvas(below: (n: number) => number, width: number, height: number): Bitmap {
    const canvas = new Bitmap(width, height, palette[below(3)]);
    for (let i = 0; i < 8; i++) {
      canvas.fill(
        pixelRect(below(width) - 4, below(height) - 4, below(20) + 1, below(16) + 1),
        palette[below(palette.length)]!,
      );
    }
    return canvas;
  }

  it('Adding and subtracting with Instant Alpha combine exactly as asking every pixel does', () => {
    const below = generator(0xc04b1e);
    const somewhere = (): PixelPoint => at(below(48), below(36));
    for (let index = 0; index < 240; index++) {
      const canvas = randomCanvas(below, 48, 36);
      const engine = new PaintEngine(canvas, { settings: { tool: 'select' } });
      switch (index % 4) {
        case 0:
          engine.updateSettings({ selectionTolerance: 12 });
          engine.selectInstantAlpha(somewhere());
          break;
        case 1:
          engine.updateSettings({ selectionKind: 'ellipse' });
          sweep(engine, somewhere(), somewhere());
          break;
        case 2:
          engine.selectAll();
          break;
        default:
          engine.updateSettings({ selectionKind: 'lasso' });
          drag(engine, Array.from({ length: 8 }, somewhere));
      }
      const tolerance = [0, 12, 40][index % 3]!;
      const add = index % 2 === 0;
      const seed = somewhere();
      engine.updateSettings({ selectionTolerance: tolerance });
      const expected = perPixel(engine.selection, floodSelection(canvas, seed, { tolerance }), add);
      engine.selectInstantAlpha(seed, add ? 'add' : 'subtract');
      expect(engine.selection, `case ${index}`).toEqual(expected);
    }
  });

  /** Remove Background with every corner flooded and combined per pixel. */
  function keyed(canvas: Bitmap): Bitmap | null {
    const { width, height } = canvas;
    let page: Selection | null = null;
    for (const corner of [
      at(0, 0),
      at(width - 1, 0),
      at(0, height - 1),
      at(width - 1, height - 1),
    ]) {
      page = perPixel(page, floodSelection(canvas, corner, { tolerance: 24 }), true);
    }
    const out = canvas.clone();
    let covered = 0;
    let cleared = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!selectionContains(page!, at(x, y))) continue;
        covered++;
        if (alphaOf(canvas.pixelAt(x, y)!) > 0) cleared++;
        out.setPixel(x, y, CLEAR);
      }
    }
    const left = width * height - covered;
    return left >= Math.max(64, Math.trunc((width * height) / 4000)) && cleared > 0 ? out : null;
  }

  /** Pixels with another kind, removed or kept, near enough to be a soft edge. */
  function nearAnEdge(picture: Bitmap, page: Bitmap): (x: number, y: number) => boolean {
    const isGone = (x: number, y: number): boolean | null => {
      const pixel = page.pixelAt(x, y);
      return pixel === null ? null : pixel === CLEAR && picture.pixelAt(x, y) !== CLEAR;
    };
    return (x, y) => {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const other = isGone(x + dx, y + dy);
          if (other !== null && other !== isGone(x, y)) return true;
        }
      }
      return false;
    };
  }

  it('Remove Background floods a repeated corner once and keys the same page', () => {
    const flat = new Bitmap(60, 40);
    flat.fill(pixelRect(20, 12, 18, 14), SUBJECT);
    // A corner inside the white corner's region, but of a near gray whose own
    // tolerance reaches a strip that white's does not.
    const graded = new Bitmap(60, 40);
    graded.fill(pixelRect(30, 0, 30, 40), rgba8(235, 235, 235));
    graded.fill(pixelRect(50, 10, 10, 20), rgba8(215, 215, 215));
    graded.fill(pixelRect(10, 15, 10, 10), BLACK);
    expect(keyed(graded)!.pixelAt(55, 20)).toBe(CLEAR);

    const below = generator(0xbac640);
    const random = Array.from({ length: 60 }, () => randomCanvas(below, 40, 30));
    [flat, graded, ...random].forEach((canvas, index) => {
      const expected = keyed(canvas);
      const engine = new PaintEngine(canvas.clone());
      const { applied } = engine.removeBackground();
      expect(applied, `canvas ${index}`).toBe(expected !== null);
      const isEdge = expected ? nearAnEdge(canvas, expected) : () => false;
      const wrong = [...canvas.words.keys()].filter((i) => {
        const { words } = expected ?? canvas;
        const { width } = canvas;
        return engine.canvas.words[i] !== words[i] && !isEdge(i % width, Math.floor(i / width));
      });
      expect(wrong, `canvas ${index}`).toEqual([]);
    });
  });
});
