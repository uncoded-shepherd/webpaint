import type { PaintColour } from '../colour/paintColour.ts';
import { colourFromPixel, colourToPixel } from '../colour/paintColour.ts';
import type { ColourPair, PointerButton } from '../colour/palette.ts';
import { DEFAULT_COLOURS, colourForButton, erasureColour } from '../colour/palette.ts';
import { notBuilt } from '../notBuilt.ts';
import type { Bitmap } from '../pixels/bitmap.ts';
import type { Brush } from '../pixels/brush.ts';
import type {
  DirtyRect,
  PixelPoint,
  PixelRect,
  PixelSize,
  RectHandle,
} from '../pixels/geometry.ts';
import { EMPTY_RECT, asDirty, unionDirty, unionRects } from '../pixels/geometry.ts';
import { clampInt } from '../pixels/numbers.ts';
import {
  catmullRom,
  floodFill,
  spray,
  sprayLine,
  stamp,
  strokeLine,
  strokeSegmentSmooth,
} from '../pixels/raster.ts';
import type { Rgba8 } from '../pixels/rgba.ts';
import {
  alphaOf,
  blueOf,
  greenOf,
  premultiply,
  redOf,
  rgba8,
  unpremultiply,
} from '../pixels/rgba.ts';
import { SprayRandom } from '../pixels/sprayRandom.ts';
import type { TextObject, TextRasterizer, TextStyle } from '../text/textModel.ts';
import { isValidTextObject } from '../text/textModel.ts';
import { EMPTY_PATCH, editDirtyRect } from '../undo/rectPatch.ts';
import { UndoStack } from '../undo/undoStack.ts';
import type { FloatingSelection } from './floatingSelection.ts';
import type { Selection } from './selectionMask.ts';
import { mapSelection } from './selectionMask.ts';
import { TOOL_INFO } from './toolKind.ts';
import type { ToolSettings } from './toolSettings.ts';
import { DEFAULT_TOOL_SETTINGS, brushOf, isSpraying, updateToolSettings } from './toolSettings.ts';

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

/** How a freehand stroke lays down paint. Fixed at the press. */
interface FreehandInk {
  /** The undo name. */
  readonly name: string;
  readonly brush: Brush;
  readonly colour: Rgba8;
  /** `exact` is the pencil: every sample joined by a hard line, no smoothing. */
  readonly style: 'exact' | 'hard' | 'smooth' | 'spray';
  readonly density: number;
}

/** What the pointer is in the middle of. `dirty` is everything painted so far. */
type Gesture =
  | { readonly kind: 'idle' }
  | {
      readonly kind: 'freehand';
      readonly ink: FreehandInk;
      /** The newest samples, at most four, for the curve through them. */
      tail: PixelPoint[];
      dirty: PixelRect;
    };

const IDLE: Gesture = Object.freeze({ kind: 'idle' });

/**
 * Drives one canvas: gestures, rasterisation, selection and undo.
 *
 * Every call that can change something returns the smallest honest dirty rect,
 * or `null` when nothing on screen changed. It knows nothing about the DOM, zoom,
 * scroll, the clipboard or time: a held-still spray is the caller sending the
 * same point again.
 */
export class PaintEngine {
  private live: Bitmap;
  /**
   * The canvas as it was before whatever is being drawn now, equal to it between
   * gestures. It is the "before" of every undo step and what Escape goes back to.
   * Copying only the dirty rect after each step keeps a press on a large canvas
   * from costing a full copy. Made on first use.
   */
  private settled: Bitmap | null = null;
  private gesture: Gesture = IDLE;
  private readonly random = new SprayRandom();
  private marquee: Selection | null = null;
  private objects: readonly TextObject[];
  private sampled: PaintColour | null = null;
  private badgeNumber = 1;
  private cloneFrom: PixelPoint | null = null;
  private cloneShift: PixelPoint | null = null;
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

  /** Takes the bitmap over; it is not copied. */
  constructor(canvas: Bitmap, options: PaintEngineOptions = {}) {
    this.live = canvas;
    this.objects = options.textObjects ?? [];
    this.currentSettings = updateToolSettings(DEFAULT_TOOL_SETTINGS, options.settings ?? {});
    this.colours = options.colours ?? DEFAULT_COLOURS;
    this.undoStack = new UndoStack(options.undoByteBudget ?? null);
    this.textRasterizer = options.textRasterizer ?? null;
  }

