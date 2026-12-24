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
import type { ClosedAreas } from '../image/background.ts';
import { closedAreaAt, findClosedAreas, findPage, withoutArea } from '../image/background.ts';
import { pixelate } from '../image/pixelate.ts';
import { SOFT_EDGE_REACH, clearSoftly } from '../image/softEdges.ts';
import { spotlight, spotlightArea } from '../image/spotlight.ts';
import { areaInsideBorder, canvasGrown, cropped } from '../image/transform.ts';
import type { Bitmap } from '../pixels/bitmap.ts';
import type { Brush } from '../pixels/brush.ts';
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
  dragHandle,
  handleAt,
  handleCentre,
  insetRect,
  intersectRects,
  isEmptyRect,
  isNear,
  point,
  pointsEqual,
  rectArea,
  rectContains,
  rectFromCorners,
  rectsEqual,
  unionDirty,
  unionRects,
} from '../pixels/geometry.ts';
import { clamp, clampInt } from '../pixels/numbers.ts';
import { fillEllipse, floodFill, floodSelection, spray, sprayLine } from '../pixels/raster.ts';
import type { Rgba8 } from '../pixels/rgba.ts';
import {
  CLEAR,
  alphaOf,
  blueOf,
  greenOf,
  premultiply,
  redOf,
  rgba8,
  unpremultiply,
} from '../pixels/rgba.ts';
import { SprayRandom } from '../pixels/sprayRandom.ts';
import type { Tip } from '../pixels/sweep.ts';
import type { TextObject, TextRasterizer, TextStyle } from '../text/textModel.ts';
import { LiftedText, drawTextObjects, textBounds } from '../text/retainedText.ts';
import { DEFAULT_TEXT_STYLE, isValidTextObject, textObjectsEqual } from '../text/textModel.ts';
import type { PixelEdit } from '../undo/rectPatch.ts';
import { EMPTY_PATCH, editDirtyRect } from '../undo/rectPatch.ts';
import { UndoStack } from '../undo/undoStack.ts';
import type { Recomposite } from './coverageStroke.ts';
import { CoverageStroke, cloneInk, colourInk, softenInk } from './coverageStroke.ts';
import { constrainDrag, lockAxis, snapDragEnd, snapToGrid } from './dragRules.ts';
import type { FloatingSelection } from './floatingSelection.ts';
import { floatingAt, movedTo, settledFloating, stretchedTo } from './floatingSelection.ts';
import type { Selection } from './selectionMask.ts';
import {
  addSelections,
  ellipseSelection,
  extractSelection,
  fillSelection,
  freeformSelection,
  mapSelection,
  selectionContains,
  subtractSelection,
} from './selectionMask.ts';
import type { ShapeInk } from './shapes.ts';
import { drawBend, drawPolygon, drawShape } from './shapes.ts';
import { SHAPE_NAMES, TOOL_INFO, drawsOutline, isClosedShape } from './toolKind.ts';
import type { SettingsPatch, ToolSettings } from './toolSettings.ts';
import {
  DEFAULT_TOOL_SETTINGS,
  brushOf,
  nibOf,
  pictureScale,
  updateToolSettings,
} from './toolSettings.ts';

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
  readonly settings?: SettingsPatch;
  readonly colours?: ColourPair;
  readonly textObjects?: readonly TextObject[];
  /** Pins the undo budget in bytes. Left out, it follows the canvas size. */
  readonly undoByteBudget?: number;
  /** Without one, text and badge numerals are kept but not drawn. */
  readonly textRasterizer?: TextRasterizer;
}

/**
 * The part of the engine that belongs to one page of a document: its pixels, its
 * history, its text and its selection. Settings, colors and the tool are shared.
 */
export interface EnginePage {
  readonly canvas: Bitmap;
  readonly undoStack: UndoStack;
  readonly textObjects: readonly TextObject[];
  readonly marquee: Selection | null;
  readonly badgeNumber: number;
  readonly cloneSource: PixelPoint | null;
}

