import type { PixelSize } from '@app/engine';
import type { CanvasHandle } from './canvasResize.ts';
import { CANVAS_HANDLES, CANVAS_HANDLE_NAMES, nudgedSize, sizeText } from './canvasResize.ts';
import type { Viewport } from './viewport.ts';

/** What the handles ask of the view. */
export interface HandleHost {
  readonly viewport: Viewport;
  /** The size being chosen, or null. */
  readonly resizeTo: PixelSize | null;
  /** A press is going on: the keys leave the size alone. */
  readonly isBusy: boolean;
  canvasSize(): PixelSize;
  previewResize(handle: CanvasHandle, size: PixelSize, by: 'keys'): void;
  /** Apply the size being chosen, or forget it. */
  endResize(applies: boolean): void;
  readonly isResizingByKeys: boolean;
}

/** The attribute that marks a handle, for the pointer code to find it under a press. */
export const HANDLE_ATTRIBUTE = 'data-canvas-handle';

export function handleUnder(target: EventTarget | null): CanvasHandle | null {
  if (!(target instanceof Element)) return null;
  const found = target.closest(`[${HANDLE_ATTRIBUTE}]`)?.getAttribute(HANDLE_ATTRIBUTE);
  return CANVAS_HANDLES.find((handle) => handle === found) ?? null;
}

/**
 * Buttons beside the picture's edges, after the canvas in the Tab order. They lie
 * wholly outside the picture, so a stroke that starts on its edge is a stroke. The
 * presses are the pointer code's, which knows about pens, palms and pinches.
 */
export class CanvasHandles {
  private readonly box: HTMLElement;
  private readonly buttons = new Map<CanvasHandle, HTMLButtonElement>();
  /** Tells a screen reader the size the keys have chosen. */
  private readonly said: HTMLElement;
  private readonly stop = new AbortController();

  constructor(
    host: HTMLElement,
    private readonly view: HandleHost,
  ) {
    const { signal } = this.stop;
    this.box = document.createElement('div');
    this.box.className = 'canvas-handles';
    for (const handle of CANVAS_HANDLES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'canvas-handle';
      button.setAttribute(HANDLE_ATTRIBUTE, handle);
      button.setAttribute('aria-label', CANVAS_HANDLE_NAMES[handle]);
      button.title = 'Drag to change the canvas size';
      button.addEventListener('keydown', (event) => this.onKey(handle, event), { signal });
      button.addEventListener(
        'blur',
        () => {
          if (this.view.isResizingByKeys) this.view.endResize(false);
        },
        { signal },
      );
      this.buttons.set(handle, button);
      this.box.append(button);
    }
    this.said = document.createElement('span');
    this.said.className = 'unseen';
    this.said.setAttribute('role', 'status');
    this.box.append(this.said);
    host.append(this.box);
  }

  dispose(): void {
    this.stop.abort();
    this.box.remove();
  }

  /** Once a frame, beside the edges of the picture or of the size being chosen. */
  place(isShown: boolean): void {
    this.box.hidden = !isShown;
    if (!isShown) {
      if (this.view.isResizingByKeys) this.view.endResize(false);
      return;
    }
    const size = this.view.resizeTo ?? this.view.canvasSize();
    const { left, top, right, bottom } = this.view.viewport.edgesOf(size);
    const at: Record<CanvasHandle, readonly [number, number]> = {
      right: [right, (top + bottom) / 2],
      bottom: [(left + right) / 2, bottom],
      bottomRight: [right, bottom],
    };
    for (const [handle, button] of this.buttons) {
      const [x, y] = at[handle];
      button.style.transform = `translate(${x}px, ${y}px)`;
    }
    this.box.dataset.resizing = this.view.resizeTo ? 'true' : 'false';
  }

  private onKey(handle: CanvasHandle, event: KeyboardEvent): void {
    const { view } = this;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Enter' || event.key === 'Escape') {
      if (!view.isResizingByKeys) return;
      event.preventDefault();
      view.endResize(event.key === 'Enter');
      this.said.textContent = '';
      return;
    }
    if (view.isBusy) return;
    const next = nudgedSize(handle, view.resizeTo ?? view.canvasSize(), event.key, event.shiftKey);
    if (!next) return;
    event.preventDefault();
    view.previewResize(handle, next, 'keys');
    this.said.textContent = `${sizeText(next)}. Enter applies it, Escape keeps the old size.`;
  }
}
