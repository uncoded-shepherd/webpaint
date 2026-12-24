import type { PixelPoint, PixelSize, PointerButton, RectHandle } from '@app/engine';
import { handleAt, rectContains, selectionContains, unionDirty } from '@app/engine';
import { handleUnder } from './canvasHandles.ts';
import type { CanvasHandle } from './canvasResize.ts';
import { CANVAS_HANDLE_CURSORS, draggedSize } from './canvasResize.ts';
import { closedAreaNear } from './closedAreaMarks.ts';
import type { CanvasView, CanvasViewOptions } from './canvasView.ts';
import type { PageEdge } from './pageEdges.ts';
import { pageEdgeUnder } from './pageEdges.ts';

type Mode =
  | { readonly kind: 'idle' }
  | { readonly kind: 'stroke' }
  | { readonly kind: 'text' }
  /** The right button is down and has not moved: a menu, or a stroke in Color 2. */
  | { readonly kind: 'rightPress'; readonly event: PointerEvent }
  /** On a closed-in area that is marked: a tap clears it, a drag is a stroke. */
  | { readonly kind: 'areaPress'; readonly event: PointerEvent; readonly area: PixelPoint }
  /** A finger, where a press cannot be taken back: a tap does it, a second finger does not. */
  | { readonly kind: 'touchPress'; readonly event: PointerEvent; readonly clicks: number }
  /** On a page button at the edge: a tap turns the page, a drag is a stroke. */
  | { readonly kind: 'edgePress'; readonly event: PointerEvent; readonly edge: PageEdge }
  | { readonly kind: 'pan'; x: number; y: number }
  /** A handle beside the picture: `grab` is where it was taken, in canvas pixels. */
  | {
      readonly kind: 'resize';
      readonly handle: CanvasHandle;
      readonly from: PixelSize;
      readonly grab: { readonly x: number; readonly y: number };
      last: { readonly clientX: number; readonly clientY: number };
    }
  | { readonly kind: 'pinch'; x: number; y: number; distance: number };

const IDLE: Mode = { kind: 'idle' };
/** A right press that moves further than this, in CSS pixels, is a stroke. */
const DRAG_THRESHOLD = 2;
/** The same on a closed-in area, where an unsteady hand means a tap. */
const TAP = { mouse: 4, touch: 10 };
/** How far beside a small area a press still means it, in CSS pixels. */
const AREA_REACH = { mouse: 2, touch: 12 };
const SPRAY_INTERVAL = 1000 / 30;
/** Window pixels a hand may wander between two clicks. */
const STILL = 5;
const DOUBLE_CLICK = 400;

const HANDLE_CURSORS: Readonly<Record<RectHandle, string>> = {
  topLeft: 'nwse-resize',
  bottomRight: 'nwse-resize',
  topRight: 'nesw-resize',
  bottomLeft: 'nesw-resize',
  top: 'ns-resize',
  bottom: 'ns-resize',
  left: 'ew-resize',
  right: 'ew-resize',
};

/** Not in every type library yet, and only Safari sends it. */
interface GestureEvent extends UIEvent {
  readonly scale: number;
  readonly clientX: number;
  readonly clientY: number;
}

/** Turns pointers and the wheel into engine calls, in whole canvas pixels. */
export class PointerInput {
  private mode: Mode = IDLE;
  private activePointer = -1;
  private readonly touches = new Map<number, { x: number; y: number }>();
  private isSpaceHeld = false;
  private isShiftHeld = false;
  private isOverHandle = false;
  private sprayFrame = 0;
  private lastClick = { time: 0, x: 0, y: 0, count: 0 };
  private gestureScale = 1;
  private readonly stop = new AbortController();

