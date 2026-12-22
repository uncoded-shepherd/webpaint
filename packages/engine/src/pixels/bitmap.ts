import type { PixelPoint, PixelRect } from './geometry.ts';
import { EMPTY_RECT, intersectRects, isEmptyRect, pixelRect, rectArea } from './geometry.ts';
import type { Rgba8 } from './rgba.ts';
import { CLEAR, WHITE, compositeOver } from './rgba.ts';

/** Pixels lifted out of a bitmap, row by row, with the rect they came from. */
export interface PixelPatch {
  readonly rect: PixelRect;
  readonly pixels: Uint32Array;
}

/**
 * Premultiplied sRGB RGBA8, row stride `width * 4`, no padding.
 *
 * `data` and `words` are two views of one buffer: bytes for the outside world,
 * whole pixels for the engine's own loops. Unlike the reference's value type a
 * Bitmap is shared by reference; `clone()` is the copy.
 */
export class Bitmap {
  static readonly maximumDimension = 20_000;
  static readonly maximumPixelCount = 33_554_432;

  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray<ArrayBuffer>;
  readonly words: Uint32Array<ArrayBuffer>;

  static isSizeSupported(width: number, height: number): boolean {
    return (
      Number.isInteger(width) &&
      Number.isInteger(height) &&
      width > 0 &&
      height > 0 &&
      width <= Bitmap.maximumDimension &&
      height <= Bitmap.maximumDimension &&
      width * height <= Bitmap.maximumPixelCount
    );
  }

  constructor(width: number, height: number, fill: Rgba8 = WHITE, buffer?: ArrayBuffer) {
    if (!Bitmap.isSizeSupported(width, height)) {
      throw new RangeError(`An image of ${width} x ${height} pixels is not supported.`);
    }
    if (buffer && buffer.byteLength !== width * height * 4) {
      throw new RangeError('The pixel buffer does not match the image size.');
    }
    this.width = width;
    this.height = height;
    const storage = buffer ?? new ArrayBuffer(width * height * 4);
    this.words = new Uint32Array(storage);
    this.data = new Uint8ClampedArray(storage);
    if (!buffer && fill !== CLEAR) this.words.fill(fill);
  }

  /** Adopt a buffer of premultiplied pixels without copying it (worker transfer). */
  static fromBuffer(width: number, height: number, buffer: ArrayBuffer): Bitmap {
    return new Bitmap(width, height, CLEAR, buffer);
  }

  get bounds(): PixelRect {
    return { x: 0, y: 0, width: this.width, height: this.height };
  }

  get byteCount(): number {
    return this.data.byteLength;
  }

  clone(): Bitmap {
    return new Bitmap(this.width, this.height, CLEAR, this.words.buffer.slice(0));
  }

  equals(other: Bitmap): boolean {
    if (this.width !== other.width || this.height !== other.height) return false;
    const { words } = this;
    for (let i = 0; i < words.length; i++) if (words[i] !== other.words[i]) return false;
    return true;
  }

  contains(p: PixelPoint): boolean {
    return p.x >= 0 && p.x < this.width && p.y >= 0 && p.y < this.height;
  }

  /** The pixel at a point, or `undefined` off the canvas. */
  pixelAt(x: number, y: number): Rgba8 | undefined {
    return x >= 0 && x < this.width && y >= 0 && y < this.height
      ? this.words[y * this.width + x]
      : undefined;
  }

  setPixel(x: number, y: number, pixel: Rgba8): void {
    if (x >= 0 && x < this.width && y >= 0 && y < this.height) {
      this.words[y * this.width + x] = pixel;
    }
  }

  extract(rect: PixelRect): PixelPatch {
    const clipped = intersectRects(rect, this.bounds);
    if (isEmptyRect(clipped)) return { rect: EMPTY_RECT, pixels: new Uint32Array(0) };
    const pixels = new Uint32Array(rectArea(clipped));
    for (let row = 0; row < clipped.height; row++) {
      const start = (clipped.y + row) * this.width + clipped.x;
      pixels.set(this.words.subarray(start, start + clipped.width), row * clipped.width);
    }
    return { rect: clipped, pixels };
  }

  isOpaque(rect: PixelRect): boolean {
    const clipped = intersectRects(rect, this.bounds);
    for (let y = clipped.y; y < clipped.y + clipped.height; y++) {
      const start = y * this.width + clipped.x;
      for (let i = start; i < start + clipped.width; i++) {
        if (this.words[i]! >>> 24 !== 255) return false;
      }
    }
    return true;
  }

  /**
   * Put a patch back. It is addressed from its own origin, so a rect hanging off
   * the canvas edge reads from the matching offset rather than from row 0.
   */
  restorePatch(patch: PixelPatch): void {
    if (patch.pixels.length !== rectArea(patch.rect)) return;
    this.copyRows(patch.rect, patch.pixels, patch.rect.width, patch.rect);
  }

  /** Copy one rect across from a bitmap in the same coordinates. */
  restoreFrom(source: Bitmap, rect: PixelRect): void {
    this.copyRows(intersectRects(rect, source.bounds), source.words, source.width, { x: 0, y: 0 });
  }

  private copyRows(
    rect: PixelRect,
    source: Uint32Array,
    sourceWidth: number,
    origin: PixelPoint,
  ): void {
    const clipped = intersectRects(rect, this.bounds);
    for (let y = clipped.y; y < clipped.y + clipped.height; y++) {
      const from = (y - origin.y) * sourceWidth + clipped.x - origin.x;
      this.words.set(source.subarray(from, from + clipped.width), y * this.width + clipped.x);
    }
  }

  fill(rect: PixelRect, pixel: Rgba8): void {
    const clipped = intersectRects(rect, this.bounds);
    for (let y = clipped.y; y < clipped.y + clipped.height; y++) {
      const start = y * this.width + clipped.x;
      this.words.fill(pixel, start, start + clipped.width);
    }
  }

  /** Composite a colour over a rect. A fully clear colour erases, as every tool does. */
  blend(rect: PixelRect, pixel: Rgba8): void {
    const alpha = pixel >>> 24;
    if (alpha === 255 || alpha === 0) {
      this.fill(rect, alpha === 0 ? CLEAR : pixel);
      return;
    }
    this.map(rect, (under) => compositeOver(pixel, under));
  }

  fillAll(pixel: Rgba8): void {
    this.words.fill(pixel);
  }

  map(rect: PixelRect, transform: (pixel: Rgba8) => Rgba8): void {
    const clipped = intersectRects(rect, this.bounds);
    const { words } = this;
    for (let y = clipped.y; y < clipped.y + clipped.height; y++) {
      const start = y * this.width + clipped.x;
      for (let i = start; i < start + clipped.width; i++) words[i] = transform(words[i]!);
    }
  }

  /** Source-over another bitmap with its top left at `origin`. */
  composite(other: Bitmap, origin: PixelPoint): void {
    const target = intersectRects(
      pixelRect(origin.x, origin.y, other.width, other.height),
      this.bounds,
    );
    for (let y = target.y; y < target.y + target.height; y++) {
      let from = (y - origin.y) * other.width + target.x - origin.x;
      const start = y * this.width + target.x;
      for (let i = start; i < start + target.width; i++, from++) {
        const src = other.words[from]!;
        if (src >>> 24 !== 0) this.words[i] = compositeOver(src, this.words[i]!);
      }
    }
  }
}
