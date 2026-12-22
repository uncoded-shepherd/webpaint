import type { PaintColour } from '../colour/paintColour.ts';
import {
  COLOUR_BLACK,
  COLOUR_WHITE,
  colourFromPixel,
  colourToPixel,
  prefersDarkContrast,
} from '../colour/paintColour.ts';
import type { ColourPair, PointerButton } from '../colour/palette.ts';
import { DEFAULT_COLOURS, colourForButton, erasureColour } from '../colour/palette.ts';
import { pixelate } from '../image/pixelate.ts';
import { spotlight, spotlightArea } from '../image/spotlight.ts';
import { notBuilt } from '../notBuilt.ts';
import type { Bitmap } from '../pixels/bitmap.ts';
import { Brush } from '../pixels/brush.ts';
import type {
  DirtyRect,
  PixelPoint,
  PixelRect,
  PixelSize,
  RectHandle,
} from '../pixels/geometry.ts';
import {
  EMPTY_RECT,
  asDirty,
  insetRect,
  intersectRects,
  isEmptyRect,
  isNear,
  point,
  pointsEqual,
  rectFromCorners,
  rectsEqual,
  unionDirty,
  unionRects,
} from '../pixels/geometry.ts';
import { clampInt } from '../pixels/numbers.ts';
import {
  catmullRom,
  fillEllipse,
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
import { LiftedText, drawTextObjects, textBounds } from '../text/retainedText.ts';
import { DEFAULT_TEXT_STYLE, isValidTextObject, textObjectsEqual } from '../text/textModel.ts';
import type { PixelEdit } from '../undo/rectPatch.ts';
import { EMPTY_PATCH, editDirtyRect } from '../undo/rectPatch.ts';
import { UndoStack } from '../undo/undoStack.ts';
import type { Recomposite } from './coverageStroke.ts';
import { CoverageStroke, cloneInk, highlighterInk, softenInk } from './coverageStroke.ts';
import { constrainDrag, lockAxis, snapDragEnd, snapToGrid } from './dragRules.ts';
import type { FloatingSelection } from './floatingSelection.ts';
import type { Selection } from './selectionMask.ts';
import { mapSelection } from './selectionMask.ts';
import type { ShapeInk } from './shapes.ts';
import { drawBend, drawPolygon, drawShape } from './shapes.ts';
import { SHAPE_NAMES, TOOL_INFO, drawsOutline, isClosedShape } from './toolKind.ts';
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
    }
  | {
      /** Highlighter, clone and soften. */
      readonly kind: 'coverage';
      readonly name: string;
      readonly stroke: CoverageStroke;
      /** Where Shift holds the stroke straight through; `null` where it means nothing. */
      readonly axis: PixelPoint | null;
      dirty: PixelRect;
    }
  | {
      /** A box dragged out and redrawn on every move: shapes and pixelate. */
      readonly kind: 'shape';
      readonly name: string;
      readonly isLine: boolean;
      readonly draw: (canvas: Bitmap, from: PixelPoint, to: PixelPoint) => PixelRect;
      /** Set when the drag is only the first step of a curve. */
      readonly chord: ShapeInk | null;
      readonly origin: PixelPoint;
      end: PixelPoint;
      dirty: PixelRect;
    }
  | {
      readonly kind: 'spotlight';
      readonly dim: number;
      readonly origin: PixelPoint;
      /** The part left lit now; empty while nothing is dimmed. */
      lit: PixelRect;
    }
  | (PendingCurve & { readonly kind: 'bend' });

/** A chord waiting for its bend. */
interface PendingCurve {
  readonly ink: ShapeInk;
  readonly a: PixelPoint;
  readonly b: PixelPoint;
  dirty: PixelRect;
}

/** Corners waiting for the next one. */
interface PendingPolygon {
  readonly ink: ShapeInk;
  readonly points: readonly PixelPoint[];
  dirty: PixelRect;
}

const IDLE: Gesture = Object.freeze({ kind: 'idle' });