  constructor(
    private readonly host: HTMLElement,
    private readonly view: CanvasView,
    private readonly options: CanvasViewOptions,
  ) {
    const { signal } = this.stop;
    const on = <K extends keyof HTMLElementEventMap>(
      name: K,
      handler: (event: HTMLElementEventMap[K]) => void,
    ): void => {
      host.addEventListener(name, handler, { signal, passive: false });
    };
    on('pointerdown', this.onDown);
    on('pointermove', this.onMove);
    on('pointerup', this.onUp);
    on('pointercancel', this.onCancel);
    on('lostpointercapture', this.onCancel);
    on('pointerleave', () => {
      if (this.mode.kind === 'idle') this.view.setPointer(null);
    });
    on('wheel', this.onWheel);
    // Every menu here is our own: opened on release, once it is clear the press
    // was not a stroke.
    on('contextmenu', (event) => {
      event.preventDefault();
    });
    // The middle button would start the browser's own scrolling.
    on('mousedown', (event) => {
      if (event.button === 1) event.preventDefault();
    });
    for (const name of ['gesturestart', 'gesturechange', 'gestureend']) {
      host.addEventListener(name, this.onGesture as EventListener, { signal, passive: false });
    }
    window.addEventListener('keydown', this.onKey, { signal });
    window.addEventListener('keyup', this.onKey, { signal });
    window.addEventListener('blur', this.onBlur, { signal });
    this.showCursor();
  }

  dispose(): void {
    this.stopSpraying();
    this.stop.abort();
  }

  /** While panning, the ring would promise a mark that will not be made. */
  get showsRing(): boolean {
    if (this.isOverArea || this.isOverHandle) return false;
    const { kind } = this.mode;
    return !this.isSpaceHeld && kind !== 'pan' && kind !== 'pinch' && kind !== 'resize';
  }
  /** Where a press clears a closed-in area and draws nothing. */
  private get isOverArea(): boolean {
    const { store, pointer } = this.view;
    const { closedAreas } = store.engine;
    if (!closedAreas || !pointer || this.mode.kind === 'stroke') return false;
    return selectionContains(closedAreas.region, pointer);
  }
  get isBusy(): boolean {
    return this.mode.kind !== 'idle';
  }
  /** Busy with something other than a press on a page button, which may yet be a tap. */
  get isAtWork(): boolean {
    return this.mode.kind !== 'idle' && this.mode.kind !== 'edgePress';
  }

  /** Escape: forget the press; the engine is told by the caller. */
  abandon(): void {
    this.stopSpraying();
    this.view.textLayer?.cancel();
    // Whatever button is still down no longer means anything until it is released.
    this.mode = IDLE;
    this.showCursor();
  }

  showCursor(): void {
    this.host.style.cursor = this.cursor();
  }

  private cursor(): string {
    if (this.mode.kind === 'pan') return 'grabbing';
    if (this.mode.kind === 'resize') return CANVAS_HANDLE_CURSORS[this.mode.handle];
    if (this.isSpaceHeld) return 'grab';
    const { engine } = this.view.store;
    const { pointer } = this.view;
    if (pointer) {
      if (this.isOverArea) return 'pointer';
      if (engine.resizingHandle) return HANDLE_CURSORS[engine.resizingHandle];
      if (engine.isMovingContent) return 'grabbing';
      const { floating, selection, settings } = engine;
      if (floating) {
        const handle = handleAt(floating.frame, pointer, this.view.handleTolerance);
        if (handle) return HANDLE_CURSORS[handle];
        if (rectContains(floating.frame, pointer)) return 'move';
      }
      const text = this.view.textLayer?.cursorAt(pointer);
      if (text) return text;
      if (
        settings.tool === 'select' &&
        settings.selectionKind !== 'instantAlpha' &&
        selection &&
        rectContains(selection.bounds, pointer)
      ) {
        return 'move';
      }
    }
    return 'crosshair';
  }

  private place(event: { clientX: number; clientY: number }): { x: number; y: number } {
    const box = this.host.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }
  private pixel(event: { clientX: number; clientY: number }): PixelPoint {
    const { x, y } = this.place(event);
    return this.view.viewport.toCanvas(x, y);
  }

