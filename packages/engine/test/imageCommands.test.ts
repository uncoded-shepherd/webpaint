import { describe, expect, it } from 'vitest';
import type { PaintEngine } from '../src/index.ts';
import {
  BLACK,
  Bitmap,
  CLEAR,
  WHITE,
  alphaOf,
  colourToPixel,
  pixelRect,
  rgba8,
  scaled,
  turned,
} from '../src/index.ts';
import { at, countWhere, drag, engineWith, hex, sweep } from './helpers.ts';

const RED = colourToPixel(hex('FF0000'));
const SUBJECT = rgba8(200, 30, 30);
const every = (bitmap: Bitmap, pixel: number): boolean => bitmap.words.every((p) => p === pixel);

describe('Crop', () => {
  const engineWithBlock = (): PaintEngine => {
    const engine = engineWith({ tool: 'select' }, 100);
    engine.canvas.fill(pixelRect(20, 20, 40, 40), RED);
    return engine;
  };

  it('Crop trims the canvas to a rectangular marquee, as one step', () => {
    const engine = engineWithBlock();
    const before = engine.canvas.clone();
    sweep(engine, at(20, 20), at(49, 39));
    expect(engine.cropToSelection()).toEqual({ applied: true, dirty: pixelRect(0, 0, 100, 100) });
    expect(engine.canvas.bounds).toEqual(pixelRect(0, 0, 30, 20));
    expect(every(engine.canvas, RED)).toBe(true);
    expect(engine.selection).toBeNull();
    expect(engine.undoStack.undoActionName).toBe('Crop');
    expect(engine.undoStack.undoCount).toBe(1);
    engine.undo();
    expect(engine.canvas.equals(before)).toBe(true);
  });

  it('Cropping a lasso clears everything outside the traced shape', () => {
    const engine = engineWithBlock();
    engine.updateSettings({ selectionKind: 'lasso' });
    drag(engine, [at(25, 25), at(55, 25), at(55, 55), at(25, 25)]);
    expect(engine.cropToSelection().applied).toBe(true);
    const { canvas } = engine;
    expect(canvas.pixelAt(2, canvas.height - 3)).toBe(CLEAR);
    expect(canvas.pixelAt(canvas.width - 5, 5)).toBe(RED);
  });

  it('A shape that reaches every edge still clears its corners', () => {
    const engine = engineWithBlock();
    engine.updateSettings({ selectionKind: 'ellipse' });
    sweep(engine, at(0, 0), at(99, 99));
    expect(engine.cropToSelection().applied).toBe(true);
    expect(engine.canvas.bounds).toEqual(pixelRect(0, 0, 100, 100));
    expect(engine.canvas.pixelAt(0, 0)).toBe(CLEAR);
    expect(engine.selection).toBeNull();
  });

  it('Crop with no selection, or all of it, is refused', () => {
    const engine = engineWithBlock();
    const before = engine.canvas.clone();
    expect(engine.cropToSelection().applied).toBe(false);
    engine.selectAll();
    expect(engine.cropToSelection().applied).toBe(false);
    expect(engine.canvas.equals(before)).toBe(true);
    expect(engine.canUndo).toBe(false);
  });
});

describe('Trim borders', () => {
  it('Trim removes a solid border and keeps the content, as one step', () => {
    const engine = engineWith({}, 100, 80);
    engine.canvas.fill(pixelRect(20, 15, 60, 50), SUBJECT);
    const before = engine.canvas.clone();
    expect(engine.trimBorders().applied).toBe(true);
    expect(engine.canvas.bounds).toEqual(pixelRect(0, 0, 60, 50));
    expect(every(engine.canvas, SUBJECT)).toBe(true);
    expect(engine.undoStack.undoActionName).toBe('Trim borders');
    expect(engine.undoStack.undoCount).toBe(1);
    engine.undo();
    expect(engine.canvas.equals(before)).toBe(true);
  });

  it('Trim is refused with no border, or on a blank canvas', () => {
    const engine = engineWith({}, 40);
    expect(engine.trimBorders()).toEqual({ applied: false, dirty: null });
    engine.canvas.setPixel(0, 0, BLACK);
    engine.canvas.setPixel(39, 39, BLACK);
    expect(engine.trimBorders().applied).toBe(false);
    expect(engine.canvas.width).toBe(40);
    expect(engine.canUndo).toBe(false);
  });

  it('Floating content lands before the trim, so it is part of the picture', () => {
    const engine = engineWith({}, 40);
    engine.paste(new Bitmap(10, 6, RED));
    expect(engine.trimBorders().applied).toBe(true);
    expect(engine.canvas.bounds).toEqual(pixelRect(0, 0, 10, 6));
    expect(every(engine.canvas, RED)).toBe(true);
  });
});

