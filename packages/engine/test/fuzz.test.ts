import { describe, expect, it } from 'vitest';
import type { DirtyRect, PixelPoint } from '../src/index.ts';
import {
  BRUSH_SHAPES,
  Bitmap,
  PENCIL_SHAPES,
  SHAPE_KINDS,
  SHAPE_STYLES,
  STROKE_DASHES,
  intersectRects,
  paintColour,
  rectArea,
  unionRects,
} from '../src/index.ts';
import { unionDirty } from '../src/pixels/geometry.ts';
import { SprayRandom } from '../src/pixels/sprayRandom.ts';
import { at, blockText, engineWith, hex, sameOutside } from './helpers.ts';

const TOOLS = [
  'pencil',
  'brush',
  'spray',
  'highlighter',
  'eraser',
  'clone',
  'shape',
  'badge',
  'fill',
  'pixelate',
  'spotlight',
] as const;

describe('Every tool, in any order', () => {
  it.each([1, 2, 3, 4])('Reports what it changed, and undo and redo replay it: %i', (seed) => {
    const random = new SprayRandom(seed, 77);
    const below = (n: number): number => random.next()[1] % n;
    const pick = <T>(of: readonly T[]): T => of[below(of.length)]!;
    const engine = engineWith({}, 48, 36);
    engine.textRasterizer = blockText;
    engine.colours = { foreground: hex('CC3300'), background: paintColour(0, 0.2, 1, 0.5) };
    const history = [engine.canvas.clone()];
    const somewhere = (): PixelPoint => at(below(68) - 10, below(56) - 10);
    const names = new Set<string>();
    for (let round = 0; round < 150; round++) {
      engine.updateSettings({
        tool: pick(TOOLS),
        shapeKind: pick(SHAPE_KINDS),
        shapeStyle: pick(SHAPE_STYLES),
        strokeDash: pick(STROKE_DASHES),
        brushShape: pick(BRUSH_SHAPES),
        brushSize: below(12) + 1,
        pencilShape: pick(PENCIL_SHAPES),
        pencilSize: pick([1, 1, 2, 5, 12]),
        spraySize: below(20) + 1,
        cornerRadius: below(20),
        snapGrid: pick([0, 0, 8]),
        smoothEdges: below(2) === 0,
        cloneMode: pick(['clone', 'soften']),
      });
      const button = below(3) === 0 ? 'secondary' : 'primary';
      const steps: (() => DirtyRect)[] = [];
      for (let i = pick([1, 1, 4]); i > 0; i--) {
        steps.push(() => engine.beginStroke(somewhere(), button));
        for (let j = below(4); j > 0; j--) {
          steps.push(() => engine.continueStroke(somewhere(), below(4) === 0));
        }
        if (below(5) === 0) steps.push(() => engine.cancelStroke());
        steps.push(() => engine.endStroke(below(2) === 0 ? somewhere() : undefined));
        steps.push(() => engine.previewPolygon(somewhere()));
      }
      steps.push(() => (below(2) === 0 ? engine.commitPendingShape() : engine.cancelStroke()));
      for (const step of steps) {
        const before = engine.canvas.clone();
        const recorded = engine.undoStack.recordedCount;
        const dirty = step();
        const { tool, shapeKind } = engine.settings;
        expect(sameOutside(engine.canvas, before, dirty), `${tool} ${shapeKind}`).toBe(true);
        if (dirty) expect(dirty.width * dirty.height).toBeGreaterThan(0);
        // One call can land one step and begin another gesture, but not record two
        // unless a badge landed a shape first; the rounds are kept apart for that.
        if (engine.undoStack.recordedCount > recorded && !engine.isDrawing) {
          while (history.length <= engine.undoStack.undoCount) history.push(engine.canvas.clone());
          names.add(engine.undoStack.undoActionName!);
        }
      }
      expect(engine.isDrawing || engine.hasPendingShape).toBe(false);
      expect(engine.canvas.equals(history.at(-1)!), `${engine.settings.tool} left something`).toBe(
        true,
      );
    }
    expect(names.size, [...names].join()).toBeGreaterThan(20);
    for (let i = history.length - 2; i >= 0; i--) {
      engine.undo();
      expect(engine.canvas.equals(history[i]!), `undoing step ${i + 1}`).toBe(true);
    }
    for (const later of history.slice(1)) {
      engine.redo();
      expect(engine.canvas.equals(later)).toBe(true);
    }
  });
});

