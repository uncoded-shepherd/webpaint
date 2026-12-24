import type { PixelPoint, PixelRect, PixelSize } from '@app/engine';
import { pixelRect, point } from '@app/engine';

export const ZOOM_STEPS = [0.25, 0.5, 1, 2, 4, 8, 16] as const;
/** Pinch and fit may go past the steps, but not to where nothing can be seen. */
export const MINIMUM_ZOOM = 0.02;
export const MAXIMUM_ZOOM = 32;

export const nextZoomIn = (zoom: number): number =>
  ZOOM_STEPS.find((step) => step > zoom + 1e-9) ?? zoom;
export const nextZoomOut = (zoom: number): number =>
  ZOOM_STEPS.findLast((step) => step < zoom - 1e-9) ?? zoom;

/** Space kept round a picture that fits, and how far one that does not can be pushed in. CSS px. */
const FIT_MARGIN = 24;
const OVERSCROLL = 64;

/** Pixels of the picture on each side. */
export interface Room {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}
const NO_ROOM: Room = { left: 0, top: 0, right: 0, bottom: 0 };

/**
 * Where the picture sits in the window. All of it is in device pixels and the
 * origin is whole, so a canvas pixel at an integer scale covers whole device
 * pixels and never shimmers.
 */
export class Viewport {
  /** Device pixels. */
  width = 0;
  height = 0;
  dpr = 1;
  /** Where canvas pixel 0,0 starts, in device pixels. */
  originX = 0;
  originY = 0;
  /** What rounding took from the last pan, or slow scrolling would never get anywhere. */
  private restX = 0;
  private restY = 0;
  private currentZoom = 1;
  private canvas: PixelSize;
  /** More to scroll through round the picture, in its pixels: the other pages of a column. */
  private room: Room = NO_ROOM;

  constructor(canvas: PixelSize) {
    this.canvas = canvas;
  }

  get zoom(): number {
    return this.currentZoom;
  }
  /** Device pixels per canvas pixel. */
  get scale(): number {
    return this.currentZoom * this.dpr;
  }
  get canvasSize(): PixelSize {
    return this.canvas;
  }

  resize(width: number, height: number, dpr: number): void {
    // Keep the middle of the view where it is.
    const { scale } = this;
    const cx = (this.width / 2 - this.originX) / scale;
    const cy = (this.height / 2 - this.originY) / scale;
    const first = this.width === 0;
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    if (first) this.centre();
    else this.place(width / 2 - cx * this.scale, height / 2 - cy * this.scale);
  }

  setCanvasSize(size: PixelSize): void {
    this.canvas = size;
    this.place(this.originX, this.originY);
  }

  /** Room beside the picture that can be scrolled to, in its pixels. */
  setAround(room: Room): void {
    this.room = { ...room };
    this.place(this.originX, this.originY);
  }
  get around(): Room {
    return this.room;
  }

  centre(): void {
    this.place(
      (this.width - this.canvas.width * this.scale) / 2,
      (this.height - this.canvas.height * this.scale) / 2,
    );
  }

  fit(): void {
    const margin = Math.min(FIT_MARGIN * this.dpr, this.width / 16, this.height / 16) * 2;
    const scale = Math.min(
      (this.width - margin) / this.canvas.width,
      (this.height - margin) / this.canvas.height,
    );
    // "Fit" never blows a small picture up.
    this.setZoom(Math.min(1, scale / this.dpr));
    this.centre();
  }

  /** Zoom about a point given in device pixels; without one, about the middle. */
  zoomAt(zoom: number, x = this.width / 2, y = this.height / 2): void {
    const cx = (x - this.originX) / this.scale;
    const cy = (y - this.originY) / this.scale;
    this.setZoom(zoom);
    this.place(x - cx * this.scale, y - cy * this.scale);
  }

  /** Device pixels. */
  panBy(dx: number, dy: number): void {
    const x = this.originX + this.restX + dx;
    const y = this.originY + this.restY + dy;
    this.place(x, y);
    const rest = (wanted: number, got: number): number =>
      Math.abs(wanted - got) < 1 ? wanted - got : 0;
    this.restX = rest(x, this.originX);
    this.restY = rest(y, this.originY);
  }

  panTo(x: number, y: number): void {
    this.place(x, y);
  }

