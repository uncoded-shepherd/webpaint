import { describe, expect, it } from 'vitest';
import type { PixelRect, TextObject, ToolSettings } from '../src/index.ts';
import {
  Bitmap,
  COLOUR_BLACK,
  DEFAULT_TEXT_STYLE,
  PaintEngine,
  WHITE,
  colourFromHex,
  pixelRect,
  point,
} from '../src/index.ts';
import { blockText, click, countWhere, drag, sweep } from './helpers.ts';

const object = (
  text = 'Edit me',
  frame: PixelRect = pixelRect(8, 8, 120, 42),
  id = text,
): TextObject => ({
  id,
  frame,
  runs: [{ text, style: { ...DEFAULT_TEXT_STYLE, pointSize: 24, colour: COLOUR_BLACK } }],
});

const engineOver = (
  settings: Partial<ToolSettings> = {},
  textObjects: readonly TextObject[] = [object()],
  canvas = new Bitmap(220, 100, WHITE),
): PaintEngine => new PaintEngine(canvas, { settings, textObjects, textRasterizer: blockText });

const isBlank = (bitmap: Bitmap): boolean => countWhere(bitmap, (pixel) => pixel !== WHITE) === 0;

/** What a tool sees and leaves when the letters are plain pixels already. */
const flattened = (engine: PaintEngine): Bitmap => {
  const canvas = engine.canvas.clone();
  for (const { frame, runs } of engine.textObjects) {
    canvas.composite(blockText.rasterize(runs, frame.width, frame.height).ink, frame);
  }
  return canvas;
};

