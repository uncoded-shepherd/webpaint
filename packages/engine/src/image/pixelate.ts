import type { Bitmap } from '../pixels/bitmap.ts';
import type { PixelRect } from '../pixels/geometry.ts';
import { intersectRects } from '../pixels/geometry.ts';
import { rgba8 } from '../pixels/rgba.ts';

/**
 * A mosaic: every block becomes its average. A presentation effect and not
 * redaction; nothing may promise that it hides a secret.
 */
export function pixelate(bitmap: Bitmap, rect: PixelRect, blockSize: number): PixelRect {
  const region = intersectRects(rect, bitmap.bounds);
  const block = Math.max(2, blockSize);
  const { words, width } = bitmap;
  const right = region.x + region.width;
  const bottom = region.y + region.height;
  for (let y = region.y; y < bottom; y += block) {
    const rowEnd = Math.min(y + block, bottom);
    for (let x = region.x; x < right; x += block) {
      const columnEnd = Math.min(x + block, right);
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let row = y; row < rowEnd; row++) {
        for (let i = row * width + x; i < row * width + columnEnd; i++) {
          const p = words[i]!;
          r += p & 255;
          g += (p >>> 8) & 255;
          b += (p >>> 16) & 255;
          a += p >>> 24;
        }
      }
      const count = (rowEnd - y) * (columnEnd - x);
      bitmap.fill(
        { x, y, width: columnEnd - x, height: rowEnd - y },
        rgba8(r / count, g / count, b / count, a / count),
      );
    }
  }
  return region;
}