describe('Remove Background', () => {
  it('Remove Background keys the page and keeps a subject that touches an edge', () => {
    const engine = engineWith({}, 40, 20);
    engine.canvas.fill(pixelRect(20, 6, 20, 8), SUBJECT);
    const before = engine.canvas.clone();
    expect(engine.removeBackground().applied).toBe(true);
    expect(engine.canvas.pixelAt(0, 0)).toBe(CLEAR);
    expect(engine.canvas.pixelAt(39, 19)).toBe(CLEAR);
    expect(countWhere(engine.canvas, (p) => p === SUBJECT)).toBe(160);
    expect(engine.selection).toBeNull();
    expect(engine.undoStack.undoActionName).toBe('Remove background');
    expect(engine.undoStack.undoCount).toBe(1);
    engine.undo();
    expect(engine.canvas.equals(before)).toBe(true);
  });

  it('Remove Background declines rather than erasing a flat image, and keeps the marquee', () => {
    const engine = engineWith({ tool: 'select' }, 20);
    expect(engine.removeBackground()).toEqual({ applied: false, dirty: null });
    sweep(engine, at(3, 3), at(9, 9));
    const { selection } = engine;
    expect(engine.removeBackground().applied).toBe(false);
    expect(engine.selection).toEqual(selection);
    expect(every(engine.canvas, WHITE)).toBe(true);
    expect(engine.canUndo).toBe(false);
  });

  it.each([8, 16, 40, 60, 120, 200])(
    'A small subject on a large page is still a background: %i px',
    (side) => {
      const engine = engineWith({}, 400);
      const origin = (400 - side) / 2;
      engine.canvas.fill(pixelRect(origin, origin, side, side), SUBJECT);
      expect(engine.removeBackground().applied).toBe(true);
      expect(countWhere(engine.canvas, (p) => p === CLEAR)).toBe(160_000 - side * side);
      expect(engine.canvas.pixelAt(200, 200)).toBe(SUBJECT);
    },
  );

  it('Remove Background declines a page that is already transparent', () => {
    const engine = engineWith({}, 200, 200, CLEAR);
    engine.canvas.fill(pixelRect(70, 70, 60, 60), SUBJECT);
    const before = engine.canvas.clone();
    expect(engine.removeBackground().applied).toBe(false);
    expect(engine.canvas.equals(before)).toBe(true);
    expect(engine.canUndo).toBe(false);
  });

  it('A page with some transparency in it is still removable', () => {
    const engine = engineWith({}, 200);
    engine.canvas.fill(pixelRect(0, 0, 200, 40), CLEAR);
    engine.canvas.fill(pixelRect(70, 90, 60, 60), SUBJECT);
    expect(engine.removeBackground().applied).toBe(true);
    expect(engine.canvas.pixelAt(100, 199)).toBe(CLEAR);
    expect(engine.canvas.pixelAt(100, 120)).toBe(SUBJECT);
  });

  it('The tolerance is 24 unless told otherwise', () => {
    const page = (): PaintEngine => {
      const engine = engineWith({}, 60);
      engine.canvas.fill(pixelRect(10, 10, 40, 40), rgba8(231, 231, 231));
      engine.canvas.fill(pixelRect(20, 20, 20, 20), SUBJECT);
      return engine;
    };
    const near = page();
    near.removeBackground();
    expect(countWhere(near.canvas, (p) => alphaOf(p) > 0)).toBe(400);
    const exact = page();
    exact.removeBackground(23);
    expect(countWhere(exact.canvas, (p) => alphaOf(p) > 0)).toBe(1600);
  });
});

describe('Turns, flips and image size through the engine', () => {
  it('Each is one step with the name it was given, and undo brings the size back', () => {
    const engine = engineWith({}, 40, 24);
    engine.canvas.fill(pixelRect(0, 0, 10, 5), RED);
    const before = engine.canvas.clone();
    engine.replaceCanvas(turned(engine.renderedCanvas(), 90), 'Rotate right');
    expect(engine.canvas.bounds).toEqual(pixelRect(0, 0, 24, 40));
    engine.replaceCanvas(
      scaled(engine.renderedCanvas(), { width: 12, height: 20 }, 'smooth')!,
      'Image size',
    );
    expect(engine.undoStack.undoCount).toBe(2);
    expect(engine.undoStack.undoActionName).toBe('Image size');
    engine.undo();
    expect(engine.undoStack.undoActionName).toBe('Rotate right');
    engine.undo();
    expect(engine.canvas.equals(before)).toBe(true);
  });

  it('A step that changes the size puts away a marquee that no longer fits, both ways', () => {
    const engine = engineWith({ tool: 'select' }, 40);
    engine.replaceCanvas(new Bitmap(90, 90), 'Image size');
    sweep(engine, at(50, 50), at(80, 80));
    engine.undo();
    expect(engine.selection).toBeNull();
    engine.redo();
    expect(engine.canvas.width).toBe(90);
  });
});
