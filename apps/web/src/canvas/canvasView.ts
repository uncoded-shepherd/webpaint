import type { DirtyRect, PixelPoint, PixelRect, PixelSize } from '@app/engine';
import { rectContains } from '@app/engine';
import type { TextActions, ViewActions } from '../commands/actions.ts';
import type { EditorStore } from '../state/store.ts';
import { CanvasHandles } from './canvasHandles.ts';
import type { CanvasHandle } from './canvasResize.ts';
import { PointerInput } from './input.ts';
import { HANDLE_SIZE, Overlay } from './overlays.ts';
import type { PageEdge } from './pageEdges.ts';
import { PageEdges, edgeLayout } from './pageEdges.ts';
import { Renderer } from './render.ts';
import type { Room } from './viewport.ts';
import { Viewport, nextZoomIn, nextZoomOut } from './viewport.ts';

/** What the status line shows. It is written to the page directly, never through React. */
export interface ViewReadout {
  readonly zoom: number;
  readonly pointer: PixelPoint | null;
  /** Size of the marquee, the region being dragged or the floating content. */
  readonly region: PixelSize | null;
  /** The canvas size a handle is being moved to. */
  readonly resizeTo: PixelSize | null;
}

/** What the text editor adds to the canvas. */
export interface TextLayer {
  /** Takes a press meant for text. True when it did. */
  press(at: PixelPoint, event: PointerEvent): boolean;
  move(at: PixelPoint, event: PointerEvent): void;
  release(at: PixelPoint, event: PointerEvent): void;
  cancel(): void;
  /** The cursor over `at`, or null to leave it to the tool. */
  cursorAt(at: PixelPoint): string | null;
  /** Called once a frame, after the picture. */
  drawOver?(viewport: Viewport): void;
  /** Ctrl and a press, which elsewhere opens the menu, moves the box here. */
  takesCtrlDrag(at: PixelPoint): boolean;
  readonly draftBox: PixelRect | null;
  readonly editingId: string | undefined;
}

export interface CanvasViewOptions {
  readonly store: EditorStore;
  readonly text: TextActions;
  onContextMenu(x: number, y: number): void;
  /** A drag took the selected part off the picture. */
  onLift(): void;
  /** A handle beside the picture was let go of at a new size: Canvas size, as in the menu. */
  onResizeCanvas(size: PixelSize): void;
  /** A tap on a page button at the edge, or Enter on it. */
  onPageEdge(edge: PageEdge): void;
  /** A press beside the picture, in its pixels. True when it was taken, and is no stroke. */
  pressBeside?(at: PixelPoint): boolean;
}

const ANTS_FRAME = 1000 / 30;

/**
 * The canvas on the page: it owns the elements, the zoom and the one animation
 * frame everything is drawn in. Nothing here goes through React.
 */
export class CanvasView implements ViewActions {
  readonly viewport: Viewport;
  readonly store: EditorStore;
  textLayer: TextLayer | null = null;
  private readonly listeners = new Set<(readout: ViewReadout) => void>();
  private pointerAt: PixelPoint | null = null;
  private mounted: Mounted | null = null;
  private frame = 0;
  private overlayDirty = true;
  private readoutDirty = true;
  private antsPhase = 0;
  private antsAt = 0;
  /** Until a zoom is chosen by hand, the picture is refitted as the window changes. */
  private hasChosenZoom = false;
  /** A canvas size being chosen with a handle, not yet applied. */
  private resizing: {
    readonly handle: CanvasHandle;
    readonly size: PixelSize;
    readonly by: 'pointer' | 'keys';
  } | null = null;

  constructor(private readonly options: CanvasViewOptions) {
    this.store = options.store;
    this.viewport = new Viewport(options.store.engine.canvas);
  }

