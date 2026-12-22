import type { PaintColour } from '../colour/paintColour.ts';
import type { ColourPair, PointerButton } from '../colour/palette.ts';
import { DEFAULT_COLOURS } from '../colour/palette.ts';
import { notBuilt } from '../notBuilt.ts';
import type { Bitmap } from '../pixels/bitmap.ts';
import type {
  DirtyRect,
  PixelPoint,
  PixelRect,
  PixelSize,
  RectHandle,
} from '../pixels/geometry.ts';
import type { TextObject, TextRasterizer, TextStyle } from '../text/textModel.ts';
import { UndoStack } from '../undo/undoStack.ts';
import type { FloatingSelection } from './floatingSelection.ts';
import type { Selection } from './selectionMask.ts';
import type { ToolSettings } from './toolSettings.ts';
import { DEFAULT_TOOL_SETTINGS, updateToolSettings } from './toolSettings.ts';

/** What a new marquee does to the one already there. */
export type SelectionOperation = 'replace' | 'add' | 'subtract';

/**
 * The result of a command that can decline. `dirty` can be set on a refusal too:
 * a pending shape or floating content lands before the command looks.
 */
export interface CommandOutcome {
  readonly applied: boolean;
  readonly dirty: DirtyRect;
}

export interface PaintEngineOptions {
  readonly settings?: Partial<ToolSettings>;
  readonly colours?: ColourPair;
  readonly textObjects?: readonly TextObject[];
  /** Pins the undo budget in bytes. Left out, it follows the canvas size. */
  readonly undoByteBudget?: number;
  /** Without one, text and badge numerals are kept but not drawn. */
  readonly textRasterizer?: TextRasterizer;
}

/**
 * Drives one canvas: gestures, rasterisation, selection and undo.
 *
 * Every call that can change something returns the smallest honest dirty rect,
 * or `null` when nothing on screen changed. It knows nothing about the DOM, zoom,
 * scroll, the clipboard or time: a held-still spray is the caller sending the
 * same point again.
 */
export class PaintEngine {
  /** Read it, never write it, and never keep it: a size change replaces it. */
  readonly canvas: Bitmap;
  readonly undoStack: UndoStack;
  textRasterizer: TextRasterizer | null;
  colours: ColourPair;
  /**
   * How close, in canvas pixels, a press must be to grab a resize handle. The
   * view sets it from the zoom, so the target keeps its size on screen.
   */
  handleTolerance = 5;
  /** Whether a paste that hangs over the edge grows the canvas when it lands. */
  growsToFitFloating = true;

  private currentSettings: ToolSettings;

  constructor(canvas: Bitmap, options: PaintEngineOptions = {}) {
    this.canvas = canvas;
    this.currentSettings = updateToolSettings(DEFAULT_TOOL_SETTINGS, options.settings ?? {});
    this.colours = options.colours ?? DEFAULT_COLOURS;
    this.undoStack = new UndoStack(options.undoByteBudget ?? null);
    this.textRasterizer = options.textRasterizer ?? null;
  }

  get settings(): ToolSettings {
    return this.currentSettings;
  }
  /** The only way to change a setting; every clamp is applied. */
  updateSettings(patch: Partial<ToolSettings>): void {
    this.currentSettings = updateToolSettings(this.currentSettings, patch);
  }

  // State the view reads.