  private readonly onDown = (event: PointerEvent): void => {
    if (event.target instanceof Element && event.target.closest('[data-over-canvas]')) return;
    if (event.pointerType === 'touch') {
      this.touches.set(event.pointerId, this.place(event));
      if (this.touches.size === 2) {
        // The hand that holds the pen rests on the glass. It must not end the stroke.
        const isAtWork = this.mode.kind !== 'idle' && this.mode.kind !== 'pinch';
        if (isAtWork && !this.touches.has(this.activePointer)) return;
        this.beginPinch();
        return;
      }
      if (this.touches.size > 2) return;
    }
    // The hand often lands before its pen does. Whatever it began, the pen goes first.
    const isByHand = this.mode.kind === 'pinch' || this.touches.has(this.activePointer);
    if (event.pointerType === 'pen' && isByHand) this.dropPress();
    if (this.mode.kind !== 'idle') return;
    // Keeps the focus where it is put below, and stops a text selection.
    event.preventDefault();
    const clicks = this.countClick(event);
    if (event.button > 2) return;
    // Beside the picture, where nothing could be drawn anyway. Space still pans.
    const handle = handleUnder(event.target);
    if (handle && !this.isSpaceHeld && event.button !== 1) {
      if (event.button === 0 && !event.ctrlKey && !event.altKey) this.beginResize(event, handle);
      return;
    }
    this.activePointer = event.pointerId;
    try {
      this.host.setPointerCapture(event.pointerId);
    } catch {
      // The pointer is already gone, or was made by a script.
    }
    const edge = pageEdgeUnder(event.target);
    if (edge && event.button === 0 && !event.ctrlKey && !event.altKey && !this.isSpaceHeld) {
      this.mode = { kind: 'edgePress', event, edge };
      this.view.refreshOverlay();
    } else if (
      event.button === 0 &&
      !this.isSpaceHeld &&
      !rectContains(this.view.store.engine.canvas.bounds, this.pixel(event)) &&
      this.options.pressBeside?.(this.pixel(event)) === true
    ) {
      // On another page of the column: that page comes in, and the press is spent.
      this.mode = IDLE;
    } else if (event.button === 1) {
      this.beginPan(event);
    } else if (
      event.button === 2 ||
      (event.ctrlKey &&
        event.button === 0 &&
        !this.view.textLayer?.takesCtrlDrag(this.pixel(event)))
    ) {
      this.mode = { kind: 'rightPress', event };
    } else {
      const area = this.closedAreaAt(event);
      if (area) this.mode = { kind: 'areaPress', event, area };
      else if (this.mustWait(event)) this.mode = { kind: 'touchPress', event, clicks };
      else this.begin(event, 'primary', clicks);
    }
  };

  /** Whether this finger would do at once what a pinch could not take back. */
  private mustWait(event: PointerEvent): boolean {
    if (event.pointerType !== 'touch' || this.isSpaceHeld) return false;
    const { engine } = this.view.store;
    // A press beside a pasted picture lands it.
    if (engine.floating) return !this.isOnFloating(this.pixel(event));
    const { tool } = engine.settings;
    return engine.hasPendingShape || tool === 'fill' || tool === 'badge' || tool === 'eyedropper';
  }

  private isOnFloating(at: PixelPoint): boolean {
    const { view } = this;
    const { floating } = view.store.engine;
    return (
      floating !== null &&
      (rectContains(floating.frame, at) ||
        handleAt(floating.frame, at, view.handleTolerance) !== null)
    );
  }

  private clearArea(at: PixelPoint): void {
    const { view, options } = this;
    // Typing is no step yet, and taking the last step back would take it along.
    if (!options.text.finishEditing()) return;
    view.focus();
    view.commit(view.store.engine.clearClosedAreas(at));
  }

