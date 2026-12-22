import { describe, expect, it } from 'vitest';
import type { PixelRect, TextObject, ToolSettings } from '../src/index.ts';
import {
  Bitmap,
  COLOUR_BLACK,
  CLEAR,
  DEFAULT_TEXT_STYLE,
  PaintEngine,
  WHITE,
  cropped,
  pixelRect,
  rgba8,
  turned,
} from '../src/index.ts';
import { at, blockText, countWhere, drag, sweep } from './helpers.ts';

const RED = rgba8(255, 0, 0);
const box = (id: string, frame: PixelRect): TextObject => ({
  id,
  frame,
  runs: [{ text: id, style: { ...DEFAULT_TEXT_STYLE, pointSize: 24, colour: COLOUR_BLACK } }],
});
const TITLE = box('Title', pixelRect(30, 20, 60, 30));
const NOTE = box('Note', pixelRect(120, 70, 60, 20));

const engineOver = (
  settings: Partial<ToolSettings> = {},
  textObjects: readonly TextObject[] = [TITLE, NOTE],
): PaintEngine =>
  new PaintEngine(new Bitmap(200, 100, WHITE), {
    settings: { tool: 'select', ...settings },
    textObjects,
    textRasterizer: blockText,
  });

/** What is seen: the canvas with the boxes on it. */
function seen(engine: PaintEngine): Bitmap {
  const shown = engine.canvas.clone();
  for (const { frame, runs } of engine.textObjects) {
    shown.composite(blockText.rasterize(runs, frame.width, frame.height).ink, frame);
  }
  return shown;
}

/** Do it on editable text and on the same letters as pixels: it must look the same. */
function expectSameAsPixels(
  engine: PaintEngine,
  act: (engine: PaintEngine) => unknown,
  ids: readonly string[],
): void {
  const text = engine.textObjects;
  const base = engine.canvas.clone();
  const plain = new PaintEngine(seen(engine), { settings: engine.settings });
  plain.colours = engine.colours;
  act(engine);
  act(plain);
  expect(seen(engine).equals(seen(plain))).toBe(true);
  expect(engine.textObjects.map(({ id }) => id)).toEqual(ids);
  const after = engine.textObjects;
  const result = engine.canvas.clone();
  while (engine.canUndo) engine.undo();
  expect(engine.canvas.equals(base)).toBe(true);
  expect(engine.textObjects).toEqual(text);
  while (engine.canRedo) engine.redo();
  expect(engine.canvas.equals(result)).toBe(true);
  expect(engine.textObjects).toEqual(after);
}

const overTitle = (engine: PaintEngine): void => sweep(engine, at(40, 25), at(70, 45));

describe('Selection commands work on the text they touch', () => {
  it.each([
    ['Cut', (engine: PaintEngine) => engine.cutSelection()],
    ['Delete', (engine: PaintEngine) => engine.deleteSelection()],
    ['Make transparent', (engine: PaintEngine) => engine.makeSelectionTransparent()],
    ['Invert colors', (engine: PaintEngine) => engine.invertColours()],
  ] as const)('%s bakes the box under it and leaves the other editable', (name, act) => {
    const engine = engineOver();
    expectSameAsPixels(
      engine,
      (each) => {
        overTitle(each);
        act(each);
      },
      ['Note'],
    );
    expect(engine.undoStack.undoCount).toBe(1);
    expect(engine.undoStack.undoActionName).toBe(name);
  });

  it('Copy, Instant Alpha and the lifted pixels see the letters', () => {
    const engine = engineOver();
    const letters = seen(engine);
    overTitle(engine);
    expect(engine.selectedContent()!.equals(cropped(letters, pixelRect(40, 25, 31, 21))!)).toBe(
      true,
    );
    engine.cutSelection();
    expect(engine.floating!.bitmap.equals(cropped(letters, pixelRect(40, 25, 31, 21))!)).toBe(true);
    const fresh = engineOver();
    fresh.selectInstantAlpha(at(0, 0));
    expect(fresh.textObjects).toHaveLength(2);
    expect(countWhere(letters, (p) => p === WHITE)).toBe(
      fresh.selection!.mask!.filter((v) => v > 0).length,
    );
  });

  it('Escape while a marquee over text is being moved gives the box back', () => {
    const engine = engineOver();
    const text = engine.textObjects;
    const base = engine.canvas.clone();
    overTitle(engine);
    engine.beginStroke(at(50, 30));
    engine.continueStroke(at(150, 60));
    expect(engine.textObjects).toEqual([]);
    engine.cancelStroke();
    expect(engine.textObjects).toBe(text);
    expect(engine.canvas.equals(base)).toBe(true);
    expect(engine.canUndo || engine.floating !== null).toBe(false);
  });

  it('Landing floating content bakes the text it covers', () => {
    expectSameAsPixels(
      engineOver(),
      (engine) => {
        engine.paste(new Bitmap(20, 10, RED), { centredOn: at(60, 35) });
        engine.commitFloating();
      },
      ['Note'],
    );
  });

  it('Remove Background keeps the letters, as pixels where it cleared behind them', () => {
    const engine = engineOver();
    expectSameAsPixels(engine, (each) => each.removeBackground(), []);
    expect(engine.canvas.pixelAt(0, 0)).toBe(CLEAR);
    expect(countWhere(engine.canvas, (p) => p !== CLEAR)).toBeGreaterThan(100);
  });
});

