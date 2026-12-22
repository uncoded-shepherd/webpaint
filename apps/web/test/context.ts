import type { ToolSettings } from '@app/engine';
import { Bitmap, PaintEngine, WHITE, point } from '@app/engine';
import { vi } from 'vitest';
import type { AppActions } from '../src/commands/actions.ts';
import type { CommandContext } from '../src/commands/command.ts';
import { createEditorStore } from '../src/state/editorStore.ts';

export const newStore = (settings: Partial<ToolSettings> = {}) =>
  createEditorStore(
    new PaintEngine(new Bitmap(32, 32, WHITE), { settings: { tool: 'pencil', ...settings } }),
  );

/** Every action a mock. A new action goes here too, or the type check fails. */
export function newContext(store = newStore()): CommandContext {
  const done = () => vi.fn(() => Promise.resolve());
  const actions: AppActions = {
    kept: { remove: done() },
    files: {
      newDocument: vi.fn(),
      open: vi.fn(),
      save: done(),
      exportImage: done(),
      print: vi.fn(),
      share: done(),
      captureScreen: done(),
    },
    clipboard: { copy: done(), cut: done(), copyWholeImage: done(), paste: done() },
    view: { zoomIn: vi.fn(), zoomOut: vi.fn(), zoomToActualSize: vi.fn(), zoomToFit: vi.fn() },
    text: { finishEditing: vi.fn(() => true), stepTyping: vi.fn(() => false) },
    dialogs: { show: vi.fn(), report: vi.fn() },
  };
  return { store, actions };
}

export function dot({ store }: CommandContext, x = 4, y = 4): void {
  store.noteChange(store.engine.beginStroke(point(x, y)));
  store.noteChange(store.engine.endStroke());
}