  private closedAreaAt(event: PointerEvent): PixelPoint | null {
    const { store, viewport } = this.view;
    const { closedAreas } = store.engine;
    if (!closedAreas || this.isSpaceHeld || event.altKey) return null;
    const reach = AREA_REACH[event.pointerType === 'touch' ? 'touch' : 'mouse'];
    return closedAreaNear(closedAreas, this.pixel(event), Math.round(reach / viewport.zoom));
  }

  private readonly onMove = (event: PointerEvent): void => {
    if (this.touches.has(event.pointerId)) {
      this.touches.set(event.pointerId, this.place(event));
      if (this.mode.kind === 'pinch') {
        this.movePinch(this.mode);
        return;
      }
    }
    if (this.mode.kind !== 'idle' && event.pointerId !== this.activePointer) return;
    const at = this.pixel(event);
    this.isShiftHeld = event.shiftKey;
    const { mode, view } = this;
    if (mode.kind === 'resize') {
      mode.last = { clientX: event.clientX, clientY: event.clientY };
      this.moveResize(mode);
      return;
    }
    this.isOverHandle = handleUnder(event.target) !== null || pageEdgeUnder(event.target) !== null;

    if (mode.kind === 'rightPress') {
      const { clientX, clientY, ctrlKey, button } = mode.event;
      const distance = Math.hypot(event.clientX - clientX, event.clientY - clientY);
      // Ctrl and click is always the menu, however unsteady the hand.
      if (distance <= DRAG_THRESHOLD || (ctrlKey && button === 0)) return;
      this.mode = IDLE;
      this.begin(mode.event, 'secondary', 1);
      if (this.isStroking()) this.extend(event, at);
      return;
    }
    if (mode.kind === 'areaPress' || mode.kind === 'touchPress' || mode.kind === 'edgePress') {
      const { clientX, clientY, pointerType } = mode.event;
      const distance = Math.hypot(event.clientX - clientX, event.clientY - clientY);
      if (distance <= TAP[pointerType === 'touch' ? 'touch' : 'mouse']) return;
      this.mode = IDLE;
      this.begin(mode.event, 'primary', 1);
      if (this.isStroking()) this.extend(event, at);
      return;
    }
    view.setPointer(at);
    switch (mode.kind) {
      case 'pan':
        view.panBy(event.clientX - mode.x, event.clientY - mode.y);
        mode.x = event.clientX;
        mode.y = event.clientY;
        return;
      case 'text':
        view.textLayer?.move(at, event);
        view.refreshOverlay();
        return;
      case 'stroke':
        this.extend(event, at);
        return;
      default:
        this.hover(at);
    }
  };

  private hover(at: PixelPoint): void {
    const { view } = this;
    const { engine } = view.store;
    const { tool, shapeKind } = engine.settings;
    if (tool === 'shape' && shapeKind === 'polygon' && engine.hasPendingShape) {
      view.commitVisual(engine.previewPolygon(at));
    }
    this.showCursor();
  }

  private readonly onUp = (event: PointerEvent): void => {
    this.touches.delete(event.pointerId);
    if (this.mode.kind === 'pinch') {
      this.liftFromPinch();
      return;
    }
    if (event.pointerId !== this.activePointer) return;
    if (this.mode.kind === 'touchPress') {
      const { event: press, clicks } = this.mode;
      this.mode = IDLE;
      this.begin(press, 'primary', clicks);
    }
    // Each button reports its own release; the one that began the press ends it.
    const { mode, view } = this;
    this.activePointer = -1;
    this.mode = IDLE;
    this.stopSpraying();
    // A drag is not the first half of a double click.
    const { x, y } = this.lastClick;
    if (Math.hypot(event.clientX - x, event.clientY - y) >= STILL) this.lastClick.time = -Infinity;
    const at = this.pixel(event);
    if (mode.kind === 'rightPress') {
      view.setPointer(at);
      this.options.onContextMenu(event.clientX, event.clientY);
    } else if (mode.kind === 'areaPress') {
      this.clearArea(mode.area);
    } else if (mode.kind === 'edgePress') {
      this.options.onPageEdge(mode.edge);
    } else if (mode.kind === 'text') {
      view.textLayer?.release(at, event);
      view.refreshOverlay();
    } else if (mode.kind === 'stroke') {
      this.endStroke(at, event.shiftKey);
    } else if (mode.kind === 'resize') {
      view.endResize(true);
    }
    if (event.pointerType === 'touch') view.setPointer(null);
    this.showCursor();
  };