  get isDrawing(): boolean {
    return notBuilt('isDrawing');
  }
  get canUndo(): boolean {
    return this.undoStack.canUndo;
  }
  get canRedo(): boolean {
    return this.undoStack.canRedo;
  }
  get selection(): Selection | null {
    return notBuilt('selection');
  }
  get floating(): FloatingSelection | null {
    return notBuilt('floating');
  }
  /** A marquee or floating content. */
  get hasSelection(): boolean {
    return notBuilt('hasSelection');
  }
  /** The box a marquee drag is drawing out, unclipped; `null` between drags. */
  get marqueeBox(): PixelRect | null {
    return notBuilt('marqueeBox');
  }
  /** The outline being traced; empty between lasso drags. */
  get lassoPath(): readonly PixelPoint[] {
    return notBuilt('lassoPath');
  }
  /** Size of the region being dragged out, for the status line. */
  get activeRegionSize(): PixelSize | null {
    return notBuilt('activeRegionSize');
  }
  /** Whether a curve waits for its bend or a polygon for its next corner. */
  get hasPendingShape(): boolean {
    return notBuilt('hasPendingShape');
  }
  get pendingPolygonCorners(): number {
    return notBuilt('pendingPolygonCorners');
  }
  get isMovingContent(): boolean {
    return notBuilt('isMovingContent');
  }
  get resizingHandle(): RectHandle | null {
    return notBuilt('resizingHandle');
  }
  /** Where floating content landed last, in the coordinates of the canvas now. */
  get lastPlacedFloatingFrame(): PixelRect | null {
    return notBuilt('lastPlacedFloatingFrame');
  }
  /** The last colour the eyedropper took. */
  get lastSampledColour(): PaintColour | null {
    return notBuilt('lastSampledColour');
  }

  // Gestures. A press, any number of moves, then exactly one end or cancel.

  beginStroke(
    _at: PixelPoint,
    _button: PointerButton = 'primary',
    _operation: SelectionOperation = 'replace',
  ): DirtyRect {
    return notBuilt('beginStroke');
  }
  /** `constrained` is Shift: 45-degree lines, squares, circles, kept proportions. */
  continueStroke(_to: PixelPoint, _constrained = false): DirtyRect {
    return notBuilt('continueStroke');
  }
  /** Leave `at` out when the last move already carried the final point. */
  endStroke(_at?: PixelPoint, _constrained = false): DirtyRect {
    return notBuilt('endStroke');
  }
  /** Escape: puts everything back as it was, with no undo step. */
  cancelStroke(): DirtyRect {
    return notBuilt('cancelStroke');
  }
  /** Sample without switching tools. Never an undo step. */
  sampleColour(_at: PixelPoint, _button: PointerButton = 'primary'): PaintColour | null {
    return notBuilt('sampleColour');
  }
  /** The point after the alignment grid, when it is on. */
  snapped(_point: PixelPoint): PixelPoint {
    return notBuilt('snapped');
  }

  // Shapes that take more than one drag.

  /** Land a pending curve or polygon as one undo step. Safe to call at any time. */
  commitPendingShape(): DirtyRect {
    return notBuilt('commitPendingShape');
  }
  /** Close the polygon. Fewer than 3 corners leaves nothing behind. */
  closePolygon(): DirtyRect {
    return notBuilt('closePolygon');
  }
  /** Rubber-band the next polygon side to the pointer. */
  previewPolygon(_to: PixelPoint): DirtyRect {
    return notBuilt('previewPolygon');
  }

  // Step badges.

  get nextBadgeNumber(): number {
    return notBuilt('nextBadgeNumber');
  }
  /** 1 to 99. */
  setNextBadgeNumber(_number: number): void {
    notBuilt('setNextBadgeNumber');
  }

  // Clone source.

  get cloneSource(): PixelPoint | null {
    return notBuilt('cloneSource');
  }
  /** Source minus destination, once a stroke has fixed it. */
  get cloneOffset(): PixelPoint | null {
    return notBuilt('cloneOffset');
  }
  setCloneSource(_at: PixelPoint | null): void {
    notBuilt('setCloneSource');
  }

  // Selection.

