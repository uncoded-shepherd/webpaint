import type { ClosedAreas, PixelPoint } from '@app/engine';
import { point, selectionContains } from '@app/engine';
import type { Viewport } from './viewport.ts';

// Stripes of the accent color and white: one of the two shows on any page.
const STRIPE = packed(0x26, 0x57, 0xd0, 0xd8);
const BETWEEN = packed(0xff, 0xff, 0xff, 0x90);
const EDGE = packed(0x26, 0x57, 0xd0, 0xff);

/** A pixel as image data holds it. Every machine a browser runs on is little-endian. */
function packed(r: number, g: number, b: number, a: number): number {
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

/** Stripes over the closed-in areas, in screen pixels, so they look the same at any zoom. */
export class ClosedAreaMarks {
  private readonly layer = document.createElement('canvas');
  private areas: ClosedAreas | null = null;
  private view = '';
  private left = 0;
  private top = 0;

  draw(ctx: CanvasRenderingContext2D, areas: ClosedAreas | null, viewport: Viewport): void {
    if (!areas) {
      // As large as the window, and rarely needed.
      if (this.areas) this.layer.width = this.layer.height = 0;
      this.areas = null;
      return;
    }
    const { width, height, scale, originX, originY, dpr } = viewport;
    const view = [width, height, scale, originX, originY, dpr].join();
    if (areas !== this.areas || view !== this.view) {
      this.areas = areas;
      this.view = view;
      this.make(areas, viewport);
    }
    if (this.layer.width > 0) ctx.drawImage(this.layer, this.left, this.top);
  }

  private make({ region }: ClosedAreas, viewport: Viewport): void {
    const { bounds, mask } = region;
    const { scale, originX, originY, dpr } = viewport;
    const left = Math.max(0, Math.round(bounds.x * scale + originX));
    const top = Math.max(0, Math.round(bounds.y * scale + originY));
    const right = Math.min(viewport.width, Math.round((bounds.x + bounds.width) * scale + originX));
    const bottom = Math.min(
      viewport.height,
      Math.round((bounds.y + bounds.height) * scale + originY),
    );
    const width = Math.max(0, right - left);
    const height = Math.max(0, bottom - top);
    Object.assign(this, { left, top });
    this.layer.width = width;
    this.layer.height = height;
    if (width === 0 || height === 0 || !mask) return;

    const line = Math.max(1, Math.round(dpr));
    // One wider all round, so that the edge needs no special case.
    const wide = width + 2 * line;
    const inside = new Uint8Array(wide * (height + 2 * line));
    const columns = Int32Array.from({ length: width }, (_, x) =>
      Math.min(bounds.width - 1, Math.floor((left + x + 0.5 - originX) / scale) - bounds.x),
    );
    for (let y = 0; y < height; y++) {
      const row = Math.floor((top + y + 0.5 - originY) / scale) - bounds.y;
      const from = Math.min(bounds.height - 1, row) * bounds.width;
      const to = (y + line) * wide + line;
      for (let x = 0; x < width; x++) inside[to + x] = mask[from + columns[x]!]!;
    }
    const image = new ImageData(width, height);
    const pixels = new Uint32Array(image.data.buffer);
    const step = 9 * line;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y + line) * wide + line + x;
        if (inside[i] === 0) continue;
        const isEdge =
          (inside[i - line]! &
            inside[i + line]! &
            inside[i - line * wide]! &
            inside[i + line * wide]!) ===
          0;
        const isStripe = (left + x + top + y) % step < 3 * line;
        pixels[y * width + x] = isEdge ? EDGE : isStripe ? STRIPE : BETWEEN;
      }
    }
    this.layer.getContext('2d')?.putImageData(image, 0, 0);
  }
}

/** The pixel of a marked area nearest to a press, `reach` canvas pixels away at most. */
export function closedAreaNear(
  { region }: ClosedAreas,
  at: PixelPoint,
  reach: number,
): PixelPoint | null {
  if (selectionContains(region, at)) return at;
  let nearest: PixelPoint | null = null;
  let best = reach * reach + 1;
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const far = dx * dx + dy * dy;
      if (far >= best) continue;
      const near = point(at.x + dx, at.y + dy);
      if (!selectionContains(region, near)) continue;
      best = far;
      nearest = near;
    }
  }
  return nearest;
}
