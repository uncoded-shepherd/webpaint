import { describe, expect, it } from 'vitest';
import type { FloatingSelection, PixelRect } from '../src/index.ts';
import {
  BLACK,
  Bitmap,
  CLEAR,
  COLOUR_CLEAR,
  WHITE,
  colourToPixel,
  dragHandle,
  handleAt,
  handleCentre,
  handleCentres,
  paintColour,
  pixelRect,
  rectContains,
  unionRects,
} from '../src/index.ts';
import {
  floatingAt,
  movedTo,
  settledFloating,
  stretchedTo,
} from '../src/tools/floatingSelection.ts';
import { at, click, countWhere, engineWith, hex, sameOutside, sweep } from './helpers.ts';

const RED = colourToPixel(hex('FF0000'));
const GREEN = colourToPixel(hex('00FF00'));
const red = (width: number, height = width): Bitmap => new Bitmap(width, height, RED);
const black = (width: number, height = width): Bitmap => new Bitmap(width, height, BLACK);
const every = (bitmap: Bitmap, pixel: number): boolean => bitmap.words.every((p) => p === pixel);
const lowerRight = ({ x, y, width, height }: PixelRect): { x: number; y: number } =>
  at(x + width - 1, y + height - 1);

describe('Floating selection: move, resize, handles', () => {
  const floating = (width = 40, height = 30): FloatingSelection =>
    floatingAt(black(width, height), at(100, 100));
  const resized = (from: FloatingSelection, frame: PixelRect): FloatingSelection =>
    settledFloating(stretchedTo(from, frame));

  it('Moving does not resample the content', () => {
    const before = floating();
    const moved = movedTo(before, at(5, 7));
    expect(moved.frame).toEqual(pixelRect(5, 7, 40, 30));
    expect(moved.bitmap).toBe(before.bitmap);
  });

  it('Resizing re-renders at the new size', () => {
    const wide = resized(floating(), pixelRect(100, 100, 80, 60));
    expect([wide.bitmap.width, wide.bitmap.height]).toEqual([80, 60]);
    expect(wide.original.width).toBe(40);
  });

  it('Scaling down and back up resamples from the original, not the copy', () => {
    const picture = new Bitmap(64, 64);
    for (let i = 0; i < 64; i += 2) picture.fill(pixelRect(i, 0, 1, 64), RED);
    let selection = floatingAt(picture.clone(), at(0, 0));
    for (const size of [8, 64, 6, 64, 12, 64]) {
      selection = resized(selection, pixelRect(0, 0, size, size));
    }
    expect(selection.original.equals(picture)).toBe(true);
    expect(selection.bitmap.equals(picture)).toBe(true);
  });

  it('A frame no picture can have is not taken', () => {
    const selection = floating();
    for (const [width, height] of [
      [0, 0],
      [30_000, 10],
      [10_000, 10_000],
    ] as const) {
      const { frame } = stretchedTo(selection, pixelRect(10, 10, width, height));
      expect(Bitmap.isSizeSupported(frame.width, frame.height)).toBe(true);
    }
  });

  it('Every handle is hit at its own corner or edge', () => {
    const { frame } = floating(60, 60);
    for (const { handle, centre } of handleCentres(frame)) {
      expect(handleAt(frame, centre, 5)).toBe(handle);
    }
  });

  it('Handles never swallow a small selection', () => {
    const { frame } = floatingAt(black(10), at(5, 5));
    expect(handleAt(frame, at(10, 10), 5)).toBeNull();
    expect(rectContains(frame, at(10, 10))).toBe(true);
  });

  it('A point well inside a large selection is not a handle', () => {
    expect(handleAt(floating(200, 200).frame, at(200, 200), 6)).toBeNull();
  });

  it.each([
    ['bottomRight', at(200, 180), pixelRect(100, 100, 101, 81)],
    ['right', at(200, 999), pixelRect(100, 100, 101, 30)],
    ['topLeft', at(80, 90), pixelRect(80, 90, 60, 40)],
    ['left', at(999, 110), pixelRect(139, 100, 1, 30)],
  ] as const)('Dragging %s moves only its own edges', (handle, to, expected) => {
    expect(dragHandle(floating().frame, handle, to, false)).toEqual(expected);
  });

  it('Uniform resize preserves the aspect ratio', () => {
    const { width, height } = dragHandle(floating(40, 20).frame, 'bottomRight', at(220, 105), true);
    expect(Math.abs(width / height - 2)).toBeLessThan(0.1);
  });
});