describe('Commands that change the canvas size carry the text along', () => {
  it('Landing that grows the canvas moves the boxes with the picture', () => {
    const engine = engineOver();
    expectSameAsPixels(
      engine,
      (each) => {
        each.paste(new Bitmap(40, 20, RED));
        each.moveFloating(at(-25, -10));
        each.commitFloating();
      },
      ['Title', 'Note'],
    );
    expect(engine.textObjects.map(({ frame }) => frame)).toEqual([
      pixelRect(55, 30, 60, 30),
      pixelRect(145, 80, 60, 20),
    ]);
  });

  it('And bakes the ones the content lands on, in the same step', () => {
    const engine = engineOver();
    expectSameAsPixels(
      engine,
      (each) => {
        each.paste(new Bitmap(60, 40, RED));
        each.moveFloating(at(-10, -5));
        each.commitFloating();
      },
      ['Note'],
    );
    expect(engine.undoStack.undoCount).toBe(1);
  });

  it('A paste that enlarges the canvas leaves the boxes where they are', () => {
    const engine = engineOver();
    const text = engine.textObjects;
    engine.paste(new Bitmap(300, 100, RED));
    expect(engine.textObjects).toEqual(text);
    engine.undo();
    expect(engine.textObjects).toEqual(text);
  });

  it('Crop keeps a box that is wholly inside, and drops one that is outside', () => {
    const engine = engineOver();
    expectSameAsPixels(
      engine,
      (each) => {
        sweep(each, at(20, 10), at(100, 60));
        each.cropToSelection();
      },
      ['Title'],
    );
    expect(engine.textObjects[0]!.frame).toEqual(pixelRect(10, 10, 60, 30));
  });

  it('Crop across a box leaves nothing of the letters it cut off', () => {
    const engine = engineOver();
    expectSameAsPixels(
      engine,
      (each) => {
        sweep(each, at(50, 10), at(199, 99));
        each.cropToSelection();
      },
      [],
    );
  });

  it('Cropping to a shape turns the text into pixels', () => {
    const engine = engineOver({ selectionKind: 'ellipse' });
    expectSameAsPixels(
      engine,
      (each) => {
        sweep(each, at(20, 10), at(100, 60));
        each.cropToSelection();
      },
      [],
    );
    expect(engine.canvas.pixelAt(0, 0)).toBe(CLEAR);
  });

  it('Trim counts the letters as content and moves the boxes', () => {
    const engine = engineOver({}, [TITLE]);
    // The picture is wider than the letters, so their box stays whole.
    engine.canvas.fill(pixelRect(20, 10, 100, 2), RED);
    engine.canvas.fill(pixelRect(20, 60, 100, 2), RED);
    expectSameAsPixels(engine, (each) => each.trimBorders(), ['Title']);
    expect(engine.canvas.bounds).toEqual(pixelRect(0, 0, 100, 52));
    expect(engine.textObjects[0]!.frame).toEqual(pixelRect(10, 10, 60, 30));
  });

  it('Trim goes by the letters even when there is nothing else', () => {
    const engine = engineOver({}, [TITLE]);
    const letters = countWhere(seen(engine), (p) => p !== WHITE);
    expect(engine.trimBorders().applied).toBe(true);
    expect(engine.canvas.width).toBeLessThanOrEqual(60);
    expect(countWhere(seen(engine), (p) => p !== WHITE)).toBe(letters);
  });

  it('A turned or resized picture shows the text as pixels, and undo gives it back', () => {
    const engine = engineOver();
    const text = engine.textObjects;
    engine.replaceCanvas(turned(seen(engine), 90), 'Rotate right');
    expect(engine.textObjects).toEqual([]);
    engine.undo();
    expect(engine.textObjects).toEqual(text);
    expect(countWhere(engine.canvas, (p) => p !== WHITE)).toBe(0);
    engine.redo();
    expect(engine.textObjects).toEqual([]);
  });

  it('A lasso over text honors its shape', () => {
    expectSameAsPixels(
      engineOver({ selectionKind: 'lasso' }),
      (engine) => {
        drag(engine, [at(35, 22), at(85, 22), at(85, 48), at(35, 22)]);
        engine.deleteSelection();
      },
      ['Note'],
    );
  });
});