/** What the pointer is in the middle of. `dirty` is everything painted so far. */
type Gesture =
  | { readonly kind: 'idle' }
  | {
      /** The spray can, which builds up for as long as it is held. */
      readonly kind: 'spray';
      readonly brush: Brush;
      readonly colour: Rgba8;
      readonly density: number;
      last: PixelPoint;
      dirty: PixelRect;
    }
  | {
      /** Every other tool that draws along the pointer. */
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
  | (PendingCurve & { readonly kind: 'bend' })
  | {
      /** A new selection being dragged out. */
      readonly kind: 'region';
      readonly shape: 'rectangle' | 'ellipse' | 'lasso';
      readonly origin: PixelPoint;
      /** What Escape goes back to. */
      readonly previous: Selection | null;
      /** The box as dragged, over the canvas edge or not. */
      box: PixelRect | null;
      /** The lasso's outline. */
      path: readonly PixelPoint[];
    }
  | {
      /** A press inside the marquee: a drag moves what is in it, a click does not. */
      readonly kind: 'press';
      readonly origin: PixelPoint;
      /** Set for Instant Alpha, where a click selects again. */
      readonly operation: SelectionOperation | null;
    }
  | {
      readonly kind: 'move';
      readonly grab: PixelPoint;
      readonly start: FloatingSelection;
      /** The marquee this drag lifted, until the hole it left is in the history. */
      readonly lifted: Selection | null;
    }
  | {
      readonly kind: 'resize';
      readonly handle: RectHandle;
      /** From the press to the middle of the handle. */
      readonly offset: PixelPoint;
      readonly start: FloatingSelection;
    };

/** A chord waiting for its bend. */
interface PendingCurve {
  readonly ink: ShapeInk;
  readonly a: PixelPoint;
  readonly b: PixelPoint;
  dirty: PixelRect;
}

/** What Remove Background left standing, for as long as its step is the last one. */
interface LeftStanding {
  readonly areas: ClosedAreas;
  readonly removed: Selection;
  /** The number of steps ever recorded, to know that there was none since. */
  readonly recorded: number;
}

/** Corners waiting for the next one. */
interface PendingPolygon {
  readonly ink: ShapeInk;
  readonly points: readonly PixelPoint[];
  dirty: PixelRect;
}

/** Where the same picture was copied or pasted last, so that the next one is not put on top. */
interface PasteTrail {
  readonly content: string;
  /** The place the row of pastes starts from. */
  readonly from: PixelPoint;
  /** Steps away from there; `null` for a copy that was not pasted yet. */
  readonly steps: number | null;
  /** The one that was pasted last, to know it again when it is discarded. */
  readonly pasted?: Bitmap;
}
/** From one paste to the next, on a picture of the usual size. */
const PASTE_STEP = 16;

const IDLE: Gesture = Object.freeze({ kind: 'idle' });

/** How far the marching ants reach outside the box they run round. */
const ANTS_REACH = 2;

/** How far a press with Instant Alpha moves before it is a drag and not a shaky click. */
const CLICK_SLOP = 3;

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
  /** The marquee, when Instant Alpha made it: it then ends where a color does. */
  private byColour: Selection | null = null;
  private leftStanding: LeftStanding | null = null;
  private float: FloatingSelection | null = null;
  private landedFrame: PixelRect | null = null;
  private trail: PasteTrail | null = null;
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
  private stack: UndoStack;
  private readonly undoByteBudget: number | null;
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
    this.undoByteBudget = options.undoByteBudget ?? null;
    this.stack = new UndoStack(this.undoByteBudget);
    this.textRasterizer = options.textRasterizer ?? null;
  }

  /** Read it, never write it, and never keep it: replacing the canvas replaces it. */
  get canvas(): Bitmap {
    return this.live;
  }
  get settings(): ToolSettings {
    return this.currentSettings;
  }
  /** The history of the page that is in. */
  get undoStack(): UndoStack {
    return this.stack;
  }

  /** What one page of a document keeps of its own while another page is in. */
  newPage(canvas: Bitmap, textObjects: readonly TextObject[] = []): EnginePage {
    return {
      canvas,
      undoStack: new UndoStack(this.undoByteBudget),
      textObjects: textObjects.filter(isValidTextObject),
      marquee: null,
      badgeNumber: 1,
      cloneSource: null,
    };
  }

  /**
   * Take the page out, for another to come in. What is half done is finished first,
   * as a step of this page. Until `attachPage` the engine holds the same page still.
   */
  detachPage(): { readonly page: EnginePage; readonly dirty: DirtyRect } {
    const dirty = this.landAll();
    this.gesture = IDLE;
    this.lifted = null;
    this.leftStanding = null;
    const page: EnginePage = {
      canvas: this.live,
      undoStack: this.stack,
      textObjects: this.objects,
      marquee: this.marquee,
      badgeNumber: this.badgeNumber,
      cloneSource: this.cloneFrom,
    };
    return { page, dirty };
  }

  /** Put a page in, with its own history, text and selection. */
  attachPage(page: EnginePage): DirtyRect {
    const covers = unionRects(this.live.bounds, page.canvas.bounds);
    this.gesture = IDLE;
    this.pendingCurve = null;
    this.pendingPolygon = null;
    this.lifted = null;
    this.float = null;
    this.landedFrame = null;
    this.trail = null;
    this.leftStanding = null;
    this.byColour = null;
    this.stack = page.undoStack;
    this.objects = page.textObjects;
    this.live = page.canvas;
    this.settled = null;
    this.marquee = page.marquee;
    this.badgeNumber = page.badgeNumber;
    this.cloneFrom = page.cloneSource;
    this.cloneShift = null;
    return covers;
  }
  /** The only way to change a setting; every clamp is applied. */
  updateSettings(patch: SettingsPatch): void {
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
    return this.float;
  }
  /** A marquee or floating content. */
  get hasSelection(): boolean {
    return this.marquee !== null || this.float !== null;
  }
  /** The box a marquee drag is drawing out, unclipped; `null` between drags. */
  get marqueeBox(): PixelRect | null {
    return this.gesture.kind === 'region' ? this.gesture.box : null;
  }
  /** The outline being traced; empty between lasso drags. */
  get lassoPath(): readonly PixelPoint[] {
    return this.gesture.kind === 'region' ? this.gesture.path : [];
  }
  /** Size of the region being dragged out, for the status line. */
  get activeRegionSize(): PixelSize | null {
    const { kind } = this.gesture;
    const region =
      kind === 'region'
        ? this.marquee?.bounds
        : kind === 'move' || kind === 'resize'
          ? this.float?.frame
          : null;
    return region ? { width: region.width, height: region.height } : null;
  }
  /** Whether a curve waits for its bend or a polygon for its next corner. */
  get hasPendingShape(): boolean {
    return this.pendingCurve !== null || this.pendingPolygon !== null;
  }
  get pendingPolygonCorners(): number {
    return this.pendingPolygon?.points.length ?? 0;
  }
  get isMovingContent(): boolean {
    return this.gesture.kind === 'move';
  }
  get resizingHandle(): RectHandle | null {
    return this.gesture.kind === 'resize' ? this.gesture.handle : null;
  }
  /** Where floating content landed last, in the coordinates of the canvas now. */
  get lastPlacedFloatingFrame(): PixelRect | null {
    return this.landedFrame;
  }
  /** The last colour the eyedropper took. */
  get lastSampledColour(): PaintColour | null {
    return this.sampled;
  }

  // Gestures. A press, any number of moves, then exactly one end or cancel.

  beginStroke(
    at: PixelPoint,
    button: PointerButton = 'primary',
    operation: SelectionOperation = 'replace',
  ): DirtyRect {
    // A press during a gesture means the release was lost, to a dialog or a
    // window switch. Keep that work, and do not join it to the new press.
    let dirty = this.isDrawing ? this.endStroke() : null;

    // With any tool: a pasted picture is an object, not a mode to be in.
    if (this.grabFloating(at)) return dirty;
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
      case 'highlighter':
      case 'clone':
        dirty = unionDirty(dirty, this.commitPendingShape());
        return unionDirty(dirty, this.beginFreehand(tool, at, button));
      case 'spray':
        dirty = unionDirty(dirty, this.commitPendingShape());
        return unionDirty(dirty, this.beginSpray(at, button));
      case 'shape':
        return unionDirty(dirty, this.beginShape(at, button));
      case 'badge':
        return unionDirty(dirty, this.dropBadge(at, button));
      case 'pixelate':
      case 'spotlight':
        dirty = unionDirty(dirty, this.commitPendingShape());
        return unionDirty(dirty, this.beginEffect(tool, at));
      case 'select':
        dirty = unionDirty(dirty, this.commitPendingShape());
        return unionDirty(dirty, this.beginSelecting(at, operation));
      case 'text':
        return unionDirty(dirty, this.commitPendingShape());
    }
  }
  /** `constrained` is Shift: 45-degree lines, squares, circles, kept proportions. */
  continueStroke(to: PixelPoint, constrained = false): DirtyRect {
    const { gesture } = this;
    switch (gesture.kind) {
      case 'idle':
        return null;
      case 'spray': {
        const { brush, colour, density, last } = gesture;
        gesture.last = to;
        // The same point again is not a repeat: holding still builds density.
        const step = sprayLine(this.live, last, to, brush, colour, density, this.random);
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
      case 'region':
        return this.dragRegion(gesture, to, constrained);
      case 'press': {
        const { origin, operation } = gesture;
        if (isNear(origin, to, operation ? CLICK_SLOP : 0)) return null;
        const lifted = this.marquee!;
        const dirty = this.lift();
        this.gesture = { kind: 'move', grab: origin, start: this.float!, lifted };
        return unionDirty(dirty, this.continueStroke(to));
      }
      case 'move': {
        const { grab, start } = gesture;
        const { x, y } = start.frame;
        const corner = this.snapped(point(x + to.x - grab.x, y + to.y - grab.y));
        return this.refloat(movedTo(start, corner));
      }
      case 'resize': {
        const { handle, offset, start } = gesture;
        const pulled = point(to.x + offset.x, to.y + offset.y);
        return this.refloat(
          stretchedTo(this.float!, dragHandle(start.frame, handle, pulled, constrained)),
        );
      }
    }
  }
  /** Leave `at` out when the last move already carried the final point. */
  endStroke(at?: PixelPoint, constrained = false): DirtyRect {
    const { gesture: held } = this;
    // Letting go where the pointer already was is not one more puff.
    const isDone = held.kind === 'spray' && at !== undefined && pointsEqual(held.last, at);
    const dirty = at && !isDone ? this.continueStroke(at, constrained) : null;
    const { gesture } = this;
    this.gesture = IDLE;
    switch (gesture.kind) {
      case 'idle':
        return dirty;
      case 'spray':
        this.recordEdit(TOOL_INFO.spray.displayName, gesture.dirty);
        return dirty;
      case 'shape':
        if (gesture.chord && !isEmptyRect(gesture.dirty)) {
          const { chord: ink, origin: a, end: b } = gesture;
          this.pendingCurve = { ink, a, b, dirty: gesture.dirty };
          return dirty;
        }
        this.recordEdit(gesture.name, gesture.dirty);
        return dirty;
      case 'coverage':
        // Erasing blank canvas is a step too: it was a stroke, and Undo says so.
        // Clone may have had nothing to read, and then it was none.
        this.recordEdit(
          gesture.name,
          isEmptyRect(gesture.dirty) && !gesture.axis ? gesture.stroke.marked : gesture.dirty,
        );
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
      case 'region': {
        // One pixel is a click, which is how a marquee is put away.
        const box = this.marquee?.bounds;
        return box && rectArea(box) <= 1 ? unionDirty(dirty, this.select(null)) : dirty;
      }
      case 'press':
        if (!gesture.operation) return dirty;
        return unionDirty(dirty, this.selectInstantAlpha(gesture.origin, gesture.operation));
      case 'move':
        if (gesture.lifted) this.recordEdit('Cut', gesture.lifted.bounds);
        return dirty;
      case 'resize':
        return unionDirty(dirty, this.refloat(settledFloating(this.float!)));
    }
  }
  /** Escape: puts everything back as it was, with no undo step. */
  cancelStroke(): DirtyRect {
    const { gesture, pendingCurve, pendingPolygon } = this;
    this.gesture = IDLE;
    this.pendingCurve = null;
    this.pendingPolygon = null;
    const dirty = this.takeBack(gesture, (pendingCurve ?? pendingPolygon)?.dirty);
    this.putTextBack();
    return dirty;
  }
  /** Sample without switching tools. Never an undo step. */
  sampleColour(at: PixelPoint, button: PointerButton = 'primary'): PaintColour | null {
    const pixel = this.visible().pixelAt(at.x, at.y);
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
    const landed = this.landAll();
    return unionDirty(landed, this.select({ bounds: this.live.bounds, mask: null }));
  }
  /** Puts the marquee away. Floating content stays. */
  deselect(): DirtyRect {
    return unionDirty(this.endStroke(), this.select(null));
  }
  invertSelection(): DirtyRect {
    const landed = this.landAll();
    const all: Selection = { bounds: this.live.bounds, mask: null };
    const { marquee } = this;
    const isByColour = marquee !== null && marquee === this.byColour;
    const inverted = marquee ? subtractSelection(all, marquee) : all;
    // The ants now also run round the edge of the canvas.
    const dirty = unionDirty(this.select(inverted), all.bounds);
    if (isByColour) this.byColour = inverted;
    return unionDirty(landed, dirty);
  }
  /** Select the region of like colour under a point, by the selection tolerance. */
  selectInstantAlpha(at: PixelPoint, operation: SelectionOperation = 'replace'): DirtyRect {
    const landed = this.landAll();
    const found = floodSelection(this.visible(), at, {
      tolerance: this.currentSettings.selectionTolerance,
    });
    const { marquee } = this;
    const isByColour = operation === 'replace' || !marquee || marquee === this.byColour;
    const dirty = this.select(combined(marquee, found, operation));
    if (isByColour) this.byColour = this.marquee;
    return unionDirty(landed, dirty);
  }
  /** A copy of what is selected or floating, for the clipboard. Changes nothing. */
  selectedContent(): Bitmap | null {
    if (this.float) return settledFloating(this.float).bitmap.clone();
    return this.marquee && extractSelection(this.visible(), this.marquee);
  }
  /** The same for a copy that leaves it where it is: a paste then lands beside it. */
  copySelection(): Bitmap | null {
    const picture = this.selectedContent();
    const at = this.float?.frame ?? this.marquee?.bounds;
    if (picture && at) {
      const steps = this.float ? 0 : null;
      this.trail = { content: contentKey(picture), from: point(at.x, at.y), steps };
    }
    return picture;
  }
  /** Lift the selection off the canvas and float it, backfilling with Colour 2. */
  cutSelection(): DirtyRect {
    const landed = this.land();
    const cut = this.marquee;
    if (!cut || this.float) return landed;
    const dirty = this.lift();
    this.recordEdit('Cut', cut.bounds);
    return unionDirty(landed, dirty);
  }
  /** Fill the selection with Colour 2, or drop floating content. */
  deleteSelection(): DirtyRect {
    const landed = this.land();
    // What was copied from here is gone, and a paste may take its place again.
    if (this.trail?.steps === null) this.trail = null;
    return unionDirty(
      landed,
      this.float
        ? this.discardFloating()
        : this.fillMarquee('Delete', colourToPixel(this.colours.background)),
    );
  }
  /** Exactly the pixels in a drawn marquee; round one of Instant Alpha also the soft edges. */
  makeSelectionTransparent(): DirtyRect {
    const landed = this.land();
    const { marquee } = this;
    if (this.float || !marquee) return landed;
    if (marquee !== this.byColour) {
      return unionDirty(landed, this.fillMarquee('Make transparent', CLEAR));
    }
    const dirty = this.removeRegion('Make transparent', marquee);
    return unionDirty(landed, unionDirty(dirty, this.select(null)));
  }
  /**
   * To the mask, not just the box, or to floating content where it lands. Not
   * applied when there is nothing to crop to or away.
   */
  cropToSelection(): CommandOutcome {
    let dirty = this.land();
    let region = this.marquee;
    if (this.float) {
      dirty = unionDirty(dirty, this.commitFloating());
      region = this.landedFrame && { bounds: this.landedFrame, mask: null };
    }
    const { bounds } = this.live;
    if (!region || (!region.mask && rectsEqual(intersectRects(region.bounds, bounds), bounds))) {
      return { applied: false, dirty };
    }
    const picture = extractSelection(this.visible(), region);
    if (!picture) return { applied: false, dirty };
    dirty = unionDirty(dirty, this.select(null));
    const covers = region.mask
      ? this.replaceCanvas(picture, 'Crop')
      : this.cropTo(region.bounds, 'Crop');
    return { applied: true, dirty: unionDirty(dirty, covers) };
  }

  // Floating content.

  /**
   * Float a picture: at the selection's origin, or centred, or centred on a point
   * (a drop). Where it would cover the same picture exactly it lands a little
   * beside it, and each further one a little further. The engine keeps the bitmap;
   * it is not copied. A picture larger than the canvas grows it, unless that is
   * turned off.
   */
  paste(bitmap: Bitmap, { centredOn }: { readonly centredOn?: PixelPoint } = {}): DirtyRect {
    let dirty = this.landAll();
    const { width, height } = bitmap;
    const corner = this.marquee?.bounds;
    if (this.growsToFitFloating) {
      const grown = canvasGrown(this.live, { x: 0, y: 0, width, height }, this.colours.background);
      if (grown && grown.canvas !== this.live) {
        const covers = this.swapCanvas(grown.canvas, 'Fit to pasted image', this.objects);
        dirty = unionDirty(dirty, covers);
      }
    }
    const { live } = this;
    const origin = centredOn
      ? point(centredOn.x - (width >> 1), centredOn.y - (height >> 1))
      : this.besideTheLast(
          bitmap,
          corner,
          point(Math.max(0, (live.width - width) >> 1), Math.max(0, (live.height - height) >> 1)),
        );
    return unionDirty(dirty, this.floatContent(floatingAt(bitmap, origin)));
  }
  /** Where a paste goes, given the corner of the selection and the place without one. */
  private besideTheLast(
    bitmap: Bitmap,
    corner: PixelPoint | undefined,
    middle: PixelPoint,
  ): PixelPoint {
    const content = contentKey(bitmap);
    const last = this.trail?.content === content ? this.trail : null;
    const from = corner
      ? point(corner.x, corner.y)
      : last && last.steps !== null
        ? last.from
        : middle;
    const steps = last && pointsEqual(last.from, from) ? (last.steps ?? 0) + 1 : 0;
    this.trail = { content, from, steps, pasted: bitmap };
    const { live } = this;
    const by = steps * Math.round(PASTE_STEP * pictureScale(live));
    return point(
      steppedInside(from.x, by, live.width - bitmap.width),
      steppedInside(from.y, by, live.height - bitmap.height),
    );
  }
  /** Float a signature: shrunk to a share of the canvas, inset from the lower right. */
  stamp(bitmap: Bitmap, coveringAtMost = 0.4): DirtyRect {
    const landed = this.landAll();
    const { width, height } = this.live;
    const share = clamp(coveringAtMost, 0, 1);
    const scale = Math.min(1, (width * share) / bitmap.width, (height * share) / bitmap.height);
    const size = {
      width: Math.max(1, Math.trunc(bitmap.width * scale)),
      height: Math.max(1, Math.trunc(bitmap.height * scale)),
    };
    const inset = Math.max(8, Math.trunc(Math.min(width, height) / 24));
    const frame = {
      x: Math.max(0, width - size.width - inset),
      y: Math.max(0, height - size.height - inset),
      ...size,
    };
    // It keeps its full size underneath, so pulling it larger stays sharp.
    const small = settledFloating(stretchedTo(floatingAt(bitmap, frame), frame));
    return unionDirty(landed, this.floatContent(small));
  }
  /** Write floating content down, growing the canvas to hold it. One undo step. */
  commitFloating(): DirtyRect {
    if (!this.float) return null;
    const landed = this.land();
    const { frame, bitmap } = settledFloating(this.float);
    const dirty = unionDirty(landed, this.refloat(null));
    this.landedFrame = frame;
    const grown = this.growsToFitFloating && canvasGrown(this.live, frame, this.colours.background);
    if (!grown || grown.canvas === this.live) {
      return unionDirty(
        dirty,
        this.commitSingleShot('Move', (canvas) => {
          canvas.composite(bitmap, frame);
          return intersectRects(frame, canvas.bounds);
        }),
      );
    }
    const { canvas, offset } = grown;
    const shift = <T extends PixelPoint>(at: T): T => ({
      ...at,
      x: at.x + offset.x,
      y: at.y + offset.y,
    });
    const landing = shift(frame);
    this.landedFrame = landing;
    const source = this.cloneFrom;
    const covers = this.swapCanvas(canvas, 'Paste', movedText(this.objects, offset), (into) => {
      into.composite(bitmap, landing);
      return landing;
    });
    // The picture moved, and what the clone tool points at moved with it.
    if (source) this.setCloneSource(shift(source));
    return unionDirty(dirty, covers);
  }
  /** Drop floating content. After a cut, undo brings it back to where it was. */
  discardFloating(): DirtyRect {
    const { kind } = this.gesture;
    const dirty = kind === 'move' || kind === 'resize' ? this.cancelStroke() : null;
    // Its place is free again.
    const { trail } = this;
    if (trail && trail.steps !== null && trail.pasted && trail.pasted === this.float?.original) {
      const { content, from, steps } = trail;
      this.trail = steps > 0 ? { content, from, steps: steps - 1 } : null;
    }
    return unionDirty(dirty, this.refloat(null));
  }
  nudgeFloating(dx: number, dy: number): DirtyRect {
    const landed = this.endStroke();
    if (!this.float) return landed;
    const { x, y } = this.float.frame;
    return unionDirty(landed, this.moveFloating(point(x + dx, y + dy)));
  }
  moveFloating(to: PixelPoint): DirtyRect {
    const landed = this.endStroke();
    return this.float ? unionDirty(landed, this.refloat(movedTo(this.float, to))) : landed;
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
  /** `renderedCanvas` of a page that is not in. A new bitmap. */
  renderedPage(page: EnginePage): Bitmap {
    const picture = page.canvas.clone();
    if (this.textRasterizer && page.textObjects.length > 0) {
      drawTextObjects(picture, page.textObjects, this.textRasterizer);
    }
    return picture;
  }
  /**
   * One part of `renderedCanvas`, for drawing the screen: a 4K picture takes a
   * whole frame to copy. Cut off at the edges of the canvas; null for nothing on it.
   */
  renderedPart(rect: PixelRect, excludingTextId?: string): Bitmap | null {
    const area = intersectRects(rect, this.live.bounds);
    const part = cropped(this.live, area);
    if (part && this.textRasterizer && this.objects.length > 0) {
      const shown = this.objects
        .filter(
          ({ id, frame }) => id !== excludingTextId && !isEmptyRect(intersectRects(frame, area)),
        )
        .map((object) => {
          const { frame } = object;
          return { ...object, frame: { ...frame, x: frame.x - area.x, y: frame.y - area.y } };
        });
      drawTextObjects(part, shown, this.textRasterizer);
    }
    return part;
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
    return this.commitSingleShot('Invert colors', (canvas) => {
      const region = this.marquee ?? { bounds: canvas.bounds, mask: null };
      mapSelection(canvas, region, invertPixel);
      return region.bounds;
    });
  }
  /**
   * Not applied when the edges are one region with the middle. What has the color
   * of the page but is fenced off from it stays: see `closedAreas`.
   */
  removeBackground(tolerance = 24): CommandOutcome {
    const landed = this.landAll();
    const picture = this.visible();
    const page = findPage(picture, tolerance);
    if (!page) return { applied: false, dirty: landed };
    const areas = findClosedAreas(picture, page, tolerance);
    const dirty = unionDirty(landed, this.select(null));
    const cleared = this.removeRegion('Remove background', page.region);
    if (areas) this.leaveStanding(areas, page.region);
    return { applied: true, dirty: unionDirty(dirty, cleared) };
  }
  /**
   * The areas Remove Background left because its page does not reach them: a shirt
   * in a photo as well as the inside of a letter, so it takes somebody to say. Gone
   * with the next change to the picture, and out of the way of a selection.
   */
  get closedAreas(): ClosedAreas | null {
    const { leftStanding, undoStack } = this;
    const isLast = leftStanding?.recorded === undoStack.recordedCount;
    return isLast && !this.hasSelection ? leftStanding.areas : null;
  }
  /** Clear them too, or only the one at a point. Part of the same undo step. */
  clearClosedAreas(at?: PixelPoint): DirtyRect {
    const landed = this.land();
    const areas = this.closedAreas;
    if (!areas) return landed;
    const { removed } = this.leftStanding!;
    const area = at ? closedAreaAt(areas, at) : areas.region;
    if (!area) return landed;
    // The step is taken back and made again: an edge between two areas that are both
    // gone is not the same as one with something left on its other side.
    const again = this.undo();
    const all = addSelections(removed, area);
    const whole = unionDirty(again, this.removeRegion('Remove background', all));
    const rest = at ? withoutArea(areas, area) : null;
    if (rest) this.leaveStanding(rest, all);
    const near = intersectRects(insetRect(area.bounds, -SOFT_EDGE_REACH), this.live.bounds);
    // A text box that has become pixels can reach further.
    const hasText = this.objects.length > 0 || this.undoStack.lastEdit?.textBefore !== undefined;
    return unionDirty(landed, hasText ? whole : near);
  }
  /** They stay, and there is no more to say about them. */
  keepClosedAreas(): void {
    this.leftStanding = null;
  }

  private leaveStanding(areas: ClosedAreas, removed: Selection): void {
    const recorded = this.undoStack.recordedCount;
    this.leftStanding = { areas, removed, recorded };
  }
  private removeRegion(name: string, region: Selection): DirtyRect {
    return this.commitSingleShot(name, (canvas) => clearSoftly(canvas, region));
  }

  /** Not applied when there is no uniform border. */
  trimBorders(tolerance = 6): CommandOutcome {
    const dirty = this.landAll();
    const inner = areaInsideBorder(this.visible(), tolerance);
    if (!inner) return { applied: false, dirty };
    return { applied: true, dirty: unionDirty(dirty, this.cropTo(inner, 'Trim borders')) };
  }
  /**
   * Take the result of an `image/` operation as one undo step, of any size. The
   * engine takes the bitmap over; it is not copied.
   */
  replaceCanvas(canvas: Bitmap, actionName: string): DirtyRect {
    const landed = this.land();
    const next = canvas === this.live ? canvas.clone() : canvas;
    // The new picture already shows the text, as pixels.
    return unionDirty(landed, this.swapCanvas(next, actionName, []));
  }
  /** Open a document: new pixels, new text, no history. */
  reset(canvas: Bitmap, textObjects: readonly TextObject[] = []): DirtyRect {
    const covers = unionRects(this.live.bounds, canvas.bounds);
    this.gesture = IDLE;
    this.pendingCurve = null;
    this.pendingPolygon = null;
    this.lifted = null;
    this.marquee = null;
    this.float = null;
    this.landedFrame = null;
    this.trail = null;
    this.leftStanding = null;
    this.setCloneSource(null);
    this.objects = textObjects.filter(isValidTextObject);
    this.undoStack.removeAll();
    this.adopt(canvas);
    return covers;
  }

  undo(): DirtyRect {
    this.leftStanding = null;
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

  /** The canvas with its text. It can be the canvas itself, so only to read. */
  private visible(): Bitmap {
    const { live, objects, textRasterizer } = this;
    if (objects.length === 0 || !textRasterizer) return live;
    const shown = live.clone();
    drawTextObjects(shown, objects, textRasterizer);
    return shown;
  }

  private adopt(canvas: Bitmap): void {
    const { width, height } = this.live;
    if (canvas.width !== width || canvas.height !== height) {
      // These name coordinates that no longer mean what they did.
      this.setCloneSource(null);
      this.marquee = null;
      this.trail = null;
    }
    this.live = canvas;
    this.settled = null;
  }

  /**
   * Put a whole new canvas in place as one undo step, with the text that goes on
   * it. `draw` is part of the step, and works on that text like any other edit.
   */
  private swapCanvas(
    next: Bitmap,
    name: string,
    objects: readonly TextObject[],
    draw?: (canvas: Bitmap) => PixelRect,
  ): PixelRect {
    const { live: old, objects: textBefore } = this;
    const dirty = unionRects(old.bounds, next.bounds);
    this.adopt(next);
    this.objects = objects;
    if (draw) {
      if (objects.length > 0) this.beginPixels();
      const drawn = draw(next);
      if (this.lifted) {
        this.objects = this.lifted.settle(drawn).retained;
        this.lifted = null;
        this.settled = null;
      }
    }
    this.undoStack.record(
      {
        name,
        before: EMPTY_PATCH,
        after: EMPTY_PATCH,
        swap: { canvas: old, dirty },
        ...(textBefore.length > 0 && { textBefore, textAfter: this.objects }),
      },
      // The larger side, so shrinking to a thumbnail does not leave a
      // thumbnail's budget for a history that holds the full canvas.
      Math.max(old.byteCount, next.byteCount),
    );
    return dirty;
  }

  /**
   * Keep one part of the picture. Text wholly inside stays editable. When a box
   * lies across the edge all of it becomes pixels, or the letters cut off would
   * still be in the document for anyone to read.
   */
  private cropTo(area: PixelRect, name: string): PixelRect {
    const inside = intersectRects(area, this.live.bounds);
    const kept = this.objects.filter(({ frame }) => !isEmptyRect(intersectRects(frame, inside)));
    const isWhole = rectsEqual(unionRects(inside, textBounds(kept)), inside);
    return this.swapCanvas(
      cropped(isWhole ? this.live : this.visible(), inside)!,
      name,
      isWhole ? movedText(kept, point(-inside.x, -inside.y)) : [],
    );
  }

  /** Finish what the pointer or a pending shape has in hand. */
  private land(): DirtyRect {
    return unionDirty(this.endStroke(), this.commitPendingShape());
  }
  /** And floating content too. */
  private landAll(): DirtyRect {
    return unionDirty(this.land(), this.commitFloating());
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

  /** Undo what a gesture, or the shape waiting for more, has done so far. */
  private takeBack(gesture: Gesture, pending: PixelRect = EMPTY_RECT): DirtyRect {
    switch (gesture.kind) {
      case 'idle':
        return this.rollBack(pending);
      case 'spotlight':
        return this.rollBack(isEmptyRect(gesture.lit) ? EMPTY_RECT : this.live.bounds);
      case 'region':
        return this.select(gesture.previous);
      case 'press':
        return null;
      case 'resize':
        return this.refloat(gesture.start);
      case 'move': {
        const { lifted, start } = gesture;
        if (!lifted) return this.refloat(start);
        const dirty = unionDirty(this.refloat(null), this.rollBack(lifted.bounds));
        return unionDirty(dirty, this.select(lifted));
      }
      default:
        return this.rollBack(gesture.dirty);
    }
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
    const landed = this.land();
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

  private beginSelecting(at: PixelPoint, operation: SelectionOperation): DirtyRect {
    const { selectionKind } = this.currentSettings;
    const isInstantAlpha = selectionKind === 'instantAlpha';
    const { marquee } = this;
    // Not lifted yet: a click puts nothing in the history. An Instant Alpha
    // region is often most of the canvas, so there a click selects again.
    if (marquee && selectionContains(marquee, at)) {
      this.gesture = { kind: 'press', origin: at, operation: isInstantAlpha ? operation : null };
      return null;
    }
    if (isInstantAlpha) return this.selectInstantAlpha(at, operation);
    const isLasso = selectionKind === 'lasso';
    this.gesture = {
      kind: 'region',
      shape: selectionKind,
      origin: isLasso ? at : this.snapped(at),
      previous: marquee,
      box: null,
      path: isLasso ? [at] : [],
    };
    return this.select(null);
  }

  private dragRegion(
    gesture: Gesture & { kind: 'region' },
    to: PixelPoint,
    constrained: boolean,
  ): DirtyRect {
    const canvas = this.live.bounds;
    if (gesture.shape === 'lasso') {
      if (pointsEqual(gesture.path.at(-1)!, to)) return null;
      gesture.path = [...gesture.path, to];
      return this.select(freeformSelection(gesture.path, canvas));
    }
    const box = rectFromCorners(
      gesture.origin,
      this.dragEnd(gesture.origin, to, constrained, false),
    );
    gesture.box = box;
    if (gesture.shape === 'ellipse') return this.select(ellipseSelection(box, canvas));
    const bounds = intersectRects(box, canvas);
    return this.select(isEmptyRect(bounds) ? null : { bounds, mask: null });
  }

  /** Fill the marquee and put it away, as one undo step. */
  private fillMarquee(name: string, pixel: Rgba8): DirtyRect {
    const region = this.marquee;
    if (!region) return null;
    const dirty = this.commitSingleShot(name, (canvas) => {
      fillSelection(canvas, region, pixel);
      return region.bounds;
    });
    return unionDirty(dirty, this.select(null));
  }

  // Floating content.

  /** Start a resize or a move when the press is on floating content. */
  private grabFloating(at: PixelPoint): boolean {
    const start = this.float;
    if (!start) return false;
    const handle = handleAt(start.frame, at, this.handleTolerance);
    if (handle) {
      const centre = handleCentre(start.frame, handle);
      const offset = point(centre.x - at.x, centre.y - at.y);
      this.gesture = { kind: 'resize', handle, offset, start };
      return true;
    }
    if (!rectContains(start.frame, at)) return false;
    this.gesture = { kind: 'move', grab: at, start, lifted: null };
    return true;
  }

  /** Take new floating content and say what the old and the new cover, handles too. */
  private refloat(next: FloatingSelection | null): DirtyRect {
    const reach = (floating: FloatingSelection | null): DirtyRect =>
      floating && insetRect(floating.frame, -this.handleTolerance);
    const old = this.float;
    this.float = next;
    return unionDirty(reach(old), reach(next));
  }

  private floatContent(content: FloatingSelection): DirtyRect {
    // Handles and arrow keys belong to Select.
    this.updateSettings({ tool: 'select' });
    return unionDirty(this.select(null), this.refloat(content));
  }

  /** Move the marquee's pixels from the canvas into the air. The caller records it. */
  private lift(): DirtyRect {
    const region = this.marquee!;
    this.beginPixels();
    const content = extractSelection(this.live, region)!;
    fillSelection(this.live, region, colourToPixel(this.colours.background));
    const dirty = unionDirty(region.bounds, this.select(null));
    return unionDirty(dirty, this.refloat(floatingAt(content, region.bounds)));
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
    const landed = this.land();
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

  // Freehand.

  private beginFreehand(
    tool: 'pencil' | 'brush' | 'eraser' | 'highlighter' | 'clone',
    at: PixelPoint,
    button: PointerButton,
  ): DirtyRect {
    const settings = this.currentSettings;
    const { shape, size } = nibOf(settings);
    let name = TOOL_INFO[tool].displayName;
    let tip: Tip | 'pencil' = {
      shape,
      size,
      isHard: tool === 'pencil' || !settings.smoothEdges,
    };
    let ink: Recomposite;
    switch (tool) {
      case 'pencil':
        if (size === 1) tip = 'pencil';
        ink = colourInk(colourToPixel(colourForButton(this.colours, button)));
        break;
      case 'brush':
        ink = colourInk(colourToPixel(colourForButton(this.colours, button)));
        break;
      case 'eraser':
        ink = colourInk(colourToPixel(erasureColour(this.colours, button)));
        break;
      case 'highlighter': {
        const own = button === 'primary' ? settings.highlighterColour : null;
        const colour = own ?? colourForButton(this.colours, button);
        ink = colourInk(colourToPixel({ ...colour, alpha: settings.highlighterOpacity }));
        break;
      }
      case 'clone':
        tip = {
          shape: settings.cloneSoftTip ? 'rimmed' : 'round',
          size: settings.brushSize,
          isHard: !settings.cloneSoftTip,
        };
        if (settings.cloneMode === 'soften') {
          name = 'Soften';
          ink = softenInk(settings.brushSize, settings.softenStrength, this.marquee);
          break;
        }
        if (!this.cloneFrom || button === 'secondary') {
          this.setCloneSource(at);
          return null;
        }
        // Fixed by the first stroke and kept, so later strokes stay in line.
        this.cloneShift ??= point(this.cloneFrom.x - at.x, this.cloneFrom.y - at.y);
        ink = cloneInk(this.cloneShift, settings.cloneOpacity, this.marquee);
    }
    this.beginPixels();
    const stroke = new CoverageStroke(this.live, this.before, tip, ink, {
      isSmoothed: tool !== 'pencil',
    });
    const dirty = stroke.to(at);
    const axis = tool === 'clone' ? at : null;
    this.gesture = { kind: 'coverage', name, stroke, axis, dirty };
    return asDirty(dirty);
  }

  private beginSpray(at: PixelPoint, button: PointerButton): DirtyRect {
    const brush = brushOf(this.currentSettings);
    const { sprayDensity: density } = this.currentSettings;
    const colour = colourToPixel(colourForButton(this.colours, button));
    this.beginPixels();
    const dirty = spray(this.live, brush, colour, at, density, this.random);
    this.gesture = { kind: 'spray', brush, colour, density, last: at, dirty };
    return asDirty(dirty);
  }
}

/** What the view repaints for the ants round a selection. */
const antsRect = (selection: Selection | null): DirtyRect =>
  selection && asDirty(insetRect(selection.bounds, -ANTS_REACH));

const isSameObject = (a: TextObject, b: TextObject | undefined): boolean =>
  b !== undefined && textObjectsEqual([a], [b]);

function combined(
  current: Selection | null,
  found: Selection | null,
  operation: SelectionOperation,
): Selection | null {
  if (operation === 'replace') return found;
  if (!current || !found) return operation === 'add' ? (current ?? found) : current;
  return operation === 'add' ? addSelections(current, found) : subtractSelection(current, found);
}

/** Enough to know the same picture again when it comes back from the clipboard. */
function contentKey({ width, height, words }: Bitmap): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < words.length; i++) hash = Math.imul(hash ^ words[i]!, 0x01000193);
  return `${width} ${height} ${hash >>> 0}`;
}

/** `by` further along, toward the side with more room, turning round at 0 and `room`. */
function steppedInside(from: number, by: number, room: number): number {
  if (by === 0 || room <= 0) return from;
  const start = clampInt(from, 0, room);
  const turn = 2 * room;
  const along = (((start + (start * 2 <= room ? by : -by)) % turn) + turn) % turn;
  return along <= room ? along : turn - along;
}

const movedText = (objects: readonly TextObject[], { x, y }: PixelPoint): readonly TextObject[] =>
  objects.map((each) => ({
    ...each,
    frame: { ...each.frame, x: each.frame.x + x, y: each.frame.y + y },
  }));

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
