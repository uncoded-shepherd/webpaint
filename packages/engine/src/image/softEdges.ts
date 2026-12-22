import type { Bitmap } from '../pixels/bitmap.ts';
import type { PixelRect } from '../pixels/geometry.ts';
import { insetRect, intersectRects } from '../pixels/geometry.ts';
import type { Rgba8 } from '../pixels/rgba.ts';
import { CLEAR, alphaOf, blueOf, greenOf, redOf, rgba8 } from '../pixels/rgba.ts';
import type { Selection } from '../tools/selectionMask.ts';
import { fillSelection, maskOver } from '../tools/selectionMask.ts';

// A smooth line on a page has pixels at its edge that are part line, part page.
// When the page goes, the page's part of them has to go too, or they are left as a
// light rim on a dark ground. Such a pixel is `share` of the ink behind it and the
// rest page, so it becomes the ink at that opacity. Laid over the old page it looks
// exactly as before, which is why a line cannot get thinner by it, nor jagged.
//
// Only pixels next to what was removed can change, `BAND` deep at most, so no hole
// can open further in. And only where the picture says they are a mix:
// - the color lies on the straight line from the page's color to the ink's;
// - the ink is close behind, and there the change is over. Shading, as on a white
//   sleeve in a photo, goes on and on, and is left alone;
// - the ink is clearly another color than the page;
// - there is not more of the same color behind it. That is a hard edge.

/** How far from what was removed a pixel can still be a mix. */
const BAND = 3;
/** How far along a thin line its full color is looked for. */
const ALONG = 24;
/** Pixels further than this from what was removed stay as they are, and matter to none. */
export const SOFT_EDGE_REACH = ALONG + BAND + 5;

/** Squares of distances between colors over all four channels. */
const OFF_LINE = 16 ** 2;
/**
 * The same as a part of the way from page to ink. A JPEG keeps color at half the
 * sharpness of light and dark, so the edge of a red line there is no even mix.
 */
const OFF_WAY = 0.2 ** 2;
const SAME = 8 ** 2;
const CLEARLY_OTHER = 64 ** 2;
/** Neighbors along one line differ by less than this; a line and what it runs into by more. */
const ONE_LINE = 1.6 ** 2;
/** What still counts as no stronger. */
const AS_STRONG = 1.1 ** 2;
/** Of the way to the ink, what the last step may still add. */
const SETTLED = 0.2;
/** So far along an edge a pixel can take the ink its neighbors found. */
const HELPED = 8;
/** From here on a pixel is all ink. */
const ALL_INK = 0.94;
/** Up to here it is all page. */
const ALL_PAGE = 0.03;

const REMOVED = 255;
/** Removed, and looked at. */
const DONE = 254;
const SOFT = 8;

const DX = [-1, 0, 1, -1, 1, -1, 0, 1] as const;
const DY = [-1, -1, -1, 0, 0, 1, 1, 1] as const;
/** The ones that share a side. */
const SIDES = [1, 3, 4, 6] as const;

/** Clear a region of like color, and take that color out of the soft edges round it. */
export function clearSoftly(bitmap: Bitmap, region: Selection): PixelRect {
  const { at, pixels, count } = softEdges(bitmap, region);
  fillSelection(bitmap, region, CLEAR);
  for (let i = 0; i < count; i++) bitmap.words[at[i]!] = pixels[i]!;
  return intersectRects(insetRect(region.bounds, -BAND), bitmap.bounds);
}

/** Numbers without an end, in a typed array: an edge can have millions of pixels. */
class Numbers {
  items = new Uint32Array(1024);
  length = 0;
  push(value: number): void {
    if (this.length === this.items.length) {
      const more = new Uint32Array(this.length * 2);
      more.set(this.items);
      this.items = more;
    }
    this.items[this.length++] = value;
  }
}