  /** Read it, never write it, and never keep it: replacing the canvas replaces it. */
  get canvas(): Bitmap {
    return this.live;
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
    return this.gesture.kind !== 'idle';
  }
  get canUndo(): boolean {
    return this.undoStack.canUndo;
  }
  get canRedo(): boolean {
    return this.undoStack.canRedo;
  }
  get selection(): Selection | null {
    return this.marquee;
  }
  get floating(): FloatingSelection | null {
    return null;
  }
  /** A marquee or floating content. */
  get hasSelection(): boolean {
    return this.marquee !== null || this.floating !== null;
  }
  /** The box a marquee drag is drawing out, unclipped; `null` between drags. */
  get marqueeBox(): PixelRect | null {
    return null;
  }
  /** The outline being traced; empty between lasso drags. */
  get lassoPath(): readonly PixelPoint[] {
    return [];
  }
  /** Size of the region being dragged out, for the status line. */
  get activeRegionSize(): PixelSize | null {
    return null;
  }
  /** Whether a curve waits for its bend or a polygon for its next corner. */
  get hasPendingShape(): boolean {
    return false;
  }
  get pendingPolygonCorners(): number {
    return 0;
  }
  get isMovingContent(): boolean {
    return false;
  }
  get resizingHandle(): RectHandle | null {
    return null;
  }
  /** Where floating content landed last, in the coordinates of the canvas now. */
  get lastPlacedFloatingFrame(): PixelRect | null {
    return null;
  }
  /** The last colour the eyedropper took. */
  get lastSampledColour(): PaintColour | null {
    return this.sampled;
  }

  // Gestures. A press, any number of moves, then exactly one end or cancel.

  beginStroke(
    at: PixelPoint,
    button: PointerButton = 'primary',
    _operation: SelectionOperation = 'replace',
  ): DirtyRect {
    // A press during a gesture means the release was lost, to a dialog or a
    // window switch. Keep that work, and do not join it to the new press.
    let dirty = this.isDrawing ? this.endStroke() : null;

    const { tool } = this.currentSettings;
    dirty = unionDirty(dirty, this.commitFloating());
    switch (tool) {
      case 'eyedropper':
        this.sampleColour(at, button);
        return dirty;
      case 'fill':
        return unionDirty(
          dirty,
          this.commitSingleShot('Fill', (canvas) =>
            floodFill(canvas, at, colourToPixel(colourForButton(this.colours, button)), {
              tolerance: this.currentSettings.fillTolerance,
            }),
          ),
        );
      case 'pencil':
      case 'brush':
      case 'eraser':
        dirty = unionDirty(dirty, this.commitPendingShape());
        return unionDirty(dirty, this.beginFreehand(at, button));
      default:
        return notBuilt(`the ${tool} tool`);
    }
  }
  /** `constrained` is Shift: 45-degree lines, squares, circles, kept proportions. */
  continueStroke(to: PixelPoint, _constrained = false): DirtyRect {
    const { gesture } = this;
    switch (gesture.kind) {
      case 'idle':
        return null;
      case 'freehand': {
        const step = this.continueFreehand(gesture.ink, gesture.tail, to);
        gesture.dirty = unionRects(gesture.dirty, step);
        return asDirty(step);
      }
    }
  }
  /** Leave `at` out when the last move already carried the final point. */
  endStroke(at?: PixelPoint, constrained = false): DirtyRect {
    const dirty = at ? this.continueStroke(at, constrained) : null;
    const { gesture } = this;
    this.gesture = IDLE;
    switch (gesture.kind) {
      case 'idle':
        return dirty;
      case 'freehand': {
        const last = this.finishFreehand(gesture.ink, gesture.tail);
        this.recordEdit(gesture.ink.name, unionRects(gesture.dirty, last));
        return unionDirty(dirty, asDirty(last));
      }
    }
  }
  /** Escape: puts everything back as it was, with no undo step. */
  cancelStroke(): DirtyRect {
    const { gesture } = this;
    this.gesture = IDLE;
    switch (gesture.kind) {
      case 'idle':
        return null;
      case 'freehand':
        this.live.restoreFrom(this.before, gesture.dirty);
        return asDirty(gesture.dirty);
    }
  }
  /** Sample without switching tools. Never an undo step. */
  sampleColour(at: PixelPoint, button: PointerButton = 'primary'): PaintColour | null {
    const source = this.objects.length > 0 ? this.renderedCanvas() : this.live;
    const pixel = source.pixelAt(at.x, at.y);
    if (pixel === undefined) return null;
    const colour = colourFromPixel(pixel);
    this.sampled = colour;
    this.colours =
      button === 'primary'
        ? { ...this.colours, foreground: colour }
        : { ...this.colours, background: colour };
    return colour;
  }
  /** The point after the alignment grid, when it is on. */
  snapped(_point: PixelPoint): PixelPoint {
    return notBuilt('snapped');
  }

  // Shapes that take more than one drag.

