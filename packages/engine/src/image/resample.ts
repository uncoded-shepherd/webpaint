import { Bitmap } from '../pixels/bitmap.ts';
import type { PixelSize } from '../pixels/geometry.ts';
import { CLEAR } from '../pixels/rgba.ts';

/** Which source pixels make up each pixel of one side of the result, and how much of each. */
interface Axis {
  readonly first: Int32Array;
  /** How many of them; their weights start at `first weight = index * most`. */
  readonly count: Int32Array;
  readonly weights: Float32Array;
  /** The most any one pixel takes. */
  readonly most: number;
}

/**
 * Shrinking averages the area each new pixel covers, so thin lines fade and do
 * not drop out. Growing blends the two nearest pixels.
 */
function axisOf(from: number, to: number): Axis {
  const ratio = from / to;
  const most = ratio > 1 ? Math.ceil(ratio) + 1 : 2;
  const first = new Int32Array(to);
  const count = new Int32Array(to);
  const weights = new Float32Array(to * most);
  for (let i = 0; i < to; i++) {
    const at = i * most;
    if (ratio <= 1) {
      const centre = Math.min(Math.max((i + 0.5) * ratio - 0.5, 0), from - 1);
      const low = Math.floor(centre);
      first[i] = low;
      count[i] = low + 1 < from ? 2 : 1;
      weights[at] = 1 - (centre - low);
      weights[at + 1] = centre - low;
      if (count[i] === 1) weights[at] = 1;
      continue;
    }
    // Multiplied before dividing: whole edges then come out whole.
    const start = (i * from) / to;
    const end = ((i + 1) * from) / to;
    const low = Math.floor(start);
    const high = Math.min(from, Math.ceil(end));
    first[i] = low;
    count[i] = high - low;
    for (let j = low; j < high; j++) {
      weights[at + j - low] = (Math.min(j + 1, end) - Math.max(j, start)) / ratio;
    }
  }
  return { first, count, weights, most };
}

/**
 * Smooth scaling, on premultiplied channels so a transparent pixel's color never
 * bleeds into its neighbors. Works a row at a time: a float copy of a large
 * picture would be four times its size.
 */
export function resample(bitmap: Bitmap, { width, height }: PixelSize): Bitmap {
  const { data } = bitmap;
  const across = axisOf(bitmap.width, width);
  const down = axisOf(bitmap.height, height);
  const out = new Bitmap(width, height, CLEAR);
  const channels = width * 4;

  // The last two source rows, already at the new width. No more is ever needed
  // again: the next result row starts at the last one at the earliest.
  const rows = [new Float32Array(channels), new Float32Array(channels)] as const;
  const held = [-1, -1];
  const rowAt = (y: number): Float32Array => {
    const slot = y & 1;
    const row = rows[slot]!;
    if (held[slot] === y) return row;
    held[slot] = y;
    const start = y * bitmap.width * 4;
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let from = start + across.first[x]! * 4;
      const weight = x * across.most;
      for (let i = weight; i < weight + across.count[x]!; i++, from += 4) {
        const w = across.weights[i]!;
        r += w * data[from]!;
        g += w * data[from + 1]!;
        b += w * data[from + 2]!;
        a += w * data[from + 3]!;
      }
      const at = x * 4;
      row[at] = r;
      row[at + 1] = g;
      row[at + 2] = b;
      row[at + 3] = a;
    }
    return row;
  };

  const sum = new Float32Array(channels);
  for (let y = 0; y < height; y++) {
    sum.fill(0);
    for (let i = 0; i < down.count[y]!; i++) {
      const row = rowAt(down.first[y]! + i);
      const w = down.weights[y * down.most + i]!;
      for (let c = 0; c < channels; c++) sum[c]! += w * row[c]!;
    }
    // Every channel takes the same weights and the same rounding, so none can
    // come out above its alpha.
    const start = y * channels;
    for (let c = 0; c < channels; c++) out.data[start + c] = Math.floor(sum[c]! + 0.5);
  }
  return out;
}
