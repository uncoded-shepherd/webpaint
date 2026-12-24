import { Bitmap, paintColour } from '@app/engine';
import { describe, expect, it } from 'vitest';
import { draggedSize, isTooLarge, nudgedSize, sizeText } from '../src/canvas/canvasResize.ts';
import { Viewport } from '../src/canvas/viewport.ts';
import { commandById } from '../src/commands/commands.ts';
import { resizeCanvas } from '../src/commands/image.ts';
import { dot, newContext } from './context.ts';

const SIZE = { width: 1280, height: 800 };
const MAX = Bitmap.maximumDimension;

/** The canvas size a drag of the corner by `dx`, `dy` CSS pixels gives at a zoom. */
function dragAt(zoom: number, dpr: number, dx: number, dy: number, keepsShape = false) {
  const viewport = new Viewport(SIZE);
  viewport.resize(1000 * dpr, 700 * dpr, dpr);
  viewport.zoomAt(zoom);
  viewport.panBy(-37 * dpr, 23 * dpr);
  const { right, bottom } = viewport.edgesOf(SIZE);
  // Taken a little beside the corner, as a hand takes it.
  const grab = viewport.toCanvasExact(right + 5, bottom + 6);
  const now = viewport.toCanvasExact(right + 5 + dx, bottom + 6 + dy);
  return draggedSize('bottomRight', SIZE, now.x - grab.x, now.y - grab.y, keepsShape);
}

describe('Canvas handles', () => {
  it('Each handle moves only its own sides', () => {
    expect(draggedSize('right', SIZE, 20, 30)).toEqual({ width: 1300, height: 800 });
    expect(draggedSize('bottom', SIZE, 20, 30)).toEqual({ width: 1280, height: 830 });
    expect(draggedSize('bottomRight', SIZE, -20, 30)).toEqual({ width: 1260, height: 830 });
    expect(draggedSize('bottomRight', SIZE, 0.4, -0.4), 'whole pixels').toEqual(SIZE);
  });

  it('Follow the pointer at every zoom and density, wherever the view was moved', () => {
    for (const dpr of [1, 1.5, 2]) {
      for (const zoom of [0.25, 0.5, 1, 4, 16]) {
        const label = `${zoom} at ${dpr}`;
        expect(dragAt(zoom, dpr, 0, 0), label).toEqual(SIZE);
        expect(dragAt(zoom, dpr, 40, -20), label).toEqual({
          width: 1280 + Math.round(40 / zoom),
          height: 800 - Math.round(20 / zoom),
        });
      }
    }
  });

  it('Stop at one pixel and at the longest side a picture may have', () => {
    expect(draggedSize('bottomRight', SIZE, -5000, -5000)).toEqual({ width: 1, height: 1 });
    expect(draggedSize('right', SIZE, 99_999, 0)).toEqual({ width: MAX, height: 800 });
    expect(dragAt(0.25, 1, -4000, 4000)).toEqual({ width: 1, height: 800 + 16_000 });
  });

  it('Keep the shape with Shift on the corner, following the side that moved further', () => {
    expect(draggedSize('bottomRight', SIZE, 128, 10, true)).toEqual({ width: 1408, height: 880 });
    expect(draggedSize('bottomRight', SIZE, 10, -400, true)).toEqual({ width: 640, height: 400 });
    expect(dragAt(2, 2, 64, 0, true)).toEqual({ width: 1312, height: 820 });
    const most = draggedSize('bottomRight', SIZE, 80_000, 0, true);
    expect(most, 'held at the limit, still the same shape').toEqual({ width: MAX, height: 12_500 });
    const least = draggedSize('bottomRight', SIZE, -80_000, 0, true);
    expect(least).toEqual({ width: 2, height: 1 });
    expect(draggedSize('right', SIZE, 128, 10, true), 'only on the corner').toEqual({
      width: 1408,
      height: 800,
    });
  });

  it('Take 1 px with an arrow and 10 with Shift, on their own sides only', () => {
    expect(nudgedSize('bottomRight', SIZE, 'ArrowRight', false)).toEqual({
      width: 1281,
      height: 800,
    });
    expect(nudgedSize('bottomRight', SIZE, 'ArrowUp', true)).toEqual({ width: 1280, height: 790 });
    expect(nudgedSize('right', SIZE, 'ArrowLeft', true)).toEqual({ width: 1270, height: 800 });
    expect(nudgedSize('right', SIZE, 'ArrowDown', false)).toBeNull();
    expect(nudgedSize('bottom', SIZE, 'ArrowRight', false)).toBeNull();
    expect(nudgedSize('bottom', SIZE, 'Enter', false)).toBeNull();
    expect(nudgedSize('bottom', { width: 5, height: 1 }, 'ArrowUp', true)).toEqual({
      width: 5,
      height: 1,
    });
  });

  it('Say a size that is more than a picture may have', () => {
    expect(sizeText(SIZE)).toBe('1280 × 800 px');
    const huge = { width: MAX, height: MAX };
    expect(isTooLarge(huge)).toBe(true);
    expect(sizeText(huge)).toBe(`${MAX} × ${MAX} px, too large`);
  });

  it('Sit where the sheet shows the edges', () => {
    const viewport = new Viewport(SIZE);
    viewport.resize(2000, 1400, 2);
    viewport.zoomAt(0.5);
    const { left, top, right, bottom } = viewport.edgesOf(SIZE);
    expect(right - left).toBe(640);
    expect(bottom - top).toBe(400);
    expect(viewport.toCanvasExact(right, bottom)).toEqual({ x: 1280, y: 800 });
  });
});

describe('Canvas size, as the handles ask for it', () => {
  it('Is one step that keeps the picture at the top left and fills the new room with Color 2', () => {
    const ctx = newContext();
    const { store } = ctx;
    const blue = paintColour(0, 0, 1);
    dot(ctx, 31, 31);
    store.setColours({ ...store.engine.colours, background: blue });
    const steps = store.engine.undoStack.undoCount;
    const kept = store.engine.canvas.pixelAt(31, 31);
    resizeCanvas(ctx, { width: 40, height: 36 });
    const { canvas } = store.engine;
    expect([canvas.width, canvas.height]).toEqual([40, 36]);
    expect(canvas.pixelAt(31, 31)).toBe(kept);
    expect(canvas.pixelAt(39, 0)).toBe(canvas.pixelAt(0, 35));
    expect(canvas.pixelAt(39, 0)).not.toBe(canvas.pixelAt(0, 0));
    expect(store.engine.undoStack.undoCount).toBe(steps + 1);
    expect(store.getState().undoName).toBe('Canvas size');
  });

  it('Refuses a size with more pixels than a picture may have, and says why', () => {
    const ctx = newContext();
    resizeCanvas(ctx, { width: Bitmap.maximumDimension, height: Bitmap.maximumDimension });
    expect(ctx.store.engine.canvas.width).toBe(32);
    expect(ctx.store.engine.undoStack.undoCount).toBe(0);
    expect(ctx.actions.dialogs.report).toHaveBeenCalledWith(
      'The picture would be too large.',
      expect.stringContaining('33 million pixels'),
    );
  });

  it('Turn off and on from the View menu', () => {
    const ctx = newContext();
    const command = commandById('view.canvasHandles');
    expect(command.isChecked?.(ctx.store.getState()), 'on at first').toBe(true);
    command.run(ctx);
    expect(ctx.store.getState().showsCanvasHandles).toBe(false);
    expect(command.isChecked?.(ctx.store.getState())).toBe(false);
  });
});