  /** Puts the canvas into `host`. Returns the way to take it out again. */
  mount(host: HTMLElement): () => void {
    const sheet = document.createElement('div');
    sheet.className = 'sheet';
    const picture = document.createElement('canvas');
    picture.className = 'layer picture';
    const over = document.createElement('canvas');
    over.className = 'layer overlay';
    for (const element of [sheet, picture, over]) element.setAttribute('aria-hidden', 'true');
    host.prepend(sheet, picture, over);

    const renderer = new Renderer(picture, this.store, this.viewport);
    const overlay = new Overlay(over, this.viewport);
    const input = new PointerInput(host, this, this.options);
    const handles = new CanvasHandles(host, this);
    const edges = new PageEdges(host, {
      get isAtWork() {
        return input.isAtWork;
      },
      turn: (edge) => {
        this.options.onPageEdge(edge);
      },
    });
    this.mounted = {
      host,
      sheet,
      layers: [picture, over],
      renderer,
      overlay,
      input,
      handles,
      edges,
    };

    const observer = new ResizeObserver(() => {
      this.measure();
    });
    observer.observe(host);
    // A window dragged to another screen changes the density, not the size.
    let density = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    const onDensity = (): void => {
      density.removeEventListener('change', onDensity);
      density = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
      density.addEventListener('change', onDensity);
      this.measure();
    };
    density.addEventListener('change', onDensity);

    const stopDirty = this.store.onDirty((dirty) => {
      renderer.invalidate(dirty);
      this.requestFrame();
    });
    const stopStore = this.store.subscribe(() => {
      this.noteState();
    });
    this.measure();

    return () => {
      stopDirty();
      stopStore();
      observer.disconnect();
      density.removeEventListener('change', onDensity);
      input.dispose();
      handles.dispose();
      edges.dispose();
      this.resizing = null;
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      for (const element of [sheet, picture, over]) element.remove();
      this.mounted = null;
    };
  }

  get host(): HTMLElement | null {
    return this.mounted?.host ?? null;
  }
  get pointer(): PixelPoint | null {
    return this.pointerAt;
  }
  setPointer(at: PixelPoint | null): void {
    const { pointerAt } = this;
    if (at?.x === pointerAt?.x && at?.y === pointerAt?.y) return;
    this.pointerAt = at;
    this.refreshOverlay();
  }

  /** From the app, not from the Tab key, so without the focus ring round the picture. */
  focus(): void {
    const quietly: FocusOptions & { focusVisible: boolean } = {
      preventScroll: true,
      focusVisible: false,
    };
    this.mounted?.host.focus(quietly);
  }

  /** Told of every change of zoom, pointer or region, at most once a frame. */
  onReadout(listener: (readout: ViewReadout) => void): () => void {
    this.listeners.add(listener);
    listener(this.readout());
    return () => this.listeners.delete(listener);
  }

  readout(): ViewReadout {
    const { engine } = this.store;
    return {
      zoom: this.viewport.zoom,
      pointer: this.pointerAt,
      region: engine.floating?.frame ?? engine.activeRegionSize ?? engine.selection?.bounds ?? null,
      resizeTo: this.resizeTo,
    };
  }

  // The canvas handles.

  get resizeTo(): PixelSize | null {
    return this.resizing?.size ?? null;
  }
  get resizeHandle(): CanvasHandle | null {
    return this.resizing?.handle ?? null;
  }
  get isResizingByKeys(): boolean {
    return this.resizing?.by === 'keys';
  }
  canvasSize(): PixelSize {
    return this.store.engine.canvas;
  }
  previewResize(handle: CanvasHandle, size: PixelSize, by: 'pointer' | 'keys'): void {
    const { resizing } = this;
    if (resizing?.handle === handle && resizing.by === by && sameSize(resizing.size, size)) return;
    this.resizing = { handle, size, by };
    this.refreshOverlay();
  }
  /** Apply the size being chosen, or forget it. Either way the handles are free again. */
  endResize(applies: boolean): void {
    const { resizing } = this;
    if (!resizing) return;
    this.resizing = null;
    this.refreshOverlay();
    if (applies && !sameSize(resizing.size, this.canvasSize())) {
      this.options.onResizeCanvas(resizing.size);
    }
  }