  /**
   * The canvas pixel shown at a place in the view, in CSS pixels. Goes through
   * the middle of the device pixel, because that is where the browser takes the
   * colour from: the pixel seen under the pointer is the pixel that changes.
   */
  toCanvas(x: number, y: number): PixelPoint {
    const at = (css: number, origin: number): number =>
      Math.floor((Math.floor(css * this.dpr) + 0.5 - origin) / this.scale);
    return point(at(x, this.originX), at(y, this.originY));
  }

  /** Where a place in the view, in CSS pixels, lies on the canvas, in fractions of a pixel. */
  toCanvasExact(x: number, y: number): { readonly x: number; readonly y: number } {
    return {
      x: (x * this.dpr - this.originX) / this.scale,
      y: (y * this.dpr - this.originY) / this.scale,
    };
  }

  /** Where the edges of a picture of `size` lie in the view, in CSS pixels, as the sheet shows them. */
  edgesOf(size: PixelSize): {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  } {
    const { originX, originY, scale, dpr } = this;
    return {
      left: originX / dpr,
      top: originY / dpr,
      right: (originX + Math.round(size.width * scale)) / dpr,
      bottom: (originY + Math.round(size.height * scale)) / dpr,
    };
  }

  /** The whole device pixels a canvas rect touches. */
  toDevice(r: PixelRect): PixelRect {
    const left = Math.floor(r.x * this.scale + this.originX);
    const top = Math.floor(r.y * this.scale + this.originY);
    return pixelRect(
      left,
      top,
      Math.ceil((r.x + r.width) * this.scale + this.originX) - left,
      Math.ceil((r.y + r.height) * this.scale + this.originY) - top,
    );
  }

  /** Scroll just enough to show `r` with some room round it. */
  reveal(r: PixelRect, room = 24): void {
    const pad = room * this.dpr;
    const box = this.toDevice(r);
    const shift = (start: number, length: number, view: number): number => {
      if (length + pad * 2 > view) return (view - length) / 2 - start;
      if (start < pad) return pad - start;
      return Math.min(0, view - pad - start - length);
    };
    this.panBy(shift(box.x, box.width, this.width), shift(box.y, box.height, this.height));
  }

  /** What the scroll bars show: start and length of the visible part, 0 to 1. */
  scrollRange(axis: 'x' | 'y'): { start: number; length: number } | null {
    const { view, origin, side, before, after } = this.axis(axis);
    const content = (side + before + after) * this.scale;
    if (content <= view) return null;
    const over = OVERSCROLL * this.dpr;
    const total = content + over * 2;
    return { start: (over + before * this.scale - origin) / total, length: view / total };
  }

  scrollTo(axis: 'x' | 'y', start: number): void {
    const { side, before, after } = this.axis(axis);
    const over = OVERSCROLL * this.dpr;
    const origin =
      over + before * this.scale - start * ((side + before + after) * this.scale + over * 2);
    if (axis === 'x') this.place(origin, this.originY);
    else this.place(this.originX, origin);
  }

  private axis(axis: 'x' | 'y') {
    const { room } = this;
    return axis === 'x'
      ? {
          view: this.width,
          origin: this.originX,
          side: this.canvas.width,
          before: room.left,
          after: room.right,
        }
      : {
          view: this.height,
          origin: this.originY,
          side: this.canvas.height,
          before: room.top,
          after: room.bottom,
        };
  }

  private setZoom(zoom: number): void {
    if (Number.isFinite(zoom)) {
      this.currentZoom = Math.min(MAXIMUM_ZOOM, Math.max(MINIMUM_ZOOM, zoom));
    }
  }

  private place(x: number, y: number): void {
    const over = OVERSCROLL * this.dpr;
    const { room, scale } = this;
    const hold = (origin: number, side: number, before: number, after: number, view: number) => {
      const content = (side + before + after) * scale;
      if (content <= view) return Math.round((view - content) / 2 + before * scale);
      const least = view - (side + after) * scale - over;
      return Math.round(Math.min(over + before * scale, Math.max(least, origin)));
    };
    this.originX = hold(x, this.canvas.width, room.left, room.right, this.width);
    this.originY = hold(y, this.canvas.height, room.top, room.bottom, this.height);
  }
}
