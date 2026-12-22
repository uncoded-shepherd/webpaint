import type { Bitmap, PixelRect } from '@app/engine';
import { intersectRects, isEmptyRect, toImageData, unionRects } from '@app/engine';
import type { EditorStore } from '../state/store.ts';
import type { Viewport } from './viewport.ts';

function context(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const found = canvas.getContext('2d');
  if (!found) throw new Error('This browser cannot draw on a canvas.');
  return found;
}

/** Holds a bitmap as a browser canvas and uploads only what changed. */
class ImageCanvas {
  readonly element = document.createElement('canvas');
  private readonly ctx = context(this.element);

  upload(bitmap: Bitmap, rect: PixelRect): void {
    const { width, height } = bitmap;
    const isNew = this.element.width !== width || this.element.height !== height;
    if (isNew) {
      this.element.width = width;
      this.element.height = height;
    }
    const clipped = isNew ? bitmap.bounds : intersectRects(rect, bitmap.bounds);
    if (isEmptyRect(clipped)) return;
    const image = toImageData(bitmap, clipped);
    this.ctx.putImageData(
      new ImageData(image.data, image.width, image.height),
      clipped.x,
      clipped.y,
    );
  }
}

/**
 * Draws the picture into the window: engine pixels into an image canvas the size
 * of the document, and the visible part of that into the viewport canvas. Only
 * dirty rects take either step.
 */
export class Renderer {
  private readonly image = new ImageCanvas();
  private readonly floating = new ImageCanvas();
  private floatingBitmap: Bitmap | null = null;
  private readonly ctx: CanvasRenderingContext2D;
  private dirty: PixelRect | null;
  private redrawAll = true;
  /** The text box being edited is drawn by the editor, not here. */
  hiddenTextId: string | undefined;

  constructor(
    readonly canvas: HTMLCanvasElement,
    private readonly store: EditorStore,
    private readonly viewport: Viewport,
  ) {
    this.ctx = context(canvas);
    this.dirty = store.engine.canvas.bounds;
  }

  invalidate(rect: PixelRect): void {
    this.dirty = this.dirty ? unionRects(this.dirty, rect) : rect;
  }
  /** The view moved; the pixels are the same. */
  invalidateView(): void {
    this.redrawAll = true;
  }

  draw(): void {
    const { dirty, viewport, canvas } = this;
    if (canvas.width !== viewport.width || canvas.height !== viewport.height) {
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      this.redrawAll = true;
    }
    if (dirty) {
      const { engine } = this.store;
      const { width, height } = this.image.element;
      if (engine.canvas.width !== width || engine.canvas.height !== height) this.redrawAll = true;
      const visible =
        engine.textObjects.length > 0 ? engine.renderedCanvas(this.hiddenTextId) : engine.canvas;
      this.image.upload(visible, dirty);
      this.dirty = null;
    }
    const whole = { x: 0, y: 0, width: viewport.width, height: viewport.height };
    if (this.redrawAll) this.blit(whole);
    else if (dirty) this.blit(intersectRects(viewport.toDevice(dirty), whole));
    this.redrawAll = false;
  }

  /** Redraw one part of the window. Whole device pixels, so its edges leave no seam. */
  private blit(area: PixelRect): void {
    if (isEmptyRect(area)) return;
    const { ctx, viewport } = this;
    const { scale, originX, originY } = viewport;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.save();
    ctx.beginPath();
    ctx.rect(area.x, area.y, area.width, area.height);
    ctx.clip();
    ctx.clearRect(area.x, area.y, area.width, area.height);
    ctx.setTransform(scale, 0, 0, scale, originX, originY);
    // Every pixel is itself from 100% up. Below that several share one, and are averaged.
    ctx.imageSmoothingEnabled = scale < 1;
    ctx.imageSmoothingQuality = 'high';
    // Two pixels more than the area, for the averaging at its edges.
    const x = Math.floor((area.x - originX) / scale) - 2;
    const y = Math.floor((area.y - originY) / scale) - 2;
    const source = intersectRects(
      {
        x,
        y,
        width: Math.ceil(area.width / scale) + 5,
        height: Math.ceil(area.height / scale) + 5,
      },
      { x: 0, y: 0, width: this.image.element.width, height: this.image.element.height },
    );
    if (!isEmptyRect(source)) {
      const { x: sx, y: sy, width: sw, height: sh } = source;
      ctx.drawImage(this.image.element, sx, sy, sw, sh, sx, sy, sw, sh);
    }
    this.blitFloating();
    ctx.restore();
  }

  private blitFloating(): void {
    const { floating } = this.store.engine;
    if (!floating) {
      this.floatingBitmap = null;
      return;
    }
    const { bitmap, frame } = floating;
    if (bitmap !== this.floatingBitmap) {
      this.floating.upload(bitmap, bitmap.bounds);
      this.floatingBitmap = bitmap;
    }
    if (bitmap.width !== frame.width || bitmap.height !== frame.height)
      this.ctx.imageSmoothingEnabled = true;
    this.ctx.drawImage(this.floating.element, frame.x, frame.y, frame.width, frame.height);
  }
}