describe('Every selection and floating command, in any order', () => {
  it.each([1, 2, 3, 4, 5, 6])('Reports, undoes and redoes what it changed: %i', (seed) => {
    const random = new SprayRandom(seed, 41);
    const below = (n: number): number => random.next()[1] % n;
    const pick = <T>(of: readonly T[]): T => of[below(of.length)]!;
    const engine = engineWith({ tool: 'select' }, 48, 36);
    engine.canvas.fill({ x: 5, y: 5, width: 20, height: 12 }, 0xff2030c0);
    engine.colours = { foreground: hex('CC3300'), background: paintColour(0, 0.2, 1, 0.5) };
    const somewhere = (): PixelPoint => at(below(68) - 10, below(56) - 10);
    const operations = ['replace', 'add', 'subtract'] as const;
    const commands: (() => DirtyRect)[] = [
      () => engine.cutSelection(),
      () => engine.deleteSelection(),
      () => engine.makeSelectionTransparent(),
      () => engine.invertSelection(),
      () => engine.invertColours(),
      () => engine.selectInstantAlpha(somewhere(), pick(operations)),
      () => engine.commitFloating(),
      () => engine.discardFloating(),
      () => engine.nudgeFloating(below(9) - 4, below(9) - 4),
      () => engine.moveFloating(somewhere()),
      () => engine.paste(new Bitmap(below(30) + 1, below(30) + 1, 0xff00a000)),
      () => engine.stamp(new Bitmap(below(90) + 1, below(30) + 1, 0x80000000)),
      () => engine.removeBackground().dirty,
      () => {
        const left = engine.removeBackground().dirty;
        return unionDirty(left, engine.clearClosedAreas(below(2) === 0 ? somewhere() : undefined));
      },
      () => engine.clearClosedAreas(below(2) === 0 ? somewhere() : undefined),
      () => engine.trimBorders().dirty,
      () => (below(4) === 0 ? engine.cropToSelection().dirty : null),
      () => (below(4) === 0 ? engine.selectAll() : engine.deselect()),
    ];
    const check = (step: () => DirtyRect): void => {
      const before = engine.canvas.clone();
      const dirty = step();
      const { canvas, floating, selection } = engine;
      const isSameSize = canvas.width === before.width && canvas.height === before.height;
      if (isSameSize) expect(sameOutside(canvas, before, dirty)).toBe(true);
      else expect(unionRects(dirty!, unionRects(before.bounds, canvas.bounds))).toEqual(dirty);
      if (selection) {
        expect(intersectRects(selection.bounds, canvas.bounds)).toEqual(selection.bounds);
        if (selection.mask) expect(selection.mask.length).toBe(rectArea(selection.bounds));
      }
      expect(selection !== null && floating !== null).toBe(false);
      if (!floating || engine.isDrawing) return;
      const { width, height } = floating.frame;
      expect([floating.bitmap.width, floating.bitmap.height]).toEqual([width, height]);
    };
    const names = new Set<string>();
    const walkBack = (): void => {
      const last = engine.canvas.clone();
      const states: Bitmap[] = [];
      while (engine.canUndo) {
        names.add(engine.undoStack.undoActionName!);
        states.push(engine.canvas.clone());
        check(() => engine.undo());
      }
      expect(engine.canvas.equals(states.length > 0 ? start : last)).toBe(true);
      for (const state of states.reverse()) {
        check(() => engine.redo());
        expect(engine.canvas.equals(state)).toBe(true);
      }
    };
    let start = engine.canvas.clone();
    for (let round = 0; round < 240; round++) {
      engine.updateSettings({
        tool: 'select',
        selectionKind: pick(['rectangle', 'ellipse', 'lasso', 'instantAlpha']),
        selectionTolerance: pick([0, 12, 60]),
        snapGrid: pick([0, 0, 8]),
      });
      if (below(2) === 0) {
        // What a press lands is a step of its own; the drag from there is not.
        check(() => engine.beginStroke(somewhere(), 'primary', pick(operations)));
        const pressed = engine.canvas.clone();
        const { floating, selection } = engine;
        const steps = engine.undoStack.undoCount;
        for (let i = below(5); i > 0; i--) {
          check(() => engine.continueStroke(somewhere(), below(4) === 0));
        }
        if (below(3) === 0) {
          check(() => engine.cancelStroke());
          expect(engine.canvas.equals(pressed)).toBe(true);
          expect(engine.floating).toBe(floating);
          expect(engine.undoStack.undoCount).toBe(steps);
          if (floating) expect(engine.selection).toBe(selection);
        } else check(() => engine.endStroke(below(2) === 0 ? somewhere() : undefined));
      } else check(pick(commands));
      if (round % 40 === 39) {
        check(() => engine.commitFloating());
        walkBack();
        // Afresh, so growth and crops do not run away.
        engine.reset(new Bitmap(48, 36));
        engine.canvas.fill({ x: 9, y: 7, width: 20, height: 12 }, 0xff2030c0);
        start = engine.canvas.clone();
      }
    }
    expect(names.size).toBeGreaterThan(5);
  });
});