  /** The browser took the pointer away: keep what was drawn, as if it had been released. */
  private readonly onCancel = (event: PointerEvent): void => {
    this.touches.delete(event.pointerId);
    if (this.mode.kind === 'pinch') this.liftFromPinch();
    else if (event.pointerId === this.activePointer) this.finishPress();
  };

  /** Keep what was drawn. The button may still be down, but means nothing any more. */
  finishPress(): void {
    const { mode, view } = this;
    if (mode.kind === 'idle') return;
    this.activePointer = -1;
    this.mode = IDLE;
    this.stopSpraying();
    if (mode.kind === 'stroke') this.endStroke();
    if (mode.kind === 'text') view.textLayer?.cancel();
    // A size is only chosen by letting go of the handle.
    if (mode.kind === 'resize') view.endResize(false);
    this.showCursor();
  }

  private beginResize(event: PointerEvent, handle: CanvasHandle): void {
    const { view } = this;
    this.activePointer = event.pointerId;
    try {
      this.host.setPointerCapture(event.pointerId);
    } catch {
      // The pointer is already gone, or was made by a script.
    }
    const { width, height } = view.canvasSize();
    const { x, y } = this.place(event);
    this.mode = {
      kind: 'resize',
      handle,
      from: { width, height },
      grab: view.viewport.toCanvasExact(x, y),
      last: { clientX: event.clientX, clientY: event.clientY },
    };
    this.isShiftHeld = event.shiftKey;
    view.store.tuckOptions();
    view.previewResize(handle, { width, height }, 'pointer');
    this.showCursor();
  }

  private moveResize(mode: Extract<Mode, { kind: 'resize' }>): void {
    const { view } = this;
    const { x, y } = this.place(mode.last);
    const now = view.viewport.toCanvasExact(x, y);
    const { handle, from, grab } = mode;
    const size = draggedSize(handle, from, now.x - grab.x, now.y - grab.y, this.isShiftHeld);
    view.previewResize(handle, size, 'pointer');
  }

  private endStroke(at?: PixelPoint, isConstrained = false): void {
    const { view } = this;
    const { engine } = view.store;
    // A finished marquee is no change to the picture.
    const isEdit = engine.settings.tool !== 'select' || engine.isMovingContent;
    const dirty = engine.endStroke(at, isConstrained);
    if (isEdit) view.commit(dirty);
    else view.commitVisual(dirty);
  }

  private isStroking(): boolean {
    return this.mode.kind === 'stroke';
  }

