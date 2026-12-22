import { describe, expect, it } from 'vitest';
import type { DirtyRect, PixelPoint } from '../src/index.ts';
import {
  BRUSH_SHAPES,
  SHAPE_KINDS,
  SHAPE_STYLES,
  STROKE_DASHES,
  paintColour,
} from '../src/index.ts';
import { SprayRandom } from '../src/pixels/sprayRandom.ts';
import { at, blockText, engineWith, hex, sameOutside } from './helpers.ts';

const TOOLS = [
  'pencil',
  'brush',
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