function softEdges(
  { words, width, bounds }: Bitmap,
  region: Selection,
): { readonly at: Uint32Array; readonly pixels: Uint32Array; readonly count: number } {
  const size = words.length;
  // Large and mostly never touched, which costs nothing.
  const depth = maskOver(bounds, region);
  const band = layers(depth, bounds, region.bounds);
  const { items: at, length } = band;
  /** Where a pixel is in the lists below, plus one. */
  const slot = new Uint32Array(length === 0 ? 0 : size);
  for (let n = 0; n < length; n++) slot[at[n]!] = n + 1;
  /** The page's color beside each. */
  const page = new Uint32Array(length);
  /** The color it would be with no page in it: its own until a better one is found. */
  const ink = new Uint32Array(length);

  const offsets = DX.map((dx, k) => DY[k]! * width + dx);
  /** The neighbor on one side, or -1 past the edge of the picture. */
  const beside = (i: number, x: number, k: number): number => {
    const nx = x + DX[k]!;
    const j = i + offsets[k]!;
    return nx < 0 || nx >= width || j < 0 || j >= size ? -1 : j;
  };

  /**
   * The page beside a pixel: the mean of what was removed on each side. The nearest
   * of those can have some ink in them, so of three the one least like the pixel.
   */
  const pageBeside = (i: number, x: number): Rgba8 => {
    let [r, g, b, a, count] = [0, 0, 0, 0, 0];
    for (let k = 0; k < 8; k++) {
      let best = -1;
      let found = 0;
      for (let step = 1, j = i, px = x; step <= 3; step++) {
        j = beside(j, px, k);
        if (j < 0 || depth[j]! < DONE) break;
        px += DX[k]!;
        const far = distance(words[j]!, words[i]!);
        if (far > best) {
          best = far;
          found = words[j]!;
        }
      }
      if (best < 0) continue;
      r += redOf(found);
      g += greenOf(found);
      b += blueOf(found);
      a += alphaOf(found);
      count++;
    }
    const mean = (sum: number): number => Math.round(sum / count);
    return count === 0 ? CLEAR : rgba8(mean(r), mean(g), mean(b), mean(a));
  };

  for (let n = 0; n < length; n++) {
    const i = at[n]!;
    const x = i % width;
    ink[n] = words[i]!;
    if (depth[i] === 1) {
      page[n] = pageBeside(i, x);
      continue;
    }
    // The layers are in order, so the one outside is known.
    for (let k = 0; k < 8; k++) {
      const j = beside(i, x, k);
      if (j < 0 || depth[j]! !== depth[i]! - 1) continue;
      page[n] = page[slot[j]! - 1]!;
      break;
    }
  }

  // A line one or two pixels wide often has no pixel that is all ink. Its color is
  // the strongest one a little further along it.
  const thin = new Uint8Array(length);
  const strength = new Float64Array(length);
  const left = new Uint8Array(length);
  for (let n = 0; n < length; n++) {
    const i = at[n]!;
    if (depth[i]! > 2) break;
    const x = i % width;
    const own = words[i]!;
    const under = page[n]!;
    const s = distance(own, under);
    if (s <= SAME) continue;
    let isCrest = true;
    let best = own;
    let bestStrength = s;
    for (let k = 0; k < 8 && isCrest; k++) {
      const j = beside(i, x, k);
      if (j < 0 || depth[j]! >= DONE) continue;
      const other = words[j]!;
      const far = distance(other, under);
      if (depth[j]! === 0 || depth[j]! > depth[i]!) {
        isCrest = far < s && distance(other, own) > SAME;
      }
      if (far > bestStrength && shareOf(own, under, other) > 0) {
        best = other;
        bestStrength = far;
      }
    }
    if (!isCrest) continue;
    thin[n] = 1;
    ink[n] = best;
    strength[n] = bestStrength;
    left[n] = ALONG;
  }
  const crests = new Numbers();
  for (let i = 0; i < length; i++) if (thin[i]) crests.push(i);
  // `at` is in reading order within a layer only. A few passes both ways are enough.
  const carry = (n: number): void => {
    const i = at[n]!;
    const x = i % width;
    for (let k = 0; k < 8; k++) {
      const j = beside(i, x, k);
      if (j < 0) continue;
      const m = slot[j]! - 1;
      if (m < 0 || !thin[m] || left[m] === 0) continue;
      const color = ink[m]!;
      if (
        strength[m]! > strength[n]! * ONE_LINE ||
        distance(color, page[n]!) <= distance(ink[n]!, page[n]!) ||
        shareOf(words[i]!, page[n]!, color) <= 0
      ) {
        continue;
      }
      ink[n] = color;
      left[n] = left[m]! - 1;
    }
  };
  for (let pass = 0; pass < 3; pass++) {
    for (let c = 0; c < crests.length; c++) carry(crests.items[c]!);
    for (let c = crests.length - 1; c >= 0; c--) carry(crests.items[c]!);
  }

  /**
   * The ink behind a pixel at the edge of something wider, or its own color where
   * that is a hard edge or the picture goes on changing.
   */
  const goingOn = new Numbers();
  const inkBehind = (n: number): Rgba8 => {
    const start = at[n]!;
    const own = words[start]!;
    const under = page[n]!;
    let i = start;
    let color = own;
    let reached = distance(own, under);
    const first = Math.sqrt(reached);
    for (let step = 0; ; step++) {
      const x = i % width;
      const inside = depth[i]! & (SOFT - 1);
      let next = -1;
      let same = 0;
      let stronger = 0;
      let best = reached;
      for (let k = 0; k < 8; k++) {
        const j = beside(i, x, k);
        if (j < 0 || (depth[j]! & (SOFT - 1)) !== inside + 1 || depth[j]! >= DONE) continue;
        const other = words[j]!;
        if (distance(other, color) <= SAME) same++;
        const far = distance(other, under);
        if (far <= reached || shareOf(own, under, other) <= 0) continue;
        stronger++;
        if (far > best) {
          best = far;
          next = j;
        }
      }
      if (step === 0 && same >= stronger) return own;
      if (next < 0) break;
      const before = Math.sqrt(reached);
      reached = best;
      color = words[next]!;
      i = next;
      if (inside === BAND) {
        const last = Math.sqrt(reached);
        if (last - before > (last - first) * SETTLED) {
          goingOn.push(n);
          return own;
        }
        break;
      }
    }
    const m = slot[i]! - 1;
    return m >= 0 && thin[m] ? ink[m]! : color;
  };

  for (let n = 0; n < length && depth[at[n]!] === 1; n++) if (!thin[n]) ink[n] = inkBehind(n);
  // Where an edge is as wide as the band, grain in a photo makes it look settled in
  // one pixel and not in the next, which would leave a pale dot. What goes on in every
  // pixel is shading, and has no neighbor to take an ink from.
  const isUnsure = new Uint8Array(length);
  for (let u = 0; u < goingOn.length; u++) isUnsure[goingOn.items[u]!] = 1;
  for (let pass = 0; pass < HELPED; pass++) {
    const helped = new Numbers();
    for (let u = 0; u < goingOn.length; u++) {
      const n = goingOn.items[u]!;
      if (!isUnsure[n]) continue;
      const i = at[n]!;
      const x = i % width;
      for (let k = 0; k < 8; k++) {
        const j = beside(i, x, k);
        if (j < 0 || depth[j] !== 1) continue;
        const m = slot[j]! - 1;
        if (isUnsure[m] || ink[m] === words[j] || shareOf(words[i]!, page[n]!, ink[m]!) <= 0) {
          continue;
        }
        ink[n] = ink[m]!;
        helped.push(n);
        break;
      }
    }
    for (let h = 0; h < helped.length; h++) isUnsure[helped.items[h]!] = 0;
  }

  const changed = new Numbers();
  const pixels = new Numbers();
  const put = (i: number, pixel: Rgba8): void => {
    changed.push(i);
    pixels.push(pixel);
  };
  for (let n = 0; n < length; n++) {
    const i = at[n]!;
    const layer = depth[i]!;
    if (layer > BAND) break;
    const own = words[i]!;
    const under = page[n]!;
    const x = i % width;
    if (layer > 1) {
      // Further in, a mix has one outside it that is no stronger, and the ink of that.
      let nearest = Infinity;
      for (let k = 0; k < 8; k++) {
        const j = beside(i, x, k);
        if (j < 0 || depth[j] !== layer - 1 + SOFT) continue;
        if (distance(words[j]!, under) > distance(own, under) * AS_STRONG) continue;
        const outer = ink[slot[j]! - 1]!;
        const far = distance(outer, own);
        if (far >= nearest) continue;
        nearest = far;
        if (!thin[n]) ink[n] = outer;
      }
      if (nearest === Infinity) continue;
    }
    const color = ink[n]!;
    if (distance(color, under) < CLEARLY_OTHER) continue;
    const share = shareOf(own, under, color);
    if (share > 0 && share < ALL_INK) {
      put(i, withoutPage(own, under, share));
      depth[i] = layer + SOFT;
    }
    if (layer > 1) continue;
    // And what went with the page had a little of the ink in it.
    for (const k of SIDES) {
      const j = beside(i, x, k);
      if (j < 0 || depth[j] !== REMOVED) continue;
      depth[j] = DONE;
      const part = shareOf(words[j]!, under, color);
      if (part > ALL_PAGE) put(j, withoutPage(words[j]!, under, Math.min(1, part)));
    }
  }
  return { at: changed.items, pixels: pixels.items, count: changed.length };
}