describe('Floating content on the canvas', () => {
  it('Moving floating content and committing lands it in the new place', () => {
    const engine = engineWith({ tool: 'select' }, 60);
    engine.canvas.fill(pixelRect(5, 5, 16, 16), RED);
    sweep(engine, at(5, 5), at(14, 14));
    engine.cutSelection();
    sweep(engine, at(10, 10), at(40, 40));
    engine.commitFloating();
    expect(engine.canvas.pixelAt(8, 8)).toBe(WHITE);
    expect(engine.canvas.pixelAt(38, 38)).toBe(RED);
  });

  it('Floating content is not written until it is committed', () => {
    const engine = engineWith({}, 40);
    const picture = new Bitmap(8, 8, GREEN);
    picture.setPixel(0, 0, BLACK);
    picture.setPixel(7, 7, CLEAR);
    engine.paste(picture);
    expect(every(engine.canvas, WHITE)).toBe(true);
    expect(engine.canUndo).toBe(false);
    const before = engine.canvas.clone();
    const dirty = engine.commitFloating();
    expect(sameOutside(engine.canvas, before, pixelRect(16, 16, 8, 8))).toBe(true);
    expect(engine.canvas.pixelAt(16, 16)).toBe(BLACK);
    expect(engine.canvas.pixelAt(20, 20)).toBe(GREEN);
    // Clear pixels let the canvas through.
    expect(engine.canvas.pixelAt(23, 23)).toBe(WHITE);
    expect(sameOutside(engine.canvas, before, dirty)).toBe(true);
    expect(engine.undoStack.undoActionName).toBe('Move');
    expect(engine.lastPlacedFloatingFrame).toEqual(pixelRect(16, 16, 8, 8));
  });

  it('Paste centers the content on the canvas', () => {
    const engine = engineWith({}, 100);
    engine.paste(black(20));
    expect(engine.floating!.frame).toEqual(pixelRect(40, 40, 20, 20));
  });

  it('Paste goes to the corner of the selection, and a drop to its point', () => {
    const engine = engineWith({ tool: 'select' }, 100);
    sweep(engine, at(12, 30), at(50, 60));
    engine.paste(black(20));
    expect(engine.floating!.frame).toEqual(pixelRect(12, 30, 20, 20));
    expect(engine.selection).toBeNull();
    engine.discardFloating();
    engine.paste(black(20), { centredOn: at(5, 80) });
    expect(engine.floating!.frame).toEqual(pixelRect(-5, 70, 20, 20));
  });

  describe('Pasting the same picture again', () => {
    const place = (engine: ReturnType<typeof engineWith>, picture: Bitmap): number[] => {
      engine.paste(picture.clone());
      const { x, y } = engine.floating!.frame;
      return [x, y];
    };

    it('goes a step further each time, and never out of the picture', () => {
      const engine = engineWith({}, 100);
      expect(place(engine, black(20))).toEqual([40, 40]);
      expect(place(engine, black(20))).toEqual([56, 56]);
      expect(place(engine, black(20))).toEqual([72, 72]);
      for (let i = 0; i < 20; i++) {
        const [x, y] = place(engine, black(20));
        expect(Math.min(x!, y!)).toBeGreaterThanOrEqual(0);
        expect(Math.max(x!, y!)).toBeLessThanOrEqual(80);
      }
      expect(place(engine, red(20)), 'another picture').toEqual([40, 40]);
    });

    it('lands beside what was copied, but takes the place of what was cut', () => {
      const engine = engineWith({ tool: 'select' }, 100);
      const select = () => sweep(engine, at(12, 30), at(31, 49));
      select();
      const copied = engine.copySelection()!;
      expect(place(engine, copied)).toEqual([28, 46]);
      engine.discardFloating();
      select();
      expect(place(engine, copied), 'the one before was thrown away').toEqual([28, 46]);
      engine.discardFloating();
      // Nothing is selected after a cut, so it goes to the middle: where this one was.
      sweep(engine, at(40, 40), at(59, 59));
      const cut = engine.copySelection()!;
      engine.deleteSelection();
      expect(place(engine, cut)).toEqual([40, 40]);
    });

    it('steps further in a larger picture, and stays where there is no room', () => {
      const engine = engineWith({}, 2400);
      place(engine, black(20));
      expect(place(engine, black(20))).toEqual([1222, 1222]);
      const full = engineWith({}, 20);
      place(full, black(20));
      expect(place(full, black(20))).toEqual([0, 0]);
    });

    it('starts over in another document, and a drop goes to its point', () => {
      const engine = engineWith({}, 100);
      place(engine, black(20));
      engine.paste(black(20), { centredOn: at(50, 50) });
      expect(engine.floating!.frame).toEqual(pixelRect(40, 40, 20, 20));
      engine.reset(new Bitmap(100, 100, WHITE));
      expect(place(engine, black(20))).toEqual([40, 40]);
    });
  });

  it('Paste switches to the select tool so the content can be moved', () => {
    const engine = engineWith({ tool: 'pencil' }, 40);
    engine.paste(black(8));
    expect(engine.settings.tool).toBe('select');
  });

  it('Committing a paste is one undoable step that fully reverts', () => {
    const engine = engineWith({}, 40);
    const pristine = engine.canvas.clone();
    engine.paste(black(10));
    engine.commitFloating();
    expect(engine.undoStack.undoCount).toBe(1);
    engine.undo();
    expect(engine.canvas.equals(pristine)).toBe(true);
    engine.redo();
    expect(engine.canvas.pixelAt(20, 20)).toBe(BLACK);
  });

  it('A second paste lands the first', () => {
    const engine = engineWith({}, 40);
    engine.paste(red(10));
    engine.paste(black(4));
    expect(countWhere(engine.canvas, (p) => p === RED)).toBe(100);
    expect(engine.floating!.frame.width).toBe(4);
  });

  it('Discarding floating content leaves no trace', () => {
    const engine = engineWith({}, 40);
    const pristine = engine.canvas.clone();
    engine.paste(black(10));
    const dirty = engine.discardFloating()!;
    expect(rectContains(dirty, at(15, 15))).toBe(true);
    expect(engine.floating).toBeNull();
    expect(engine.canvas.equals(pristine)).toBe(true);
    expect(engine.canUndo).toBe(false);
    expect(engine.discardFloating()).toBeNull();
  });

  it('Delete drops floating content, and Make transparent leaves it', () => {
    const engine = engineWith({}, 40);
    engine.paste(black(10));
    expect(engine.makeSelectionTransparent()).toBeNull();
    expect(engine.floating).not.toBeNull();
    engine.deleteSelection();
    expect(engine.floating).toBeNull();
    expect(every(engine.canvas, WHITE)).toBe(true);
  });

  it('Starting to draw commits floating content rather than dropping it', () => {
    const engine = engineWith({}, 40);
    engine.paste(new Bitmap(10, 10, GREEN));
    engine.updateSettings({ tool: 'pencil' });
    click(engine, at(35, 35));
    expect(engine.floating).toBeNull();
    expect(countWhere(engine.canvas, (p) => p === GREEN)).toBe(100);
    expect(engine.canvas.pixelAt(35, 35)).toBe(BLACK);
    expect(engine.undoStack.undoCount).toBe(2);
  });

  it('Any tool can take hold of it', () => {
    const engine = engineWith({}, 60);
    engine.paste(red(20));
    engine.updateSettings({ tool: 'pencil' });
    sweep(engine, at(30, 30), at(20, 25));
    expect(engine.floating!.frame).toEqual(pixelRect(10, 15, 20, 20));
    expect(every(engine.canvas, WHITE)).toBe(true);
  });

  it('Arrow keys nudge it, and every step repaints both places', () => {
    const engine = engineWith({}, 60);
    engine.handleTolerance = 5;
    engine.paste(red(20));
    expect(engine.nudgeFloating(1, 0)).toEqual(pixelRect(15, 15, 31, 30));
    engine.nudgeFloating(0, -10);
    expect(engine.floating!.frame).toEqual(pixelRect(21, 10, 20, 20));
    engine.discardFloating();
    expect(engine.nudgeFloating(1, 1)).toBeNull();
    expect(engine.moveFloating(at(1, 1))).toBeNull();
  });

  it('Copying floating content copies the resized pixels', () => {
    const engine = engineWith({}, 100);
    engine.paste(red(20));
    sweep(engine, lowerRight(engine.floating!.frame), at(79, 79));
    const copy = engine.selectedContent()!;
    expect([copy.width, copy.height]).toEqual([40, 40]);
    expect(copy).not.toBe(engine.floating!.bitmap);
  });

  it('A cut may leave a hole and what floats over it lands on top', () => {
    const engine = engineWith({ tool: 'select' }, 20, 20, RED);
    engine.colours = { ...engine.colours, background: COLOUR_CLEAR };
    sweep(engine, at(5, 5), at(9, 9));
    engine.cutSelection();
    expect(countWhere(engine.canvas, (p) => p === CLEAR)).toBe(25);
    engine.commitFloating();
    expect(every(engine.canvas, RED)).toBe(true);
  });
});