  /** Land a pending curve or polygon as one undo step. Safe to call at any time. */
  commitPendingShape(): DirtyRect {
    return null;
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
    return this.badgeNumber;
  }
  /** 1 to 99. */
  setNextBadgeNumber(number: number): void {
    this.badgeNumber = clampInt(number, 1, 99);
  }

  // Clone source.

  get cloneSource(): PixelPoint | null {
    return this.cloneFrom;
  }
  /** Source minus destination, once a stroke has fixed it. */
  get cloneOffset(): PixelPoint | null {
    return this.cloneShift;
  }
  setCloneSource(at: PixelPoint | null): void {
    this.cloneFrom = at;
    this.cloneShift = null;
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
    return null;
  }
  discardFloating(): DirtyRect {
    return null;
  }
  nudgeFloating(_dx: number, _dy: number): DirtyRect {
    return notBuilt('nudgeFloating');
  }
  moveFloating(_to: PixelPoint): DirtyRect {
    return notBuilt('moveFloating');
  }

  // Retained text. The editor draws its own object and leaves it out of the render.

  get textObjects(): readonly TextObject[] {
    return this.objects;
  }
  /** The visible artwork: the canvas with its text drawn on. A new bitmap. */
  renderedCanvas(_excludingTextId?: string): Bitmap {
    return this.objects.length === 0 ? this.live.clone() : notBuilt('drawing text');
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
    this.discardFloating();
    return this.commitSingleShot('Clear image', (canvas) => {
      canvas.fillAll(colourToPixel(this.colours.background));
      return canvas.bounds;
    });
  }
  /** Honours the selection. */
  invertColours(): DirtyRect {
    const region = this.marquee ?? { bounds: this.live.bounds, mask: null };
    return this.commitSingleShot('Invert colors', (canvas) => {
      mapSelection(canvas, region, invertPixel);
      return region.bounds;
    });
  }
  /** Not applied when the edges are one region with the middle. */
  removeBackground(_tolerance = 24): CommandOutcome {
    return notBuilt('removeBackground');
  }
  /** Not applied when there is no uniform border. */
  trimBorders(_tolerance = 6): CommandOutcome {
    return notBuilt('trimBorders');
  }
  /**
   * Take the result of an `image/` operation as one undo step, of any size. The
   * engine takes the bitmap over; it is not copied.
   */
  replaceCanvas(canvas: Bitmap, actionName: string): DirtyRect {
    let dirty = unionDirty(this.endStroke(), this.commitPendingShape());
    const old = this.live;
    const next = canvas === old ? canvas.clone() : canvas;
    if (next.width !== old.width || next.height !== old.height) {
      // These name coordinates that no longer mean what they did.
      this.setCloneSource(null);
      this.marquee = null;
    }
    const covers = unionRects(old.bounds, next.bounds);
    dirty = unionDirty(dirty, covers);
    this.adopt(next);
    this.undoStack.record(
      {
        name: actionName,
        before: EMPTY_PATCH,
        after: EMPTY_PATCH,
        swap: { canvas: old, dirty: covers },
        // The new picture already shows the text, as pixels.
        ...(this.objects.length > 0 && { textBefore: this.objects, textAfter: [] }),
      },
      // The larger side, so shrinking to a thumbnail does not leave a
      // thumbnail's budget for a history that holds the full canvas.
      Math.max(old.byteCount, next.byteCount),
    );
    this.objects = [];
    return dirty;
  }
  /** Open a document: new pixels, new text, no history. */
  reset(canvas: Bitmap, textObjects: readonly TextObject[] = []): DirtyRect {
    const covers = unionRects(this.live.bounds, canvas.bounds);
    this.gesture = IDLE;
    this.marquee = null;
    this.setCloneSource(null);
    this.objects = textObjects.filter(isValidTextObject);
    this.undoStack.removeAll();
    this.adopt(canvas);
    return covers;
  }

  undo(): DirtyRect {
    const dropped = unionDirty(this.cancelStroke(), this.discardFloating());
    const step = this.undoStack.undo(this.live);
    if (!step) return dropped;
    // Undoing a badge hands its number back, so the next one does not skip it.
    if (step.edit.badgeNumber !== undefined) this.badgeNumber = step.edit.badgeNumber;
    if (step.edit.textBefore) this.objects = step.edit.textBefore;
    return unionDirty(dropped, this.afterHistoryStep(step.canvas, editDirtyRect(step.edit)));
  }
  redo(): DirtyRect {
    const dropped = this.cancelStroke();
    const step = this.undoStack.redo(this.live);
    if (!step) return dropped;
    if (step.edit.badgeNumber !== undefined) this.badgeNumber = step.edit.badgeNumber + 1;
    if (step.edit.textAfter) this.objects = step.edit.textAfter;
    return unionDirty(dropped, this.afterHistoryStep(step.canvas, editDirtyRect(step.edit)));
  }