  // Zoom.

  zoomIn(): void {
    this.setZoom(nextZoomIn(this.viewport.zoom));
  }
  zoomOut(): void {
    this.setZoom(nextZoomOut(this.viewport.zoom));
  }
  zoomToActualSize(): void {
    this.setZoom(1);
  }
  zoomToFit(): void {
    this.hasChosenZoom = false;
    this.viewport.fit();
    this.refreshView();
  }
  setZoom(zoom: number, x?: number, y?: number): void {
    this.hasChosenZoom = true;
    this.viewport.zoomAt(zoom, x, y);
    this.refreshView();
  }

  /** Continuous zoom about a place in the view, in CSS pixels. */
  zoomBy(factor: number, x: number, y: number): void {
    const { zoom, dpr } = this.viewport;
    this.setZoom(zoom * factor, x * dpr, y * dpr);
  }
  /** CSS pixels. */
  panBy(dx: number, dy: number): void {
    const { dpr } = this.viewport;
    this.viewport.panBy(dx * dpr, dy * dpr);
    this.refreshView();
  }
  scrollTo(axis: 'x' | 'y', start: number): void {
    this.viewport.scrollTo(axis, start);
    this.refreshView();
  }

  // The column of all pages.

  /** Room round the picture to scroll into: the other pages. In its pixels. */
  setAround(room: Room): void {
    this.viewport.setAround(room);
    this.refreshView();
  }
  /** Where the picture's top left goes, device pixels. */
  placeAt(x: number, y: number): void {
    this.viewport.panTo(x, y);
    this.refreshView();
  }
  /** The zoom stays as it is when another page comes in. */
  keepZoom(): void {
    this.hasChosenZoom = true;
  }

  /** Bring content that just arrived into sight. Never called while it is being moved. */
  reveal(rect: PixelRect): void {
    // The canvas may have grown for it in the same step.
    this.viewport.setCanvasSize(this.store.engine.canvas);
    this.viewport.reveal(rect);
    this.refreshView();
  }

  /** A press is going on. */
  get isBusy(): boolean {
    return this.mounted?.input.isBusy ?? false;
  }

  /** The end of a press before its time: what was drawn stays. */
  finishPress(): void {
    this.mounted?.input.finishPress();
  }

  /** Escape: whatever the pointer was doing is over. */
  abandon(): void {
    this.mounted?.input.abandon();
    this.endResize(false);
  }

  /** The canvas pixel under a place on the page; nothing when it is not over the picture. */
  dropPoint(clientX: number, clientY: number): { centredOn?: PixelPoint } {
    const { host } = this;
    if (!host) return {};
    const box = host.getBoundingClientRect();
    const at = this.viewport.toCanvas(clientX - box.left, clientY - box.top);
    return rectContains(this.store.engine.canvas.bounds, at) ? { centredOn: at } : {};
  }

  /** A press must be within half a handle, on screen, whatever the zoom. */
  get handleTolerance(): number {
    return Math.max(1, Math.round((HANDLE_SIZE / 2 + 2) / this.viewport.zoom));
  }

  refreshCursor(): void {
    this.mounted?.input.showCursor();
  }
  refreshOverlay(): void {
    this.overlayDirty = true;
    this.readoutDirty = true;
    this.requestFrame();
  }
  /** Redraw all of the picture, for a change that has no dirty rect. */
  refreshPicture(): void {
    this.mounted?.renderer.invalidate(this.store.engine.canvas.bounds);
    this.refreshOverlay();
  }

  commit(dirty: DirtyRect): void {
    this.store.noteChange(dirty);
    this.refreshOverlay();
  }
  commitVisual(dirty: DirtyRect): void {
    this.store.noteVisualChange(dirty);
    this.refreshOverlay();
  }

  private refreshView(): void {
    this.mounted?.renderer.invalidateView();
    this.refreshOverlay();
  }