  selectAll(): DirtyRect {
    return notBuilt('selectAll');
  }
  deselect(): DirtyRect {
    return notBuilt('deselect');
  }
  invertSelection(): DirtyRect {
    return notBuilt('invertSelection');
  }
  selectInstantAlpha(_at: PixelPoint, _operation: SelectionOperation = 'replace'): DirtyRect {
    return notBuilt('selectInstantAlpha');
  }
  /** A copy of what is selected or floating, for the clipboard. Changes nothing. */
  selectedContent(): Bitmap | null {
    return notBuilt('selectedContent');
  }
  /** Lift the selection off the canvas and float it, backfilling with Colour 2. */
  cutSelection(): DirtyRect {
    return notBuilt('cutSelection');
  }
  deleteSelection(): DirtyRect {
    return notBuilt('deleteSelection');
  }
  makeSelectionTransparent(): DirtyRect {
    return notBuilt('makeSelectionTransparent');
  }
  /** To the mask, not just the box. Not applied when there is nothing to crop to. */
  cropToSelection(): CommandOutcome {
    return notBuilt('cropToSelection');
  }

  // Floating content.

  /** Float a picture: at the selection's origin, or centred, or centred on a point (a drop). */
  paste(_bitmap: Bitmap, _options?: { readonly centredOn?: PixelPoint }): DirtyRect {
    return notBuilt('paste');
  }
  /** Float a signature: shrunk to a share of the canvas, inset from the lower right. */
  stamp(_bitmap: Bitmap, _coveringAtMost = 0.4): DirtyRect {
    return notBuilt('stamp');
  }
  commitFloating(): DirtyRect {
    return notBuilt('commitFloating');
  }
  discardFloating(): DirtyRect {
    return notBuilt('discardFloating');
  }
  nudgeFloating(_dx: number, _dy: number): DirtyRect {
    return notBuilt('nudgeFloating');
  }
  moveFloating(_to: PixelPoint): DirtyRect {
    return notBuilt('moveFloating');
  }

  // Retained text. The editor draws its own object and leaves it out of the render.

  get textObjects(): readonly TextObject[] {
    return notBuilt('textObjects');
  }
  /** The visible artwork: the canvas with its text drawn on. A new bitmap. */
  renderedCanvas(_excludingTextId?: string): Bitmap {
    return notBuilt('renderedCanvas');
  }
  /**
   * Insert or replace one object. Pass `registerUndo: false` for each live
   * keystroke, then `recordTextEdit` once when the session ends.
   */
  upsertTextObject(_object: TextObject, _registerUndo = true): DirtyRect {
    return notBuilt('upsertTextObject');
  }
  removeTextObject(_id: string, _registerUndo = true): DirtyRect {
    return notBuilt('removeTextObject');
  }
  /** Escape from a session: put its starting objects back, with no undo step. */
  restoreTextObjects(_objects: readonly TextObject[]): DirtyRect {
    return notBuilt('restoreTextObjects');
  }
  recordTextEdit(_before: readonly TextObject[], _name = 'Text'): DirtyRect {
    return notBuilt('recordTextEdit');
  }
  /** Draw text straight into the pixels, as one undo step. */
  drawText(_text: string, _rect: PixelRect, _style: TextStyle): DirtyRect {
    return notBuilt('drawText');
  }

  // Whole-image commands.

  clearCanvas(): DirtyRect {
    return notBuilt('clearCanvas');
  }
  /** Honours the selection. */
  invertColours(): DirtyRect {
    return notBuilt('invertColours');
  }
  /** Not applied when the edges are one region with the middle. */
  removeBackground(_tolerance = 24): CommandOutcome {
    return notBuilt('removeBackground');
  }
  /** Not applied when there is no uniform border. */
  trimBorders(_tolerance = 6): CommandOutcome {
    return notBuilt('trimBorders');
  }
  /** Take the result of an `image/` operation as one undo step, of any size. */
  replaceCanvas(_with: Bitmap, _actionName: string): DirtyRect {
    return notBuilt('replaceCanvas');
  }
  /** Open a document: new pixels, new text, no history. */
  reset(_to: Bitmap, _textObjects: readonly TextObject[] = []): DirtyRect {
    return notBuilt('reset');
  }

  undo(): DirtyRect {
    return notBuilt('undo');
  }
  redo(): DirtyRect {
    return notBuilt('redo');
  }
}