describe('Resizing floating content', () => {
  it('Resizing floating content scales what gets committed', () => {
    const engine = engineWith({}, 200);
    engine.paste(black(20));
    const corner = lowerRight(engine.floating!.frame);
    sweep(engine, corner, at(corner.x + 40, corner.y + 40));
    expect(engine.floating!.frame).toEqual(pixelRect(90, 90, 60, 60));
    engine.commitFloating();
    expect(countWhere(engine.canvas, (p) => p === BLACK)).toBe(3600);
  });

  it('A press beside the middle of a handle does not make it jump', () => {
    const engine = engineWith({}, 200);
    engine.paste(black(40));
    const { frame } = engine.floating!;
    const corner = lowerRight(frame);
    engine.beginStroke(at(corner.x + 3, corner.y - 2));
    expect(engine.resizingHandle).toBe('bottomRight');
    expect(engine.activeRegionSize).toEqual({ width: 40, height: 40 });
    engine.endStroke(at(corner.x + 3, corner.y - 2));
    expect(engine.floating!.frame).toEqual(frame);
    expect(engine.resizingHandle).toBeNull();
  });

  it('Shift keeps the proportions through the whole drag', () => {
    const engine = engineWith({}, 300);
    engine.paste(black(60, 20));
    const corner = lowerRight(engine.floating!.frame);
    engine.beginStroke(corner);
    for (let i = 1; i <= 30; i++) engine.continueStroke(at(corner.x + i, corner.y), true);
    engine.endStroke();
    expect(engine.floating!.frame).toMatchObject({ width: 90, height: 30 });
  });

  it('A resize drag renders once, on release, and is right in between', () => {
    const engine = engineWith({}, 300);
    const source = black(40, 30);
    source.fill(pixelRect(0, 0, 20, 30), WHITE);
    engine.paste(source);
    const original = engine.floating!;
    const corner = lowerRight(original.frame);
    engine.beginStroke(corner);
    engine.continueStroke(at(corner.x + 60, corner.y + 45));
    const between = engine.floating!;
    expect(between.bitmap, 'a move rendered the content').toBe(original.bitmap);
    const reference = settledFloating(between).bitmap;
    expect(engine.selectedContent()!.equals(reference)).toBe(true);
    const repaint = engine.endStroke()!;
    const settled = engine.floating!;
    expect([settled.bitmap.width, settled.bitmap.height]).toEqual([100, 75]);
    expect(settled.bitmap.equals(reference)).toBe(true);
    expect(unionRects(repaint, settled.frame)).toEqual(repaint);
  });

  it('Escape during a resize leaves the canvas untouched and the content as it was', () => {
    const engine = engineWith({}, 200);
    const pristine = engine.canvas.clone();
    engine.paste(black(30));
    const start = engine.floating!;
    const corner = lowerRight(start.frame);
    engine.beginStroke(corner);
    engine.continueStroke(at(corner.x + 50, corner.y + 50));
    engine.cancelStroke();
    expect(engine.floating).toBe(start);
    engine.beginStroke(at(100, 100));
    engine.continueStroke(at(10, 10));
    engine.cancelStroke();
    expect(engine.floating).toBe(start);
    engine.discardFloating();
    expect(engine.canvas.equals(pristine)).toBe(true);
  });

  it('Discarding in the middle of a drag ends the drag', () => {
    const engine = engineWith({ tool: 'select' }, 60, 60, RED);
    engine.colours = { ...engine.colours, background: hex('FFFFFF') };
    sweep(engine, at(10, 10), at(30, 30));
    engine.beginStroke(at(20, 20));
    engine.continueStroke(at(40, 40));
    engine.discardFloating();
    expect(engine.isDrawing || engine.floating !== null || engine.canUndo).toBe(false);
    expect(every(engine.canvas, RED)).toBe(true);
  });

  it('A handle pulled past any canvas keeps the last size that works', () => {
    const engine = engineWith({}, 100);
    engine.paste(black(40));
    engine.beginStroke(lowerRight(engine.floating!.frame));
    engine.continueStroke(at(89, 89));
    engine.endStroke(at(1e7, 1e7));
    const { frame, bitmap } = engine.floating!;
    expect(frame).toEqual(pixelRect(30, 30, 60, 60));
    expect([bitmap.width, bitmap.height]).toEqual([60, 60]);
  });
});