describe('Retained text', () => {
  it('Retained text renders without mutating the base bitmap', () => {
    const engine = engineOver({}, []);
    const text = object();
    expect(engine.upsertTextObject(text)).toEqual(text.frame);
    expect(isBlank(engine.canvas)).toBe(true);
    expect(isBlank(engine.renderedCanvas())).toBe(false);
    expect(engine.textObjects).toEqual([text]);
    expect(isBlank(engine.renderedCanvas(text.id))).toBe(true);
  });

  it('A part of the picture is what the whole shows there', () => {
    const canvas = new Bitmap(220, 100, WHITE);
    canvas.fill(pixelRect(30, 20, 90, 40), 0xff8040c0);
    const texts = [object(), object('B', pixelRect(100, 30, 80, 60)), object('C')];
    const engine = engineOver({}, texts, canvas);
    for (const rect of [
      canvas.bounds,
      pixelRect(20, 15, 130, 50),
      pixelRect(119, 49, 101, 51),
      pixelRect(0, 0, 3, 3),
    ]) {
      for (const hidden of [undefined, 'B']) {
        const part = engine.renderedPart(rect, hidden)!;
        expect(part.width).toBe(rect.width);
        expect([...part.words]).toEqual([...engine.renderedCanvas(hidden).extract(rect).pixels]);
      }
    }
    expect(engine.renderedPart(pixelRect(210, 90, 50, 50))!.bounds).toEqual(
      pixelRect(0, 0, 10, 10),
    );
    expect(engine.renderedPart(pixelRect(220, 0, 5, 5))).toBeNull();
    expect(engine.canvas.equals(canvas), 'the picture under the text is untouched').toBe(true);
  });

  it('A live text session is one reversible edit', () => {
    const engine = engineOver({}, []);
    const before = engine.textObjects;
    const text = object();
    engine.upsertTextObject(object('E', undefined, text.id), false);
    engine.upsertTextObject(text, false);
    expect(engine.canUndo).toBe(false);
    expect(engine.recordTextEdit(before)).toEqual(text.frame);
    expect(engine.undoStack.undoActionName).toBe('Text');

    expect(engine.undo()).toEqual(text.frame);
    expect(engine.textObjects).toEqual([]);
    engine.redo();
    expect(engine.textObjects).toEqual([text]);
  });

  it('Text that did not change is no step and repaints nothing', () => {
    const engine = engineOver({}, [object(), object('B', pixelRect(150, 60, 40, 30))]);
    const text = engine.textObjects;
    expect(engine.upsertTextObject(object())).toBeNull();
    expect(engine.removeTextObject('nobody')).toBeNull();
    expect(engine.restoreTextObjects([...text])).toBeNull();
    expect(engine.recordTextEdit([...text])).toBeNull();
    expect(engine.upsertTextObject({ ...object(), runs: [] })).toBeNull();
    expect(engine.canUndo).toBe(false);
    // Only the box that changed is repainted, and only the part on the canvas.
    const moved = object('B', pixelRect(200, 60, 40, 30));
    expect(engine.upsertTextObject(moved)).toEqual(pixelRect(150, 60, 70, 30));
    expect(engine.removeTextObject(moved.id)).toEqual(pixelRect(200, 60, 20, 30));
    engine.undo();
    engine.undo();
    expect(engine.textObjects).toEqual(text);
  });

  it('Escape puts the objects a session started with back, with no step', () => {
    const engine = engineOver();
    const text = engine.textObjects;
    engine.upsertTextObject(object('Changed', undefined, 'Edit me'), false);
    engine.upsertTextObject(object('New', pixelRect(150, 60, 40, 30)), false);
    expect(engine.restoreTextObjects(text)).toEqual(pixelRect(8, 8, 182, 82));
    expect(engine.textObjects).toBe(text);
    expect(engine.canUndo).toBe(false);
  });

  it('Text history accounts for run payload', () => {
    const engine = engineOver({}, []);
    engine.upsertTextObject(object('x'.repeat(8192)));
    expect(engine.undoStack.byteCount).toBeGreaterThanOrEqual(8192);
  });

  it('Adding text while a chord is pending keeps the new box', () => {
    const engine = engineOver({ tool: 'shape', shapeKind: 'curve' }, [object('A')]);
    sweep(engine, point(150, 10), point(190, 70));
    const added = object('B', pixelRect(140, 40, 50, 30));
    engine.upsertTextObject(added, false);
    engine.commitPendingShape();
    expect(engine.textObjects).toEqual([object('A'), added]);
  });

  it('The eyedropper picks up the colour of text it is over', () => {
    const engine = engineOver({ tool: 'eyedropper' });
    click(engine, point(12, 20));
    expect(engine.colours.foreground).toEqual(COLOUR_BLACK);
  });

  it('Text drawn straight into the picture is one step', () => {
    const engine = engineOver({}, []);
    const box = pixelRect(180, 10, 60, 30);
    expect(engine.drawText('Hi', box, DEFAULT_TEXT_STYLE)).toEqual(pixelRect(180, 10, 40, 30));
    expect(engine.textObjects).toEqual([]);
    expect(isBlank(engine.canvas)).toBe(false);
    engine.undo();
    expect(isBlank(engine.canvas)).toBe(true);
    expect(engine.drawText('', box, DEFAULT_TEXT_STYLE)).toBeNull();
  });

  it('A raster edit bakes text and undo restores it', () => {
    const engine = engineOver();
    const text = engine.textObjects;
    const before = engine.canvas.clone();

    engine.clearCanvas();
    expect(engine.textObjects).toEqual([]);
    expect(isBlank(engine.canvas)).toBe(true);

    engine.undo();
    expect(engine.canvas.equals(before)).toBe(true);
    expect(engine.textObjects).toEqual(text);
    engine.redo();
    expect(engine.textObjects).toEqual([]);
  });

  it('Highlighter and shape preserve baked text through undo', () => {
    const engine = engineOver({ tool: 'highlighter' });
    const text = engine.textObjects;
    sweep(engine, point(12, 20), point(72, 20));
    expect(engine.textObjects).toEqual([]);
    expect(isBlank(engine.canvas)).toBe(false);
    engine.undo();
    expect(isBlank(engine.canvas)).toBe(true);
    expect(engine.textObjects).toEqual(text);

    engine.updateSettings({ tool: 'shape', shapeKind: 'rectangle' });
    drag(engine, [point(4, 4), point(120, 48)]);
    expect(engine.textObjects).toEqual([]);
    expect(isBlank(engine.canvas)).toBe(false);
    engine.undo();
    expect(isBlank(engine.canvas)).toBe(true);
    expect(engine.textObjects).toEqual(text);
  });

  it.each([
    { tool: 'pencil' },
    { tool: 'brush' },
    { tool: 'eraser' },
    { tool: 'highlighter' },
    { tool: 'clone', cloneMode: 'soften' },
    { tool: 'shape', shapeKind: 'ellipse' },
    { tool: 'shape', shapeKind: 'curve' },
    { tool: 'shape', shapeKind: 'polygon' },
    { tool: 'pixelate' },
    { tool: 'spotlight' },
  ] satisfies Partial<ToolSettings>[])(
    'Cancelling a raster gesture restores the base and text objects: $tool $shapeKind',
    (settings) => {
      const canvas = new Bitmap(220, 100, WHITE);
      canvas.fill(pixelRect(20, 0, 30, 100), 0xff336699);
      const base = canvas.clone();
      const engine = engineOver(settings, undefined, canvas);
      const text = engine.textObjects;

      engine.beginStroke(point(12, 18));
      engine.continueStroke(point(90, 40));
      expect(engine.textObjects).toEqual([]);
      engine.cancelStroke();
      expect(engine.canvas.equals(base)).toBe(true);
      expect(engine.textObjects).toBe(text);
      expect(engine.canUndo).toBe(false);

      // The "before" of the next edit is back too, not only the visible canvas.
      // Without a rasterizer the next edit cannot set it right by drawing the text again.
      engine.textRasterizer = null;
      engine.updateSettings({ tool: 'pencil' });
      click(engine, point(100, 30));
      engine.undo();
      expect(engine.canvas.equals(base)).toBe(true);
      expect(engine.textObjects).toEqual(text);
    },
  );

  it('Escape with a chord or corners waiting restores the text', () => {
    for (const shapeKind of ['curve', 'polygon'] as const) {
      const engine = engineOver({ tool: 'shape', shapeKind });
      const text = engine.textObjects;
      sweep(engine, point(12, 12), point(90, 40));
      engine.previewPolygon(point(100, 44));
      expect(engine.hasPendingShape).toBe(true);
      engine.cancelStroke();
      expect(isBlank(engine.canvas)).toBe(true);
      expect(engine.textObjects).toBe(text);
      expect(engine.canUndo).toBe(false);
    }
  });

  it('A disjoint pencil stroke keeps text editable while overlap bakes it', () => {
    const engine = engineOver({ tool: 'pencil' });
    const text = engine.textObjects;

    click(engine, point(190, 82));
    expect(engine.textObjects).toEqual(text);
    expect(countWhere(engine.canvas, (pixel) => pixel !== WHITE)).toBe(1);

    click(engine, point(12, 9));
    expect(engine.textObjects).toEqual([]);
    engine.undo();
    expect(engine.textObjects).toEqual(text);
    expect(countWhere(engine.canvas, (pixel) => pixel !== WHITE)).toBe(1);
  });

  it('A frame drawn round a box leaves the text editable', () => {
    const engine = engineOver({ tool: 'shape', shapeKind: 'rectangle', brushSize: 2 });
    const text = engine.textObjects;
    sweep(engine, point(2, 2), point(140, 60));
    expect(engine.textObjects).toEqual(text);
    expect(countWhere(engine.canvas.clone(), (pixel) => pixel !== WHITE)).toBeGreaterThan(0);
    engine.undo();
    expect(isBlank(engine.canvas)).toBe(true);
    expect(engine.textObjects).toEqual(text);
  });

  it('A box that overlaps a baked one is baked with it, along the whole chain', () => {
    const boxes = [
      object('one', pixelRect(4, 4, 60, 30)),
      object('two', pixelRect(50, 20, 60, 30)),
      object('three', pixelRect(100, 40, 60, 30)),
      object('apart', pixelRect(10, 66, 60, 30)),
    ];
    const engine = engineOver({ tool: 'pencil' }, boxes);
    const plain = new PaintEngine(flattened(engineOver({}, boxes.slice(0, 3))), {
      settings: { tool: 'pencil' },
    });
    for (const target of [engine, plain]) click(target, point(5, 5));
    expect(engine.textObjects).toEqual([boxes[3]]);
    expect(engine.canvas.equals(plain.canvas)).toBe(true);
    engine.undo();
    expect(engine.textObjects).toEqual(boxes);
    expect(isBlank(engine.canvas)).toBe(true);
  });

  it('Aiming the clone tool leaves text editable and records nothing', () => {
    const engine = engineOver({ tool: 'clone' });
    const text = engine.textObjects;
    click(engine, point(150, 60));
    expect(engine.textObjects).toBe(text);
    expect(isBlank(engine.canvas)).toBe(true);
    expect(engine.canUndo).toBe(false);
  });

  it('A spotlight or shape with no size, and a badge off the canvas, leave text editable', () => {
    for (const settings of [
      { tool: 'spotlight' },
      { tool: 'pixelate' },
      { tool: 'shape' },
    ] satisfies Partial<ToolSettings>[]) {
      const engine = engineOver(settings);
      const text = engine.textObjects;
      click(engine, point(20, 20));
      expect(engine.textObjects, settings.tool).toBe(text);
      expect(isBlank(engine.canvas), settings.tool).toBe(true);
      expect(engine.canUndo).toBe(false);
    }
    const engine = engineOver({ tool: 'badge' });
    const text = engine.textObjects;
    click(engine, point(900, 900));
    expect(engine.textObjects).toBe(text);
    expect(isBlank(engine.canvas)).toBe(true);
  });

  it('A polygon over a text box keeps the letters it does not cover', () => {
    const engine = engineOver({ tool: 'shape', shapeKind: 'polygon' });
    const text = engine.textObjects;
    // The same polygon on a canvas whose letters are already plain pixels is the answer.
    const reference = new PaintEngine(flattened(engine), {
      settings: { tool: 'shape', shapeKind: 'polygon' },
    });
    for (const target of [engine, reference]) {
      for (const corner of [point(16, 14), point(70, 14), point(43, 40)]) {
        // The rubber band sweeps across the letters between clicks.
        target.previewPolygon(point(120, 70));
        click(target, corner);
      }
      target.closePolygon();
    }
    expect(engine.textObjects).toEqual([]);
    expect(engine.canvas.equals(reference.canvas)).toBe(true);
    engine.undo();
    expect(engine.textObjects).toEqual(text);
    expect(isBlank(engine.canvas)).toBe(true);
  });

  it("Loading a document while a curve's chord is pending keeps the loaded text", () => {
    const engine = engineOver({ tool: 'shape', shapeKind: 'curve' }, [object('Old')]);
    sweep(engine, point(150, 10), point(190, 70));

    const loaded = object('Loaded');
    engine.reset(new Bitmap(200, 80, WHITE), [loaded]);
    engine.updateSettings({ tool: 'pencil' });
    click(engine, point(12, 9));
    // Undo has to bring back the loaded box, not the one from before the reset.
    expect(engine.textObjects).toEqual([]);
    engine.undo();
    expect(engine.textObjects).toEqual([loaded]);
    expect(isBlank(engine.canvas)).toBe(true);
  });

  it('The undo step holds what lay under the baked letters, and counts it', () => {
    const engine = engineOver({ tool: 'pencil' });
    click(engine, point(12, 9));
    // Both sides of the whole box, not of the one pixel the pencil drew.
    expect(engine.undoStack.byteCount).toBeGreaterThan(120 * 42 * 4 * 2);
  });

  it('Letters with a clear colour are cut out of the picture', () => {
    const runs = [
      { text: 'Cut', style: { ...DEFAULT_TEXT_STYLE, colour: colourFromHex('00000000')! } },
    ];
    const canvas = new Bitmap(20, 10, WHITE);
    const engine = new PaintEngine(canvas, {
      settings: { tool: 'pencil' },
      textObjects: [{ id: 'cut', frame: pixelRect(15, 2, 10, 4), runs }],
      textRasterizer: {
        measure: () => ({ width: 10, height: 4 }),
        rasterize: (_runs, width, height) => ({
          ink: new Bitmap(width, height, 0),
          cut: new Uint8Array(width * height).fill(255, 0, width).fill(128, width, 2 * width),
        }),
      },
    });
    click(engine, point(16, 5));
    expect(engine.canvas.pixelAt(15, 2)).toBe(0);
    expect(engine.canvas.pixelAt(19, 3)).toBe(0x7f7f7f7f);
    expect(engine.canvas.pixelAt(14, 2)).toBe(WHITE);
    expect(engine.canvas.pixelAt(15, 4)).toBe(WHITE);
    expect(engine.canvas.pixelAt(0, 3)).toBe(WHITE);
  });
});