/**
 * Number the kept pixels by how far they are from what was removed, up to one more
 * than can change. The first layer shares a side with it.
 */
function layers(depth: Uint8Array, bounds: PixelRect, removed: PixelRect): Numbers {
  const band = new Numbers();
  const { width, height } = bounds;
  const { x, y, width: across, height: down } = intersectRects(insetRect(removed, -1), bounds);
  for (let row = y * width; row < (y + down) * width; row += width) {
    firstLayer(depth, band, row, width, row + x, row + x + across);
  }
  let from = 0;
  for (let layer = 2; layer <= BAND + 1; layer++) {
    const to = band.length;
    for (let n = from; n < to; n++) {
      const i = band.items[n]!;
      const x = i % width;
      for (let k = 0; k < 8; k++) {
        const nx = x + DX[k]!;
        const j = i + DY[k]! * width + DX[k]!;
        if (nx < 0 || nx >= width || j < 0 || j >= width * height || depth[j] !== 0) continue;
        depth[j] = layer;
        band.push(j);
      }
    }
    from = to;
  }
  return band;
}

/** One row at a time, which the browser makes faster than one long loop. */
function firstLayer(
  depth: Uint8Array,
  band: Numbers,
  row: number,
  width: number,
  from: number,
  to: number,
): void {
  const last = row + width - 1;
  for (let i = from; i < to; i++) {
    if (depth[i] !== 0) continue;
    // All four sides at once: there are millions of pixels with nothing near.
    const upAndDown = depth[i - width]! | depth[i + width]!;
    if ((upAndDown | depth[i - 1]! | depth[i + 1]!) < DONE) continue;
    const left = i > row ? depth[i - 1]! : 0;
    const right = i < last ? depth[i + 1]! : 0;
    if ((upAndDown | left | right) < DONE) continue;
    depth[i] = 1;
    band.push(i);
  }
}