  private begin(event: PointerEvent, button: PointerButton, clicks: number): void {
    const { view, options } = this;
    const { store } = view;
    const { engine } = store;
    const at = this.pixel(event);
    if (this.isSpaceHeld) {
      this.beginPan(event);
      return;
    }
    const overText = view.textLayer;
    const { tool, selectionKind, shapeKind } = engine.settings;
    const isOverFloating = this.isOnFloating(at);
    // The text layer goes first: a press inside the open box is its own.
    if (!isOverFloating && button === 'primary' && overText?.press(at, event)) {
      view.setPointer(at);
      this.mode = { kind: 'text' };
      return;
    }
    if (!options.text.finishEditing()) return;
    view.focus();
    store.tuckOptions();
    view.setPointer(at);

    // Alt samples with any tool. Instant Alpha has its own use for it.
    const isInstantAlpha = tool === 'select' && selectionKind === 'instantAlpha';
    if (event.altKey && tool !== 'eyedropper' && !isInstantAlpha) {
      engine.sampleColour(at, button);
      store.rememberColour(button);
      return;
    }

    engine.handleTolerance = view.handleTolerance;
    const operation = !isInstantAlpha
      ? 'replace'
      : event.shiftKey
        ? 'add'
        : event.altKey
          ? 'subtract'
          : 'replace';
    this.isShiftHeld = event.shiftKey;
    // A lifted selection may be dragged past the edge; only a paste decides otherwise.
    if (!engine.floating) engine.growsToFitFloating = true;
    const wasFloating = engine.floating !== null;
    const dirty = engine.beginStroke(at, button, operation);
    // A press beside floating content lands it, and that is an edit. A marquee is not.
    const hasLanded = wasFloating && engine.floating === null;
    if (tool === 'select' && !hasLanded) view.commitVisual(dirty);
    else view.commit(dirty);
    if (tool === 'eyedropper') store.rememberColour(button);
    if (tool === 'shape' && shapeKind === 'polygon' && clicks > 1) {
      view.commit(engine.closePolygon());
    }
    this.mode = { kind: 'stroke' };
    if (tool === 'spray') this.startSpraying();
    this.showCursor();
  }

  private extend(event: PointerEvent, at: PixelPoint): void {
    const { view } = this;
    const { engine } = view.store;
    const wasFloating = engine.floating !== null;
    let dirty = null;
    // The browser joins fast moves into one event; a smooth stroke wants them all.
    const between = event.getCoalescedEvents?.() ?? [];
    for (const step of between) {
      dirty = unionDirty(dirty, engine.continueStroke(this.pixel(step), event.shiftKey));
    }
    dirty = unionDirty(dirty, engine.continueStroke(at, event.shiftKey));
    if (engine.settings.tool === 'select' && !engine.isMovingContent) view.commitVisual(dirty);
    else view.commit(dirty);
    if (engine.isMovingContent && !wasFloating) this.options.onLift();
    if (engine.isMovingContent || engine.resizingHandle) this.showCursor();
  }

  // The spray can keeps working while the pointer is still. That needs a clock,
  // and the engine has none.

  private startSpraying(): void {
    let last = performance.now();
    const step = (now: number): void => {
      this.sprayFrame = requestAnimationFrame(step);
      if (now - last < SPRAY_INTERVAL) return;
      last = now;
      const { view } = this;
      if (view.pointer) view.commit(view.store.engine.continueStroke(view.pointer));
    };
    this.sprayFrame = requestAnimationFrame(step);
  }
  private stopSpraying(): void {
    cancelAnimationFrame(this.sprayFrame);
  }

  private countClick(event: PointerEvent): number {
    const { lastClick } = this;
    const isNext =
      event.timeStamp - lastClick.time < DOUBLE_CLICK &&
      Math.hypot(event.clientX - lastClick.x, event.clientY - lastClick.y) < STILL;
    this.lastClick = {
      time: event.timeStamp,
      x: event.clientX,
      y: event.clientY,
      count: isNext ? lastClick.count + 1 : 1,
    };
    return this.lastClick.count;
  }

  private beginPan(event: PointerEvent): void {
    this.view.focus();
    this.mode = { kind: 'pan', x: event.clientX, y: event.clientY };
    this.view.refreshOverlay();
    this.showCursor();
  }

