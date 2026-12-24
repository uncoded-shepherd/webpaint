import type { ColourPair, DirtyRect, PaintEngine, Palette, ShapeKind } from '@app/engine';
import {
  DEFAULT_TOOL_SETTINGS,
  STANDARD_PALETTE,
  colourForButton,
  coloursEqual,
  sizeRange,
  startingSizes,
} from '@app/engine';
import type {
  AppState,
  DirtyListener,
  EditorStore,
  HistoryNames,
  PageInfo,
  Preferences,
} from './store.ts';

const RECENT_COLOURS = 14;
export const DEFAULT_PREFERENCES: Preferences = Object.freeze({
  showsPixelGrid: true,
  showsCanvasHandles: true,
  railEdge: 'left',
  recentColours: [],
});

export function createEditorStore(
  engine: PaintEngine,
  preferences: Preferences = DEFAULT_PREFERENCES,
): EditorStore {
  const listeners = new Set<() => void>();
  const dirtyListeners = new Set<DirtyListener>();
  let revision = 0;
  let palette: Palette = STANDARD_PALETTE;
  let documentName = 'Untitled';
  let isUnsaved = false;
  let isExported = false;
  let isEditingText = false;
  let isOptionsOpen = true;
  let areOptionsDocked = false;
  let page: PageInfo | null = null;
  let history: (() => HistoryNames) | null = null;
  let { showsPixelGrid, showsCanvasHandles, railEdge, recentColours } = preferences;
  /** The size to go back to when the highlighter, which cannot be thin, is put down. */
  let sizeBeforeHighlighter: number | null = null;
  /** Until a size is chosen it follows the picture, as it was when it was opened. */
  let hasChosenSize = engine.settings.brushSize !== DEFAULT_TOOL_SETTINGS.brushSize;
  let hasChosenSpraySize = engine.settings.spraySize !== DEFAULT_TOOL_SETTINGS.spraySize;
  let hasChosenTextSize = false;
  let lastShape: ShapeKind = DEFAULT_TOOL_SETTINGS.shapeKind;
  let picture = { width: engine.canvas.width, height: engine.canvas.height };
  let state = snapshot();

  function snapshot(): AppState {
    const { canvas, undoStack } = engine;
    const names = history?.() ?? {
      undoName: undoStack.undoActionName,
      redoName: undoStack.redoActionName,
    };
    return {
      settings: engine.settings,
      colours: engine.colours,
      palette,
      recentColours,
      canvasSize: { width: canvas.width, height: canvas.height },
      undoName: names.undoName,
      redoName: names.redoName,
      hasSelection: engine.hasSelection,
      hasFloating: engine.floating !== null,
      hasPendingShape: engine.hasPendingShape,
      closedAreas: engine.closedAreas?.count ?? 0,
      nextBadgeNumber: engine.nextBadgeNumber,
      hasCloneSource: engine.cloneSource !== null,
      isEditingText,
      hasText: engine.textObjects.length > 0,
      isOptionsOpen,
      documentName,
      isUnsaved,
      isExported,
      page,
      showsPixelGrid,
      showsCanvasHandles,
      railEdge,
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
      if (isEdit) {
        isUnsaved = true;
        isExported = false;
      }
      for (const listener of [...dirtyListeners]) listener(dirty);
    }
    // Even with nothing dirty: a deselected empty marquee still has to take the
    // selection bar with it.
    sync();
  }

  /** Text is set in Color 1. */
  function inkText(): void {
    const { textStyle } = engine.settings;
    const { foreground } = engine.colours;
    if (coloursEqual(textStyle.colour, foreground)) return;
    engine.updateSettings({ textStyle: { ...textStyle, colour: foreground } });
  }

  return {
    engine,
    get revision() {
      return revision;
    },
    get lastShape() {
      return lastShape;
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
        isOptionsOpen = areOptionsDocked || !isOptionsOpen;
      } else {
        let brushSize = settings.brushSize;
        if (sizeBeforeHighlighter !== null) {
          brushSize = sizeBeforeHighlighter;
          sizeBeforeHighlighter = null;
        }
        const floor = sizeRange(tool).min;
        if (!hasChosenSize) {
          ({ brushSize } = startingSizes(tool, picture));
        } else if (brushSize < floor) {
          sizeBeforeHighlighter = brushSize;
          brushSize = floor;
        }
        engine.updateSettings({ tool, brushSize });
        // Docked options that were closed by hand stay closed.
        isOptionsOpen ||= !areOptionsDocked;
      }
      sync();
    },
    updateSettings(patch) {
      // A size picked by hand is the size wanted, also after the highlighter.
      if (patch.brushSize !== undefined) {
        sizeBeforeHighlighter = null;
        hasChosenSize = true;
      }
      if (patch.spraySize !== undefined) hasChosenSpraySize = true;
      if (patch.shapeKind && patch.shapeKind !== 'arrow') lastShape = patch.shapeKind;
      const { pointSize } = engine.settings.textStyle;
      if (patch.textStyle && patch.textStyle.pointSize !== pointSize) hasChosenTextSize = true;
      engine.updateSettings(patch);
      sync();
    },
    showTextStyle(textStyle) {
      engine.updateSettings({ textStyle });
      sync();
    },
    followPicture() {
      const { canvas, settings } = engine;
      picture = { width: canvas.width, height: canvas.height };
      const { brushSize, spraySize, pointSize } = startingSizes(settings.tool, picture);
      engine.updateSettings({
        ...(!hasChosenSize && { brushSize }),
        ...(!hasChosenSpraySize && { spraySize }),
        ...(!hasChosenTextSize && { textStyle: { ...settings.textStyle, pointSize } }),
      });
      sync();
    },
    setColours(colours: ColourPair) {
      engine.colours = colours;
      inkText();
      sync();
    },
    rememberColour(button) {
      const colour = colourForButton(engine.colours, button);
      recentColours = [
        colour,
        ...recentColours.filter((other) => !coloursEqual(other, colour)),
      ].slice(0, RECENT_COLOURS);
      inkText();
      sync();
    },
    forgetRecentColours() {
      recentColours = [];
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
    setOptionsDocked(isDocked) {
      if (isDocked !== areOptionsDocked) isOptionsOpen = isDocked;
      areOptionsDocked = isDocked;
      sync();
    },
    tuckOptions() {
      if (!areOptionsDocked) isOptionsOpen = false;
      sync();
    },
    setPage(next) {
      page = next;
      sync();
    },
    setHistory(names) {
      history = names;
      sync();
    },
    setShowsPixelGrid(isShown) {
      showsPixelGrid = isShown;
      sync();
    },
    setShowsCanvasHandles(isShown) {
      showsCanvasHandles = isShown;
      sync();
    },
    setRailEdge(edge) {
      railEdge = edge;
      sync();
    },
    markSaved() {
      isUnsaved = false;
      isExported = false;
      sync();
    },
    markExported() {
      isExported = true;
      sync();
    },
  };
}