describe('Rectangle handles', () => {
  it('Every corner is reachable and distinct', () => {
    const rect = pixelRect(0, 0, 60, 60);
    const corners = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'] as const;
    const seen = corners.map((corner) => {
      const centre = handleCentre(rect, corner);
      expect(handleAt(rect, centre, 4)).toBe(corner);
      return `${centre.x},${centre.y}`;
    });
    expect(new Set(seen).size).toBe(4);
  });
});

describe('Committing floating content grows the canvas', () => {
  it('Pasting an image larger than the canvas enlarges the canvas', () => {
    const engine = engineWith({}, 100);
    const dirty = engine.paste(red(300, 200))!;
    expect(engine.canvas.bounds).toEqual(pixelRect(0, 0, 300, 200));
    expect(engine.floating!.frame).toEqual(engine.canvas.bounds);
    expect(unionRects(dirty, engine.canvas.bounds)).toEqual(dirty);
    expect(engine.undoStack.undoActionName).toBe('Fit to pasted image');
  });

  it('Committing keeps every pixel that was outside the canvas', () => {
    const engine = engineWith({}, 100);
    engine.colours = { ...engine.colours, background: paintColour(0, 0, 1) };
    engine.paste(red(40));
    engine.moveFloating(at(80, 80));
    engine.commitFloating();
    expect(engine.canvas.bounds).toEqual(pixelRect(0, 0, 120, 120));
    expect(engine.canvas.pixelAt(119, 119)).toBe(RED);
    // New canvas is Colour 2.
    expect(engine.canvas.pixelAt(119, 0)).toBe(colourToPixel(paintColour(0, 0, 1)));
    expect(engine.undoStack.undoActionName).toBe('Paste');
    expect(engine.undoStack.undoCount).toBe(1);
  });

  it('Content dragged off the top-left shifts the artwork instead of cropping', () => {
    const engine = engineWith({}, 100);
    engine.canvas.setPixel(50, 60, BLACK);
    engine.setCloneSource(at(50, 60));
    engine.paste(red(40));
    engine.moveFloating(at(-20, -10));
    engine.commitFloating();
    expect(engine.canvas.bounds).toEqual(pixelRect(0, 0, 120, 110));
    expect(engine.canvas.pixelAt(0, 0)).toBe(RED);
    expect(engine.canvas.pixelAt(119, 109)).toBe(WHITE);
    expect(engine.canvas.pixelAt(70, 70)).toBe(BLACK);
    // The clone source is still that pixel.
    expect(engine.cloneSource).toEqual(at(70, 70));
    expect(engine.lastPlacedFloatingFrame).toEqual(pixelRect(0, 0, 40, 40));
  });

  it('Growth is one undoable step that restores the original size', () => {
    const engine = engineWith({}, 100);
    engine.canvas.setPixel(3, 4, BLACK);
    const before = engine.canvas.clone();
    engine.paste(red(300, 200));
    engine.commitFloating();
    expect(engine.undoStack.undoCount).toBe(2);
    while (engine.canUndo) engine.undo();
    expect(engine.canvas.equals(before)).toBe(true);
    while (engine.canRedo) engine.redo();
    expect(every(engine.canvas, RED)).toBe(true);
  });

  it('Content that already fits does not resize anything', () => {
    const engine = engineWith({}, 200);
    engine.paste(red(40));
    engine.commitFloating();
    expect(engine.canvas.bounds).toEqual(pixelRect(0, 0, 200, 200));
  });

  it('Growth can be turned off, and then it crops as before', () => {
    const engine = engineWith({}, 100);
    engine.growsToFitFloating = false;
    engine.paste(red(300, 200));
    expect(engine.canvas.width).toBe(100);
    engine.commitFloating();
    expect(engine.canvas.width).toBe(100);
    expect(every(engine.canvas, RED)).toBe(true);
    // Landing it wholly off the canvas changes nothing, and is not a step.
    engine.paste(black(10));
    engine.moveFloating(at(500, 500));
    engine.commitFloating();
    expect(engine.floating).toBeNull();
    expect(engine.undoStack.undoCount).toBe(1);
  });

  it('A canvas that would be too large is not grown, and the content is clipped', () => {
    const engine = engineWith({}, 40);
    engine.paste(red(20));
    engine.moveFloating(at(30, 1e7));
    engine.commitFloating();
    expect(engine.canvas.bounds).toEqual(pixelRect(0, 0, 40, 40));
    engine.paste(red(20));
    engine.moveFloating(at(-1e9, 10));
    engine.commitFloating();
    expect(every(engine.canvas, WHITE)).toBe(true);
    expect(engine.floating).toBeNull();
  });
});