  // Canvas and history.

  /** The canvas from before the drawing in progress. */
  private get before(): Bitmap {
    return (this.settled ??= this.live.clone());
  }

  private adopt(canvas: Bitmap): void {
    this.live = canvas;
    this.settled = null;
  }

  private afterHistoryStep(canvas: Bitmap, dirty: PixelRect): DirtyRect {
    if (canvas !== this.live) this.adopt(canvas);
    else this.settled?.restoreFrom(canvas, dirty);
    return asDirty(dirty);
  }

  /**
   * Make one undo step of what changed inside `dirty` since the last step.
   * Everything that writes to the canvas ends here, or puts the pixels back.
   */
  private recordEdit(name: string, dirty: PixelRect): void {
    const { before } = this;
    const patch = before.extract(dirty);
    if (patch.pixels.length === 0) return;
    this.undoStack.record(
      { name, before: patch, after: this.live.extract(dirty) },
      this.live.byteCount,
    );
    before.restoreFrom(this.live, dirty);
  }

  /** An edit with no drag: draw, then record it. */
  private commitSingleShot(name: string, draw: (canvas: Bitmap) => PixelRect): DirtyRect {
    const landed = unionDirty(this.endStroke(), this.commitPendingShape());
    // Taken before drawing, or it would hold the new pixels.
    void this.before;
    const dirty = draw(this.live);
    this.recordEdit(name, dirty);
    return unionDirty(landed, asDirty(dirty));
  }

  // Freehand.

  private beginFreehand(at: PixelPoint, button: PointerButton): DirtyRect {
    const settings = this.currentSettings;
    const { tool } = settings;
    const brush = brushOf(settings);
    const sprays = isSpraying(settings);
    const colour = tool === 'eraser' ? erasureColour : colourForButton;
    const ink: FreehandInk = {
      name: sprays ? 'Spray' : TOOL_INFO[tool].displayName,
      brush,
      colour: colourToPixel(colour(this.colours, button)),
      style: sprays
        ? 'spray'
        : tool === 'pencil'
          ? 'exact'
          : settings.smoothEdges && brush.shape === 'round'
            ? 'smooth'
            : 'hard',
      density: settings.sprayDensity,
    };
    void this.before;
    const dirty = sprays
      ? spray(this.live, brush, ink.colour, at, ink.density, this.random)
      : stamp(this.live, brush, ink.colour, at);
    this.gesture = { kind: 'freehand', ink, tail: [at], dirty };
    return asDirty(dirty);
  }

  private continueFreehand(ink: FreehandInk, tail: PixelPoint[], to: PixelPoint): PixelRect {
    const last = tail[tail.length - 1]!;
    tail.push(to);
    if (tail.length > 4) tail.shift();
    switch (ink.style) {
      case 'spray':
        // The same point again is not a repeat: holding still builds density.
        return sprayLine(this.live, last, to, ink.brush, ink.colour, ink.density, this.random);
      case 'exact':
        return strokeLine(this.live, last, to, ink.brush, ink.colour);
      default:
        // One gap behind the pointer, so the curve through it has a sample on
        // either side to shape it. Drawing it straight away would lay a chord
        // that the curve then crosses.
        return this.strokeGap(ink, tail);
    }
  }

  /** Draw the gap still open when the button comes up, so the stroke ends where the hand did. */
  private finishFreehand(ink: FreehandInk, tail: PixelPoint[]): PixelRect {
    if (ink.style === 'spray' || ink.style === 'exact' || tail.length < 2) return EMPTY_RECT;
    return this.strokeGap(ink, [...tail, tail[tail.length - 1]!]);
  }

  /** Draw the last gap that has a sample after it. */
  private strokeGap({ brush, colour, style }: FreehandInk, tail: readonly PixelPoint[]): PixelRect {
    const n = tail.length;
    if (n < 3) return EMPTY_RECT;
    const from = tail[n - 3]!;
    let previous = from;
    let dirty = EMPTY_RECT;
    for (const next of catmullRom(tail[n - 4] ?? from, from, tail[n - 2]!, tail[n - 1]!)) {
      dirty = unionRects(
        dirty,
        style === 'smooth'
          ? strokeSegmentSmooth(this.live, previous, next, brush.size, colour)
          : strokeLine(this.live, previous, next, brush, colour),
      );
      previous = next;
    }
    return dirty;
  }
}

/** Invert the colour and keep the alpha. */
function invertPixel(pixel: Rgba8): Rgba8 {
  const straight = unpremultiply(pixel);
  return premultiply(
    rgba8(
      255 - redOf(straight),
      255 - greenOf(straight),
      255 - blueOf(straight),
      alphaOf(straight),
    ),
  );
}
