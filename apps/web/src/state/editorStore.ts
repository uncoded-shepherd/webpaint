import type { ColourPair, DirtyRect, PaintEngine, Palette } from '@app/engine';
import { STANDARD_PALETTE, sizeRange } from '@app/engine';
import type { AppState, DirtyListener, EditorStore } from './store.ts';

export function createEditorStore(engine: PaintEngine): EditorStore {
  const listeners = new Set<() => void>();
  const dirtyListeners = new Set<DirtyListener>();
  let revision = 0;
  let palette: Palette = STANDARD_PALETTE;
  let documentName = 'Untitled';
  let isUnsaved = false;
  let isEditingText = false;
  let isOptionsOpen = true;
  /** The size to go back to when the highlighter, which cannot be thin, is put down. */
  let sizeBeforeHighlighter: number | null = null;
  let state = snapshot();

  function snapshot(): AppState {
    const { canvas, undoStack } = engine;
    return {
      settings: engine.settings,
      colours: engine.colours,
      palette,
      canvasSize: { width: canvas.width, height: canvas.height },
      undoName: undoStack.undoActionName,
      redoName: undoStack.redoActionName,
      hasSelection: engine.hasSelection,
      hasFloating: engine.floating !== null,
      hasPendingShape: engine.hasPendingShape,
      nextBadgeNumber: engine.nextBadgeNumber,
      hasCloneSource: engine.cloneSource !== null,
      isEditingText,
      isOptionsOpen,
      documentName,
      isUnsaved,
    };
  }

  /** Publish only when a field the chrome shows is really different. */
  function sync(): void {
    const next = snapshot();
    const { width, height } = state.canvasSize;
    const candidate =
      next.canvasSize.width === width && next.canvasSize.height === height
        ? { ...next, canvasSize: state.canvasSize }
        : next;
    const keys = Object.keys(candidate) as (keyof AppState)[];
    if (keys.every((key) => Object.is(candidate[key], state[key]))) return;
    state = candidate;
    for (const listener of [...listeners]) listener();
  }

  function note(dirty: DirtyRect, isEdit: boolean): void {
    if (dirty) {
      revision += 1;
      if (isEdit) isUnsaved = true;
      for (const listener of [...dirtyListeners]) listener(dirty);
    }
    // Even with nothing dirty: a deselected empty marquee still has to take the
    // selection bar with it.
    sync();
  }

  return {
    engine,
    get revision() {
      return revision;
    },
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onDirty(listener) {
      dirtyListeners.add(listener);
      return () => dirtyListeners.delete(listener);
    },
    noteChange: (dirty) => {
      note(dirty, true);
    },
    noteVisualChange: (dirty) => {
      note(dirty, false);
    },
    selectTool(tool) {
      const { settings } = engine;
      if (settings.tool === tool) {
        isOptionsOpen = !isOptionsOpen;
      } else {
        let brushSize = settings.brushSize;
        if (sizeBeforeHighlighter !== null) {
          brushSize = sizeBeforeHighlighter;
          sizeBeforeHighlighter = null;
        }
        const floor = sizeRange(tool).min;
        if (brushSize < floor) {
          sizeBeforeHighlighter = brushSize;
          brushSize = floor;
        }
        engine.updateSettings({ tool, brushSize });
        isOptionsOpen = true;
      }
      sync();
    },
    updateSettings(patch) {
      // A size picked by hand is the size wanted, also after the highlighter.
      if (patch.brushSize !== undefined) sizeBeforeHighlighter = null;
      engine.updateSettings(patch);
      sync();
    },
    setColours(colours: ColourPair) {
      engine.colours = colours;
      sync();
    },
    setPalette(next) {
      palette = next;
      sync();
    },
    setEditingText(isEditing) {
      isEditingText = isEditing;
      sync();
    },
    setDocumentName(name) {
      documentName = name;
      sync();
    },
    setOptionsOpen(isOpen) {
      isOptionsOpen = isOpen;
      sync();
    },
    markSaved() {
      isUnsaved = false;
      sync();
    },
  };
}