describe('A stamped signature', () => {
  it('Arrives floating, small, inset from the lower right, and never grows the canvas', () => {
    const engine = engineWith({ tool: 'pencil' }, 480, 240);
    engine.stamp(black(1000, 100));
    expect(engine.floating!.frame).toEqual(pixelRect(278, 211, 192, 19));
    expect(engine.floating!.bitmap.width).toBe(192);
    expect(engine.settings.tool).toBe('select');
    expect(engine.canvas.bounds).toEqual(pixelRect(0, 0, 480, 240));
    // Its full size is still there to pull it back to.
    expect(engine.floating!.original.width).toBe(1000);
    engine.commitFloating();
    expect(engine.canvas.bounds).toEqual(pixelRect(0, 0, 480, 240));
    expect(countWhere(engine.canvas, (p) => p === BLACK)).toBe(192 * 19);
  });

  it('Is not enlarged, and fits on the smallest canvas', () => {
    const engine = engineWith({}, 200);
    engine.stamp(black(10, 6));
    expect(engine.floating!.frame).toEqual(pixelRect(182, 186, 10, 6));
    const tiny = engineWith({}, 1);
    tiny.stamp(black(300, 200));
    expect(tiny.floating!.frame).toEqual(pixelRect(0, 0, 1, 1));
  });
});

