import { Bitmap, EMPTY_RECT, STANDARD_PALETTE, createPalette, point } from '@app/engine';
import { describe, expect, it, vi } from 'vitest';
import { newStore } from './context.ts';

describe('What the store tells the chrome', () => {
  it('Nothing re-renders while a stroke is being drawn', () => {
    const store = newStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const before = store.getState();
    store.noteChange(store.engine.beginStroke(point(2, 2)));
    // The first pixels make the document unsaved, once.
    expect(listener).toHaveBeenCalledTimes(1);
    for (let x = 3; x < 20; x++) store.noteChange(store.engine.continueStroke(point(x, 2)));
    expect(listener).toHaveBeenCalledTimes(1);
    store.noteChange(store.engine.endStroke());
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.getState()).not.toBe(before);
    expect(store.getState().undoName).toBe('Pencil');
  });

  it('The renderer gets every dirty rect, and the revision counts them', () => {
    const store = newStore();
    const dirty = vi.fn();
    const stop = store.onDirty(dirty);
    store.noteChange(store.engine.beginStroke(point(2, 3)));
    expect(dirty).toHaveBeenCalledWith({ x: 2, y: 3, width: 1, height: 1 });
    expect(store.revision).toBe(1);
    store.noteChange(null);
    expect(store.revision).toBe(1);
    stop();
    store.noteChange(store.engine.continueStroke(point(5, 3)));
    expect(dirty).toHaveBeenCalledTimes(1);
  });

  it('A change of view is not a change of the document', () => {
    const store = newStore();
    store.noteVisualChange({ ...EMPTY_RECT, width: 4, height: 4 });
    expect(store.revision).toBe(1);
    expect(store.getState().isUnsaved).toBe(false);
  });

  it('A download clears the unsaved mark until the next change', () => {
    const store = newStore();
    expect(store.getState().isUnsaved).toBe(false);
    store.noteChange(store.engine.invertColours());
    expect(store.getState().isUnsaved).toBe(true);
    store.markSaved();
    expect(store.getState().isUnsaved).toBe(false);
  });

  it('A new canvas size shows at once', () => {
    const store = newStore();
    store.noteChange(store.engine.replaceCanvas(new Bitmap(10, 20), 'Image size'));
    expect(store.getState().canvasSize).toEqual({ width: 10, height: 20 });
  });

  it('Setting what is already set tells nobody', () => {
    const store = newStore();
    const listener = vi.fn();
    const stop = store.subscribe(listener);
    store.setDocumentName(store.getState().documentName);
    store.setPalette(STANDARD_PALETTE);
    store.setOptionsOpen(true);
    store.setEditingText(false);
    expect(listener).not.toHaveBeenCalled();
    store.setDocumentName('Sketch');
    store.setPalette(createPalette([]));
    store.setEditingText(true);
    expect(listener).toHaveBeenCalledTimes(3);
    stop();
    store.setDocumentName('Other');
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

describe('Arming tools', () => {
  it('Pressing the armed tool again toggles its options', () => {
    const store = newStore({ tool: 'brush' });
    store.selectTool('brush');
    expect(store.getState().isOptionsOpen).toBe(false);
    store.selectTool('fill');
    expect(store.getState().isOptionsOpen).toBe(true);
  });

  it('Docked options stay through strokes and tools; once closed they stay closed', () => {
    const store = newStore({ tool: 'brush' });
    const isOpen = () => store.getState().isOptionsOpen;
    store.setOptionsDocked(true);
    store.tuckOptions();
    store.selectTool('brush');
    expect(isOpen()).toBe(true);
    store.setOptionsOpen(false);
    store.selectTool('fill');
    expect(isOpen()).toBe(false);
    store.selectTool('fill');
    expect(isOpen(), 'the key of the armed tool brings them back').toBe(true);
    store.setOptionsDocked(false);
    expect(isOpen(), 'over the canvas they wait to be asked for').toBe(false);
  });

  it('The highlighter raises a small size and gives it back', () => {
    const store = newStore({ tool: 'brush', brushSize: 2 });
    store.selectTool('highlighter');
    expect(store.getState().settings.brushSize).toBe(4);
    store.selectTool('brush');
    expect(store.getState().settings.brushSize).toBe(2);
  });

  it('A size picked while highlighting is kept', () => {
    const store = newStore({ tool: 'brush', brushSize: 2 });
    store.selectTool('highlighter');
    store.updateSettings({ brushSize: 9 });
    store.selectTool('brush');
    expect(store.getState().settings.brushSize).toBe(9);
  });
});