  private noteState(): void {
    const { width, height } = this.store.engine.canvas;
    const { canvasSize } = this.viewport;
    if (width !== canvasSize.width || height !== canvasSize.height) {
      this.viewport.setCanvasSize({ width, height });
      if (!this.hasChosenZoom) this.viewport.fit();
      this.mounted?.renderer.invalidateView();
    }
    this.refreshOverlay();
    this.refreshCursor();
  }

  private measure(): void {
    const { mounted, viewport } = this;
    if (!mounted) return;
    const { clientWidth, clientHeight } = mounted.host;
    if (clientWidth === 0 || clientHeight === 0) return;
    const dpr = devicePixelRatio;
    viewport.resize(Math.round(clientWidth * dpr), Math.round(clientHeight * dpr), dpr);
    // One canvas pixel to one device pixel, also when the density is not whole.
    for (const layer of mounted.layers) {
      layer.style.width = `${viewport.width / dpr}px`;
      layer.style.height = `${viewport.height / dpr}px`;
    }
    if (!this.hasChosenZoom) viewport.fit();
    this.refreshView();
    // Now, not in the next frame: the new size has just emptied the layers.
    cancelAnimationFrame(this.frame);
    this.draw(performance.now());
  }

  private requestFrame(): void {
    if (this.frame === 0 && this.mounted) this.frame = requestAnimationFrame(this.draw);
  }

  private readonly draw = (now: number): void => {
    this.frame = 0;
    const { mounted, viewport, store } = this;
    if (!mounted) return;
    const { engine } = store;
    const { renderer, overlay, sheet, host, input, handles, edges } = mounted;
    renderer.hiddenTextId = this.textLayer?.editingId;
    renderer.draw();

    const marches =
      (engine.selection !== null || engine.floating !== null) &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (marches && now - this.antsAt >= ANTS_FRAME) {
      this.antsPhase = (this.antsPhase + 0.8) % 8;
      this.antsAt = now;
      this.overlayDirty = true;
    }
    if (this.overlayDirty) {
      this.overlayDirty = false;
      placeSheet(sheet, viewport);
      overlay.draw(engine, {
        pointer: this.pointerAt,
        showsRing: input.showsRing,
        showsPixelGrid: store.getState().showsPixelGrid,
        antsPhase: this.antsPhase,
        draftBox: this.textLayer?.draftBox ?? null,
        resizeTo: this.resizeTo,
      });
      this.textLayer?.drawOver?.(viewport);
      handles.place(store.getState().showsCanvasHandles);
      edges.place(
        edgeLayout(
          store.getState().page,
          {
            width: viewport.width / viewport.dpr,
            rightInset: viewport.scrollRange('y') ? SCROLL_BAR : 0,
          },
          viewport.edgesOf(engine.canvas),
        ),
      );
      host.dataset.zoom = String(viewport.zoom);
    }
    if (this.readoutDirty) {
      this.readoutDirty = false;
      const readout = this.readout();
      for (const listener of [...this.listeners]) listener(readout);
    }
    if (marches) this.requestFrame();
  };
}

interface Mounted {
  readonly host: HTMLElement;
  readonly sheet: HTMLElement;
  readonly layers: readonly HTMLElement[];
  readonly renderer: Renderer;
  readonly overlay: Overlay;
  readonly input: PointerInput;
  readonly handles: CanvasHandles;
  readonly edges: PageEdges;
}

/** The width of the scroll bar at the right, as in the style sheet. CSS px. */
const SCROLL_BAR = 14;

const sameSize = (a: PixelSize, b: PixelSize): boolean =>
  a.width === b.width && a.height === b.height;

/** The checkerboard and the shadow under the picture. */
function placeSheet(sheet: HTMLElement, viewport: Viewport): void {
  const { originX, originY, scale, dpr, canvasSize } = viewport;
  sheet.style.transform = `translate(${originX / dpr}px, ${originY / dpr}px)`;
  sheet.style.width = `${Math.round(canvasSize.width * scale) / dpr}px`;
  sheet.style.height = `${Math.round(canvasSize.height * scale) / dpr}px`;
}
