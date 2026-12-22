import type { PixelRect } from './geometry.ts';
import { rectArea } from './geometry.ts';
import { roundAway } from './numbers.ts';

/** The last two are the slanted nibs of a calligraphy pen, `/` and `\`. */
export const BRUSH_SHAPES = ['round', 'square', 'soft', 'slash', 'backslash'] as const;
export type BrushShape = (typeof BRUSH_SHAPES)[number];
/** A pencil is hard, so it has no soft tip. */
export const PENCIL_SHAPES = ['round', 'square', 'slash', 'backslash'] as const;
export type PencilShape = (typeof PENCIL_SHAPES)[number];
type MaskShape = 'round' | 'square' | 'soft';

/** A brush tip and the coverage (0-255) of every pixel under it. */
export class Brush {
  readonly shape: MaskShape;
  readonly size: number;
  /** The pixels the tip reaches, around a stamp at (0, 0). */
  readonly extent: PixelRect;
  readonly mask: Uint8Array;

  constructor(shape: MaskShape = 'round', size = 1) {
    this.shape = shape;
    this.size = Math.max(1, Math.trunc(size));
    this.extent = Brush.extentFor(this.size);
    this.mask = buildMask(shape, this.size, this.extent);
  }

  static readonly pencil = new Brush('square', 1);

  static extentFor(size: number): PixelRect {
    const side = Math.max(1, Math.trunc(size));
    const half = Math.floor(side / 2);
    return { x: 0 - half, y: 0 - half, width: side, height: side };
  }

  coverage(dx: number, dy: number): number {
    const column = dx - this.extent.x;
    const row = dy - this.extent.y;
    if (column < 0 || column >= this.size || row < 0 || row >= this.size) return 0;
    return this.mask[row * this.size + column]!;
  }
}

function buildMask(shape: MaskShape, size: number, extent: PixelRect): Uint8Array {
  const mask = new Uint8Array(rectArea(extent));
  if (size === 1 || shape === 'square') return mask.fill(255);

  // Sample from pixel centres so even and odd diameters both land
  // symmetrically around the stamp origin.
  const radius = size / 2;
  const offset = size % 2 === 0 ? 0.5 : 0;
  const inner = Math.max(0, radius - 1);
  for (let row = 0; row < size; row++) {
    const dy = extent.y + row + offset;
    for (let column = 0; column < size; column++) {
      const dx = extent.x + column + offset;
      const distance = Math.sqrt(dx * dx + dy * dy);
      let coverage: number;
      if (shape !== 'soft') {
        // The spray can reaches a round area; which pixels in it land is the spray
        // raster's decision, step by step, from the density.
        coverage = distance <= radius - 0.25 ? 255 : 0;
      } else if (distance <= inner) coverage = 255;
      else if (distance >= radius) coverage = 0;
      else {
        const t = 1 - (distance - inner) / Math.max(0.0001, radius - inner);
        coverage = Math.max(0, Math.min(255, roundAway(t * 255)));
      }
      mask[row * size + column] = coverage;
    }
  }
  return mask;
}