/** How far the marching ants reach outside the box they run round. */
const ANTS_REACH = 2;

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
  /** Already on the canvas, but not in the history. At most one of the two is set. */
  private pendingCurve: PendingCurve | null = null;
  private pendingPolygon: PendingPolygon | null = null;
  private objects: readonly TextObject[];
  /** The text while it is pixels: from `beginPixels` to `recordEdit` or Escape. */
  private lifted: LiftedText | null = null;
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
    return this.pendingCurve !== null || this.pendingPolygon !== null;
  }
  get pendingPolygonCorners(): number {
    return this.pendingPolygon?.points.length ?? 0;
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
      case 'highlighter':
      case 'clone':
        dirty = unionDirty(dirty, this.commitPendingShape());
        return unionDirty(dirty, this.beginCoverage(tool, at, button));
      case 'shape':
        return unionDirty(dirty, this.beginShape(at, button));
      case 'badge':
        return unionDirty(dirty, this.dropBadge(at, button));
      case 'pixelate':
      case 'spotlight':
        dirty = unionDirty(dirty, this.commitPendingShape());
        return unionDirty(dirty, this.beginEffect(tool, at));
      case 'text':
        return unionDirty(dirty, this.commitPendingShape());
      default:
        return notBuilt(`the ${tool} tool`);
    }
  }
  /** `constrained` is Shift: 45-degree lines, squares, circles, kept proportions. */
  continueStroke(to: PixelPoint, constrained = false): DirtyRect {
    const { gesture } = this;
    switch (gesture.kind) {
      case 'idle':
        return null;
      case 'freehand': {
        const step = this.continueFreehand(gesture.ink, gesture.tail, to);
        gesture.dirty = unionRects(gesture.dirty, step);
        return asDirty(step);
      }
      case 'coverage': {
        const step = gesture.stroke.to(
          constrained && gesture.axis ? lockAxis(gesture.axis, to) : to,
        );
        gesture.dirty = unionRects(gesture.dirty, step);
        return asDirty(step);
      }
      case 'shape': {
        gesture.end = this.dragEnd(gesture.origin, to, constrained, gesture.isLine);
        return this.redraw(gesture, (canvas) => gesture.draw(canvas, gesture.origin, gesture.end));
      }
      case 'spotlight': {
        const end = this.dragEnd(gesture.origin, to, constrained, false);
        return this.moveSpotlight(gesture, rectFromCorners(gesture.origin, end));
      }
      case 'bend':
        return this.redraw(gesture, (canvas) =>
          drawBend(canvas, gesture.ink, gesture.a, to, gesture.b),
        );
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
      case 'shape':
        if (gesture.chord && !isEmptyRect(gesture.dirty)) {
          const { chord: ink, origin: a, end: b } = gesture;
          this.pendingCurve = { ink, a, b, dirty: gesture.dirty };
          return dirty;
        }
        this.recordEdit(gesture.name, gesture.dirty);
        return dirty;
      case 'coverage':
        this.recordEdit(gesture.name, gesture.dirty);
        return dirty;
      case 'bend':
        this.recordEdit(SHAPE_NAMES.curve, gesture.dirty);
        return dirty;
      case 'spotlight':
        this.recordEdit(
          TOOL_INFO.spotlight.displayName,
          isEmptyRect(gesture.lit) ? EMPTY_RECT : this.live.bounds,
        );
        return dirty;
    }
  }
  /** Escape: puts everything back as it was, with no undo step. */
  cancelStroke(): DirtyRect {
    const { gesture, pendingCurve, pendingPolygon } = this;
    this.gesture = IDLE;
    this.pendingCurve = null;
    this.pendingPolygon = null;
    const drawn =
      gesture.kind === 'idle'
        ? ((pendingCurve ?? pendingPolygon)?.dirty ?? EMPTY_RECT)
        : gesture.kind !== 'spotlight'
          ? gesture.dirty
          : isEmptyRect(gesture.lit)
            ? EMPTY_RECT
            : this.live.bounds;
    const dirty = this.rollBack(drawn);
    this.putTextBack();
    return dirty;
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
  snapped(at: PixelPoint): PixelPoint {
    return snapToGrid(at, this.currentSettings.snapGrid, this.live);
  }

  // Shapes that take more than one drag.

  /** Land a pending curve or polygon as one undo step. Safe to call at any time. */
  commitPendingShape(): DirtyRect {
    const curve = this.pendingCurve;
    if (curve) {
      this.pendingCurve = null;
      this.recordEdit(SHAPE_NAMES.curve, curve.dirty);
      return asDirty(curve.dirty);
    }
    return this.closePolygon();
  }
  /** Close the polygon. Fewer than 3 corners leaves nothing behind. */
  closePolygon(): DirtyRect {
    const polygon = this.pendingPolygon;
    if (!polygon) return null;
    this.pendingPolygon = null;
    // Without the side that was following the pointer: that is not a corner.
    const corners = polygon.points.length > 2 ? polygon.points : [];
    const dirty = this.redraw(polygon, (canvas) => drawPolygon(canvas, polygon.ink, corners));
    this.recordEdit(SHAPE_NAMES.polygon, polygon.dirty);
    return dirty;
  }
  /** Rubber-band the next polygon side to the pointer. */
  previewPolygon(to: PixelPoint): DirtyRect {
    const polygon = this.pendingPolygon;
    if (!polygon) return null;
    const { ink, points } = polygon;
    const path = pointsEqual(points.at(-1)!, to) ? points : [...points, to];
    return this.redraw(polygon, (canvas) => drawPolygon(canvas, ink, path));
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
  renderedCanvas(excludingTextId?: string): Bitmap {
    const picture = this.live.clone();
    if (this.textRasterizer && this.objects.length > 0) {
      const shown = this.objects.filter(({ id }) => id !== excludingTextId);
      drawTextObjects(picture, shown, this.textRasterizer);
    }
    return picture;
  }
  /**
   * Insert or replace one object; an invalid one changes nothing. Pass
   * `registerUndo: false` for each live keystroke, then `recordTextEdit` once when
   * the session ends.
   */
  upsertTextObject(object: TextObject, registerUndo = true): DirtyRect {
    // A pending shape holds the text as pixels: landing it afterwards would put
    // the old boxes back over this one.
    const landed = this.landPending();
    if (!isValidTextObject(object)) return landed;
    const before = this.objects;
    const index = before.findIndex(({ id }) => id === object.id);
    const next = index < 0 ? [...before, object] : before.with(index, object);
    if (textObjectsEqual(before, next)) return landed;
    return unionDirty(landed, this.setTextObjects(next, registerUndo));
  }
  removeTextObject(id: string, registerUndo = true): DirtyRect {
    const landed = this.landPending();
    const next = this.objects.filter((object) => object.id !== id);
    if (next.length === this.objects.length) return landed;
    return unionDirty(landed, this.setTextObjects(next, registerUndo));
  }
  /** Escape from a session: put its starting objects back, with no undo step. */
  restoreTextObjects(objects: readonly TextObject[]): DirtyRect {
    const landed = this.landPending();
    if (textObjectsEqual(this.objects, objects)) return landed;
    return unionDirty(landed, this.setTextObjects(objects, false));
  }
  /** Make one undo step of a session, from the objects it started with. */
  recordTextEdit(before: readonly TextObject[], name = 'Text'): DirtyRect {
    const landed = this.landPending();
    if (textObjectsEqual(before, this.objects)) return landed;
    return unionDirty(landed, this.recordText(before, name));
  }
  /** Draw text straight into the pixels, as one undo step. */
  drawText(text: string, rect: PixelRect, style: TextStyle): DirtyRect {
    const object = { id: 'drawn', frame: rect, runs: [{ text, style }] };
    const rasterizer = this.textRasterizer;
    if (!rasterizer || !isValidTextObject(object)) return null;
    return this.commitSingleShot('Text', (canvas) => {
      drawTextObjects(canvas, [object], rasterizer);
      return intersectRects(rect, canvas.bounds);
    });
  }

  private landPending(): DirtyRect {
    return unionDirty(this.endStroke(), this.commitPendingShape());
  }

  private setTextObjects(next: readonly TextObject[], registerUndo: boolean): DirtyRect {
    const before = this.objects;
    this.objects = next;
    return registerUndo ? this.recordText(before, 'Text') : this.textDirty(before);
  }

  private recordText(before: readonly TextObject[], name: string): DirtyRect {
    const dirty = this.textDirty(before);
    const texts = { textBefore: before, textAfter: this.objects };
    this.undoStack.record(
      {
        name,
        before: EMPTY_PATCH,
        after: EMPTY_PATCH,
        ...texts,
        textDirtyRect: dirty ?? EMPTY_RECT,
      },
      this.live.byteCount,
    );
    return dirty;
  }

  /** The boxes that are not the same on both sides, as far as they show. */
  private textDirty(before: readonly TextObject[]): DirtyRect {
    const changed = [
      ...before.filter((object, i) => !isSameObject(object, this.objects[i])),
      ...this.objects.filter((object, i) => !isSameObject(object, before[i])),
    ];
    return asDirty(intersectRects(textBounds(changed), this.live.bounds));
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
    this.pendingCurve = null;
    this.pendingPolygon = null;
    this.lifted = null;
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

  /**
   * Call before the first pixel of an edit. It fixes what the edit goes back to
   * and turns the text into pixels, so that the edit works on what is seen.
   * `recordEdit` or `cancelStroke` ends it.
   */
  private beginPixels(): void {
    const { before } = this;
    if (this.lifted || this.objects.length === 0 || !this.textRasterizer) return;
    this.lifted = new LiftedText(this.objects, this.live, before, this.textRasterizer);
    this.objects = [];
  }

  /** Make the text editable again after an edit that left nothing behind. */
  private putTextBack(): void {
    if (!this.lifted) return;
    this.lifted.putBack();
    this.objects = this.lifted.objects;
    this.lifted = null;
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
   * Text the edit drew on becomes part of the picture; the rest stays editable.
   */
  private recordEdit(name: string, dirty: PixelRect, extra: Partial<PixelEdit> = {}): void {
    const { before, live, lifted } = this;
    let rect = intersectRects(dirty, live.bounds);
    if (isEmptyRect(rect)) {
      this.putTextBack();
      return;
    }
    if (lifted) {
      const { retained, dirty: covered } = lifted.settle(rect);
      this.lifted = null;
      this.objects = retained;
      if (retained.length < lifted.objects.length) {
        rect = intersectRects(covered, live.bounds);
        extra = { ...extra, textBefore: lifted.objects, textAfter: retained };
      }
    }
    if (rectsEqual(rect, live.bounds)) {
      // Hand over the old canvas: two patches would hold twice the memory, and
      // on the largest canvas one such step would fill the whole history.
      const swap = { canvas: before, dirty: rect };
      this.undoStack.record(
        { ...extra, name, before: EMPTY_PATCH, after: EMPTY_PATCH, swap },
        live.byteCount,
      );
      this.settled = null;
      return;
    }
    this.undoStack.record(
      { ...extra, name, before: before.extract(rect), after: live.extract(rect) },
      live.byteCount,
    );
    before.restoreFrom(live, rect);
  }

  /** Put back what was there before the drawing in progress. */
  private rollBack(dirty: PixelRect): DirtyRect {
    if (!isEmptyRect(dirty)) this.live.restoreFrom(this.before, dirty);
    return asDirty(dirty);
  }

  /** Replace the last preview with a new one. */
  private redraw(preview: { dirty: PixelRect }, draw: (canvas: Bitmap) => PixelRect): DirtyRect {
    const old = preview.dirty;
    this.rollBack(old);
    preview.dirty = draw(this.live);
    return asDirty(unionRects(old, preview.dirty));
  }

  /** An edit with no drag: draw, then record it. */
  private commitSingleShot(
    name: string,
    draw: (canvas: Bitmap) => PixelRect,
    extra?: Partial<PixelEdit>,
  ): DirtyRect {
    const landed = unionDirty(this.endStroke(), this.commitPendingShape());
    this.beginPixels();
    const dirty = draw(this.live);
    this.recordEdit(name, dirty, extra);
    return unionDirty(landed, asDirty(dirty));
  }

  // Selection.

  /** Take a new marquee and say where the ants were and are. */
  private select(next: Selection | null): DirtyRect {
    const old = this.marquee;
    this.marquee = next;
    return unionDirty(antsRect(old), antsRect(next));
  }

  /** The moving corner of a box drag, after Shift and the alignment grid. */
  private dragEnd(
    origin: PixelPoint,
    to: PixelPoint,
    constrained: boolean,
    isLine: boolean,
  ): PixelPoint {
    const end = constrained ? constrainDrag(origin, to, isLine) : to;
    return snapDragEnd(end, origin, this.currentSettings.snapGrid, this.live);
  }

  // Shapes, badges and effects.

  private shapeInk(button: PointerButton): ShapeInk {
    const settings = this.currentSettings;
    const { shapeStyle: style, shapeKind: kind } = settings;
    const other = button === 'primary' ? 'secondary' : 'primary';
    const pixel = (of: PointerButton): Rgba8 => colourToPixel(colourForButton(this.colours, of));
    return {
      kind,
      style,
      brush: brushOf(settings),
      stroke: pixel(button),
      // With no outline to carry it, the loaded colour is the whole shape.
      fill: pixel(drawsOutline(style) ? other : button),
      dash: settings.strokeDash,
      smooth: settings.smoothEdges,
      cornerRadius: settings.cornerRadius,
    };
  }

  private beginShape(at: PixelPoint, button: PointerButton): DirtyRect {
    const { shapeKind } = this.currentSettings;
    if (shapeKind === 'curve' && this.pendingCurve) {
      this.gesture = { ...this.pendingCurve, kind: 'bend' };
      this.pendingCurve = null;
      return this.continueStroke(at);
    }
    if (shapeKind === 'polygon') return this.addPolygonCorner(at, button);

    const landed = this.commitPendingShape();
    const ink = this.shapeInk(button);
    const origin = this.snapped(at);
    this.beginPixels();
    this.gesture = {
      kind: 'shape',
      name: SHAPE_NAMES[shapeKind],
      isLine: !isClosedShape(shapeKind),
      draw: (canvas, from, to) => drawShape(canvas, ink, from, to),
      chord: shapeKind === 'curve' ? ink : null,
      origin,
      end: origin,
      dirty: EMPTY_RECT,
    };
    return landed;
  }

  private addPolygonCorner(at: PixelPoint, button: PointerButton): DirtyRect {
    const polygon = this.pendingPolygon;
    if (!polygon) {
      const landed = this.commitPendingShape();
      this.beginPixels();
      this.pendingPolygon = { ink: this.shapeInk(button), points: [at], dirty: EMPTY_RECT };
      return landed;
    }
    const { ink, points } = polygon;
    if (points.length > 2 && isNear(points[0]!, at, Math.max(4, ink.brush.size))) {
      return this.closePolygon();
    }
    // The second press of a double click is not another corner.
    if (!pointsEqual(points.at(-1)!, at)) {
      this.pendingPolygon = { ink, points: [...points, at], dirty: polygon.dirty };
    }
    return this.previewPolygon(at);
  }

  private beginEffect(tool: 'pixelate' | 'spotlight', at: PixelPoint): DirtyRect {
    const { pixelateBlockSize, spotlightDim } = this.currentSettings;
    const origin = this.snapped(at);
    this.beginPixels();
    this.gesture =
      tool === 'spotlight'
        ? { kind: 'spotlight', dim: spotlightDim, origin, lit: EMPTY_RECT }
        : {
            kind: 'shape',
            name: TOOL_INFO.pixelate.displayName,
            isLine: false,
            draw: (canvas, from, to) =>
              pointsEqual(from, to)
                ? EMPTY_RECT
                : pixelate(canvas, rectFromCorners(from, to), pixelateBlockSize),
            chord: null,
            origin,
            end: origin,
            dirty: EMPTY_RECT,
          };
    // An effect takes a drag of its own, not the marquee left from before.
    return this.select(null);
  }

  /**
   * Everything outside the drag is already dim after the first move, so later
   * moves only repaint the old and the new lit part. Dimming the whole canvas on
   * each one would drop frames on a large picture.
   */
  private moveSpotlight(gesture: Gesture & { kind: 'spotlight' }, box: PixelRect): DirtyRect {
    const { live } = this;
    const old = gesture.lit;
    const lit = spotlightArea(live, box);
    gesture.lit = lit;
    if (isEmptyRect(old) && isEmptyRect(lit)) return null;
    const within = isEmptyRect(old) || isEmptyRect(lit) ? live.bounds : unionRects(old, lit);
    this.rollBack(within);
    spotlight(live, lit, { dim: gesture.dim, within });
    return within;
  }

  private dropBadge(at: PixelPoint, button: PointerButton): DirtyRect {
    const diameter = Math.max(18, this.currentSettings.brushSize * 3);
    const half = diameter >> 1;
    const box = { x: at.x - half, y: at.y - half, width: diameter, height: diameter };
    const disc = colourForButton(this.colours, button);
    const badgeNumber = this.badgeNumber;
    const landed = unionDirty(this.endStroke(), this.commitPendingShape());
    const drawn = this.commitSingleShot(
      `Badge ${badgeNumber}`,
      (canvas) => {
        const touched = fillEllipse(canvas, box, colourToPixel(disc));
        // The numeral lies inside the disc's box, so it adds nothing to the rect.
        if (!isEmptyRect(touched)) this.drawNumeral(canvas, box, badgeNumber, disc);
        return isEmptyRect(touched) ? touched : intersectRects(box, canvas.bounds);
      },
      { badgeNumber },
    );
    // One dropped off the canvas does not use up a number.
    if (drawn) this.badgeNumber = badgeNumber + 1;
    return unionDirty(landed, drawn);
  }

  private drawNumeral(canvas: Bitmap, disc: PixelRect, number: number, on: PaintColour): void {
    const pointSize = disc.width * 0.58;
    const height = Math.trunc(pointSize * 1.4);
    // Text sits below the top of its line box; this puts the figure in the middle.
    const top = disc.y + Math.trunc((disc.width - pointSize * 1.22) / 2);
    const style: TextStyle = {
      ...DEFAULT_TEXT_STYLE,
      pointSize,
      isBold: true,
      alignment: 'centre',
      colour: prefersDarkContrast(on) ? COLOUR_BLACK : COLOUR_WHITE,
      haloWidth: 0,
    };
    const raster = this.textRasterizer?.rasterize(
      [{ text: `${number}`, style }],
      disc.width,
      height,
    );
    if (raster) canvas.composite(raster.ink, point(disc.x, top));
  }

  // Highlighter, clone and soften.

  private beginCoverage(
    tool: 'highlighter' | 'clone',
    at: PixelPoint,
    button: PointerButton,
  ): DirtyRect {
    const settings = this.currentSettings;
    const { cloneMode, brushSize } = settings;
    let name = TOOL_INFO[tool].displayName;
    let brush = brushOf(settings);
    let ink: Recomposite;
    if (tool === 'highlighter') {
      const own = button === 'primary' ? settings.highlighterColour : null;
      const colour = own ?? colourForButton(this.colours, button);
      ink = highlighterInk(colourToPixel({ ...colour, alpha: settings.highlighterOpacity }));
    } else {
      brush = new Brush(settings.cloneSoftTip ? 'soft' : 'round', brushSize);
      if (cloneMode === 'soften') {
        name = 'Soften';
        ink = softenInk(brushSize, settings.softenStrength, this.marquee);
      } else {
        if (!this.cloneFrom || button === 'secondary') {
          this.setCloneSource(at);
          return null;
        }
        // Fixed by the first stroke and kept, so later strokes stay in line.
        this.cloneShift ??= point(this.cloneFrom.x - at.x, this.cloneFrom.y - at.y);
        ink = cloneInk(this.cloneShift, settings.cloneOpacity, this.marquee);
      }
    }
    this.beginPixels();
    const stroke = new CoverageStroke(this.live, this.before, brush, ink, at);
    const dirty = stroke.to(at);
    const axis = tool === 'clone' ? at : null;
    this.gesture = { kind: 'coverage', name, stroke, axis, dirty };
    return asDirty(dirty);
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
    this.beginPixels();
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

/** What the view repaints for the ants round a selection. */
const antsRect = (selection: Selection | null): DirtyRect =>
  selection && asDirty(insetRect(selection.bounds, -ANTS_REACH));

const isSameObject = (a: TextObject, b: TextObject | undefined): boolean =>
  b !== undefined && textObjectsEqual([a], [b]);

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