describe('Crop to what was just pasted', () => {
  it('Cropping after pasting crops to the pasted content', () => {
    const engine = engineWith({}, 400);
    engine.paste(red(80, 60));
    expect(engine.cropToSelection().applied).toBe(true);
    expect(engine.canvas.bounds).toEqual(pixelRect(0, 0, 80, 60));
    expect(every(engine.canvas, RED)).toBe(true);
  });

  it('It crops to where the content ended up, not where it started', () => {
    const engine = engineWith({}, 200);
    engine.paste(red(60));
    engine.moveFloating(at(-30, -30));
    expect(engine.cropToSelection().applied).toBe(true);
    expect(engine.canvas.bounds).toEqual(pixelRect(0, 0, 60, 60));
    expect(every(engine.canvas, RED)).toBe(true);
  });

  it('A paste that filled the canvas leaves nothing to crop, and says so', () => {
    const engine = engineWith({}, 100);
    engine.paste(red(300, 200));
    const outcome = engine.cropToSelection();
    expect(outcome.applied).toBe(false);
    // The paste still landed, and the view is told to repaint it.
    expect(engine.floating).toBeNull();
    expect(engine.canvas.pixelAt(150, 100)).toBe(RED);
    expect(unionRects(outcome.dirty!, engine.canvas.bounds)).toEqual(outcome.dirty);
  });

  it('With nothing selected and nothing floating it simply fails', () => {
    const engine = engineWith({}, 120);
    expect(engine.cropToSelection()).toEqual({ applied: false, dirty: null });
    expect(engine.canvas.width).toBe(120);
  });
});