  private beginPinch(): void {
    // The first finger had begun to draw. It meant this.
    this.dropPress();
    this.mode = { kind: 'pinch', ...this.pinch() };
  }
  /** Take back what the press has done so far. */
  private dropPress(): void {
    if (this.mode.kind === 'stroke') this.view.commit(this.view.store.engine.cancelStroke());
    if (this.mode.kind === 'text') this.view.textLayer?.cancel();
    if (this.mode.kind === 'resize') this.view.endResize(false);
    this.stopSpraying();
    this.activePointer = -1;
    this.mode = IDLE;
  }
  /** Fingers seldom leave the glass together. */
  private liftFromPinch(): void {
    // One finger left on the glass does not start to draw.
    if (this.touches.size === 0) this.mode = IDLE;
    // Two that are left go on from where they are now.
    else if (this.touches.size > 1) this.mode = { kind: 'pinch', ...this.pinch() };
  }
  private movePinch(mode: { x: number; y: number; distance: number }): void {
    // One finger has no distance to another, and that is not a zoom to nothing.
    if (this.touches.size < 2) return;
    const next = this.pinch();
    this.view.panBy(next.x - mode.x, next.y - mode.y);
    if (mode.distance > 0) this.view.zoomBy(next.distance / mode.distance, next.x, next.y);
    Object.assign(mode, next);
  }
  private pinch(): { x: number; y: number; distance: number } {
    const [a, b] = [...this.touches.values()];
    if (!a || !b) return { x: 0, y: 0, distance: 0 };
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      distance: Math.hypot(a.x - b.x, a.y - b.y),
    };
  }

  private readonly onWheel = (event: WheelEvent): void => {
    // Never the page's own zoom or scroll.
    event.preventDefault();
    const { view, host } = this;
    const { x, y } = this.place(event);
    const unit =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? host.clientHeight
          : 1;
    if (event.ctrlKey || event.metaKey) {
      // A trackpad pinch sends many small steps, a wheel a few large ones.
      const delta = Math.max(-60, Math.min(60, event.deltaY * unit));
      view.zoomBy(Math.exp(-delta * 0.008), x, y);
      return;
    }
    const sideways = event.shiftKey && event.deltaX === 0;
    view.panBy(
      -(sideways ? event.deltaY : event.deltaX) * unit,
      sideways ? 0 : -event.deltaY * unit,
    );
    view.setPointer(view.viewport.toCanvas(x, y));
  };

  /** Safari's trackpad pinch. The other browsers send a wheel with Ctrl. */
  private readonly onGesture = (event: GestureEvent): void => {
    event.preventDefault();
    if (this.touches.size > 0) return;
    if (event.type === 'gesturestart') this.gestureScale = 1;
    if (event.type !== 'gesturechange') return;
    const { x, y } = this.place(event);
    this.view.zoomBy(event.scale / this.gestureScale, x, y);
    this.gestureScale = event.scale;
  };

  private readonly onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Shift' && this.mode.kind === 'stroke') this.constrain(event);
    if (event.key === 'Shift' && this.mode.kind === 'resize') {
      this.isShiftHeld = event.type === 'keydown';
      this.moveResize(this.mode);
    }
    if (event.key !== ' ') return;
    if (event.type === 'keyup') {
      this.setSpace(false);
      return;
    }
    // Space in a field is a space, and on a button it is a press.
    const { target } = event;
    const isControl =
      target instanceof Element &&
      target.closest('input:not([type=range]), textarea, select, button, a, [role=menu], dialog');
    if (isControl || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    this.setSpace(true);
  };

  /** Shift pressed or let go in the middle of a drag counts at once. */
  private constrain(event: KeyboardEvent): void {
    const isHeld = event.type === 'keydown';
    const { pointer, store } = this.view;
    if (isHeld === this.isShiftHeld || !pointer) return;
    this.isShiftHeld = isHeld;
    if (store.engine.settings.tool === 'select' || store.engine.settings.tool === 'shape') {
      this.view.commit(store.engine.continueStroke(pointer, isHeld));
    }
  }

  private setSpace(isHeld: boolean): void {
    if (this.isSpaceHeld === isHeld) return;
    this.isSpaceHeld = isHeld;
    this.view.refreshOverlay();
    this.showCursor();
  }

  private readonly onBlur = (): void => {
    this.setSpace(false);
  };
}