/** The square of how far apart two colors are. */
function distance(a: Rgba8, b: Rgba8): number {
  const dr = (a & 255) - (b & 255);
  const dg = ((a >>> 8) & 255) - ((b >>> 8) & 255);
  const db = ((a >>> 16) & 255) - ((b >>> 16) & 255);
  const da = (a >>> 24) - (b >>> 24);
  return dr * dr + dg * dg + db * db + da * da;
}

/**
 * How far along the way from `page` to `ink` a color is, 1 being all ink. 0 when it
 * is not on that way: then it is no mix of the two.
 */
function shareOf(color: Rgba8, page: Rgba8, ink: Rgba8): number {
  const ir = (ink & 255) - (page & 255);
  const ig = ((ink >>> 8) & 255) - ((page >>> 8) & 255);
  const ib = ((ink >>> 16) & 255) - ((page >>> 16) & 255);
  const ia = (ink >>> 24) - (page >>> 24);
  const whole = ir * ir + ig * ig + ib * ib + ia * ia;
  if (whole === 0) return 0;
  const r = (color & 255) - (page & 255);
  const g = ((color >>> 8) & 255) - ((page >>> 8) & 255);
  const b = ((color >>> 16) & 255) - ((page >>> 16) & 255);
  const a = (color >>> 24) - (page >>> 24);
  const along = r * ir + g * ig + b * ib + a * ia;
  if (along <= 0) return 0;
  const off = r * r + g * g + b * b + a * a - (along * along) / whole;
  return off <= Math.max(OFF_LINE, whole * OFF_WAY) ? along / whole : 0;
}

/** The color with the page's part taken out: over that page it is what it was. */
function withoutPage(color: Rgba8, page: Rgba8, share: number): Rgba8 {
  const rest = Math.round((1 - share) * 255);
  const part = (channel: number): number => Math.round((channel * rest) / 255);
  const a = Math.max(0, alphaOf(color) - part(alphaOf(page)));
  const cut = (of: number, by: number): number => Math.min(a, Math.max(0, of - part(by)));
  return rgba8(
    cut(redOf(color), redOf(page)),
    cut(greenOf(color), greenOf(page)),
    cut(blueOf(color), blueOf(page)),
    a,
  );
}
