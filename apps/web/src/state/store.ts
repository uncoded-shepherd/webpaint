import type {
  ColourPair,
  DirtyRect,
  PaintColour,
  PaintEngine,
  Palette,
  PixelRect,
  PixelSize,
  PointerButton,
  TextStyle,
  SettingsPatch,
  ShapeKind,
  ToolKind,
  ToolSettings,
} from '@app/engine';

export type RailEdge = 'left' | 'bottom';

/** The page of a document opened from a PDF. */
export interface PageInfo {
  readonly index: number;
  readonly count: number;
}

export interface HistoryNames {
  readonly undoName: string | null;
  readonly redoName: string | null;
}

/**
 * What the chrome renders from. Immutable: a new object only when a field
 * really changed, so a stroke in progress, which changes none of them,
 * re-renders nothing. Pointer position, zoom and the revision are NOT here.
 */
export interface AppState {
  readonly settings: ToolSettings;
  readonly colours: ColourPair;
  readonly palette: Palette;
  /** Colors taken from the picture or mixed by hand, newest first. */
  readonly recentColours: readonly PaintColour[];
  readonly canvasSize: PixelSize;
  readonly undoName: string | null;
  readonly redoName: string | null;
  /** A marquee or floating content. */
  readonly hasSelection: boolean;
  readonly hasFloating: boolean;
  readonly hasPendingShape: boolean;
  /** Parts of the page Remove background did not reach, and asks about. */
  readonly closedAreas: number;
  readonly nextBadgeNumber: number;
  readonly hasCloneSource: boolean;
  readonly isEditingText: boolean;
  /** There is text that can still be edited. */
  readonly hasText: boolean;
  /** The active tool's options panel. */
  readonly isOptionsOpen: boolean;
  /** Without an extension. */
  readonly documentName: string;
  /** Changed since the last download. */
  readonly isUnsaved: boolean;
  /** A copy went out that does not keep everything, and nothing has changed since. */
  readonly isExported: boolean;
  readonly page: PageInfo | null;
  /** Lines between pixels, once they are big enough. Not the snap grid. */
  readonly showsPixelGrid: boolean;
  /** The squares beside the picture that change the canvas size. */
  readonly showsCanvasHandles: boolean;
  readonly railEdge: RailEdge;
}

/** What the next visit starts with. */
export interface Preferences {
  readonly showsPixelGrid: boolean;
  readonly showsCanvasHandles: boolean;
  readonly railEdge: RailEdge;
  readonly recentColours: readonly PaintColour[];
}

export type DirtyListener = (dirty: PixelRect) => void;

/**
 * A tiny observable over the engine. Pixel changes go to `onDirty` (the
 * renderer); everything the chrome shows goes through `subscribe`/`getState`,
 * made for `useSyncExternalStore`.
 *
 * The rule for callers: every engine call that can change something is followed
 * by exactly one note. `store.noteChange(engine.continueStroke(p))`.
 */
export interface EditorStore {
  readonly engine: PaintEngine;
  /** Grows on every pixel change. Read it, do not render from it. */
  readonly revision: number;

  getState(): AppState;
  subscribe(listener: () => void): () => void;
  onDirty(listener: DirtyListener): () => void;

  /** The artwork may have changed: repaint `dirty` and mark the document unsaved. */
  noteChange(dirty: DirtyRect): void;
  /** Only the view changed (a marquee, a highlight): repaint, nothing to save. */
  noteVisualChange(dirty: DirtyRect): void;

  /** Arm a tool; pressing the armed one again toggles its options. */
  selectTool(tool: ToolKind): void;
  updateSettings(patch: SettingsPatch): void;
  /** What Shapes draws when it is armed: the last one that was not the arrow, which has its own button. */
  readonly lastShape: ShapeKind;
  /** The style at the caret, for the controls. Nobody chose its size for what comes next. */
  showTextStyle(style: TextStyle): void;
  /** Another picture is in: sizes that were not chosen by hand start at what suits it. */
  followPicture(): void;
  setColours(colours: ColourPair): void;
  /** Put the color of a button, just sampled or mixed, on top of the recent ones. */
  rememberColour(button: PointerButton): void;
  /** Empty the list of recent colors, here and for the next visit. */
  forgetRecentColours(): void;
  setPalette(palette: Palette): void;
  setEditingText(isEditing: boolean): void;
  setDocumentName(name: string): void;
  setOptionsOpen(isOpen: boolean): void;
  /** Wide windows have room for the options next to the canvas, narrow ones lay them over it. */
  setOptionsDocked(isDocked: boolean): void;
  /** Out of the way of the picture, where they lie over it. */
  tuckOptions(): void;
  setPage(page: PageInfo | null): void;
  /** What Undo and Redo would do, when that is more than the history of the page in. */
  setHistory(names: (() => HistoryNames) | null): void;
  setShowsPixelGrid(isShown: boolean): void;
  setShowsCanvasHandles(isShown: boolean): void;
  setRailEdge(edge: RailEdge): void;
  /** Call after a download went out. */
  markSaved(): void;
  /** Call after a copy that does not keep everything went out. The document stays unsaved. */
  markExported(): void;
}
