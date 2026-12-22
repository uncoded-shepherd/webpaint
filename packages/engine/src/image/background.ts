import type { Bitmap } from '../pixels/bitmap.ts';
import type { PixelPoint } from '../pixels/geometry.ts';
import { point } from '../pixels/geometry.ts';
import { floodSelection, matches } from '../pixels/raster.ts';
import type { Rgba8 } from '../pixels/rgba.ts';
import { alphaOf } from '../pixels/rgba.ts';
import type { Selection } from '../tools/selectionMask.ts';
import {
  addSelections,
  maskOver,
  selectionArea,
  selectionContains,
  selectionInto,
} from '../tools/selectionMask.ts';

/** The page behind a picture, and the colors it has in the corners. */
export interface Page {
  readonly region: Selection;
  readonly colours: readonly Rgba8[];
}

/**
 * What is reached from the four corners, as a subject running off one edge splits
 * the page. `null` when clearing it would leave next to nothing of the picture, or
 * would change nothing.
 */
export function findPage(picture: Bitmap, tolerance: number): Page | null {
  const { words, width, height } = picture;
  const right = width - 1;
  const bottom = height - 1;
  const seen: { colour: Rgba8; region: Selection }[] = [];
  let region: Selection | null = null;
  for (const corner of [point(0, 0), point(right, 0), point(0, bottom), point(right, bottom)]) {
    const colour = picture.pixelAt(corner.x, corner.y)!;
    // The same colour in the same region floods the same pixels.
    if (seen.some((s) => s.colour === colour && selectionContains(s.region, corner))) continue;
    const found = floodSelection(picture, corner, { tolerance })!;
    seen.push({ colour, region: found });
    region = region ? addSelections(region, found) : found;
  }
  if (!region) return null;
  if (words.length - selectionArea(region) < Math.max(64, Math.trunc(words.length / 4000))) {
    return null;
  }
  // Next to a page that is gone already there can be the soft edges it left.
  const isThere = (pixel: Rgba8): boolean => alphaOf(pixel) > tolerance;
  if (!someSelected(picture, region, isThere)) return null;
  return { region, colours: [...new Set(seen.map(({ colour }) => colour))] };
}

function someSelected(
  { words, width }: Bitmap,
  { bounds, mask }: Selection,
  test: (pixel: Rgba8) => boolean,
): boolean {
  let from = 0;
  for (let y = bounds.y; y < bounds.y + bounds.height; y++) {
    const row = y * width + bounds.x;
    for (let i = row; i < row + bounds.width; i++, from++) {
      if ((!mask || mask[from] !== 0) && test(words[i]!)) return true;
    }
  }
  return false;
}

/** Parts of the picture that have the color of the page and are fenced off from it. */
export interface ClosedAreas {
  /** All of them. Each is one connected piece. */
  readonly region: Selection;
  /** How many there are. All the specks together are one. */
  readonly count: number;
  /** The number of pixels up to which a piece is a speck. */
  readonly speck: number;
}

/** About three pixels square, and more on a large picture, where that is not seen. */
const speckIn = ({ words }: Bitmap): number => Math.max(9, Math.trunc(words.length / 250_000));

export function findClosedAreas(
  picture: Bitmap,
  page: Page,
  tolerance: number,
): ClosedAreas | null {
  const { words, bounds } = picture;
  const colours = page.colours.filter((colour) => alphaOf(colour) > tolerance);
  if (colours.length === 0) return null;
  const isPage = maskOver(bounds, page.region);
  const mask = new Uint8Array(words.length);
  let isAny = false;
  for (const colour of colours) {
    // Most pixels are like the one before, which saves most of the comparing.
    let previous = colour;
    let isLike = true;
    for (let i = 0; i < words.length; i++) {
      const pixel = words[i]!;
      if (pixel !== previous) {
        previous = pixel;
        isLike = matches(pixel, colour, tolerance);
      }
      if (!isLike || isPage[i] !== 0) continue;
      mask[i] = 255;
      isAny = true;
    }
  }
  if (!isAny) return null;
  return counted({ bounds, mask }, speckIn(picture));
}

/** The areas in a mask over the whole picture. */
function counted(region: Selection, speck: number): ClosedAreas | null {
  const { piece, sizes } = piecesOf(region);
  let large = 0;
  let small = 0;
  piece.forEach((own, run) => {
    if (own !== run) return;
    if (sizes[run]! > speck) large++;
    else small++;
  });
  if (large + small === 0) return null;
  return { region, count: large + (small > 0 ? 1 : 0), speck };
}

/** The one area at a point, or all the specks when it is one of them. */
export function closedAreaAt({ region, speck }: ClosedAreas, at: PixelPoint): Selection | null {
  const { bounds } = region;
  if (!selectionContains(region, at)) return null;
  const { starts, ends, piece, sizes } = piecesOf(region);
  const index = at.y * bounds.width + at.x;
  const own = piece[starts.findIndex((start, run) => start <= index && index < ends[run]!)]!;
  const isSpeck = sizes[own]! <= speck;
  let [left, top, right, bottom] = [bounds.width, bounds.height, 0, 0];
  const taken = starts.flatMap((start, run) => {
    const root = piece[run]!;
    if (isSpeck ? sizes[root]! > speck : root !== own) return [];
    const x = start % bounds.width;
    const y = (start - x) / bounds.width;
    left = Math.min(left, x);
    right = Math.max(right, x + ends[run]! - start);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y + 1);
    return [{ x, y, length: ends[run]! - start }];
  });
  const box = { x: left, y: top, width: right - left, height: bottom - top };
  const mask = new Uint8Array(box.width * box.height);
  for (const { x, y, length } of taken) {
    const from = (y - top) * box.width + x - left;
    mask.fill(255, from, from + length);
  }
  return { bounds: box, mask };
}

/** The areas without one that was cleared. */
export function withoutArea({ region, speck }: ClosedAreas, area: Selection): ClosedAreas | null {
  const { bounds } = region;
  const mask = region.mask!.slice();
  selectionInto(mask, bounds, area, 0);
  return counted({ bounds, mask }, speck);
}

/** The pieces of a mask, as runs along the rows. */
interface Pieces {
  readonly starts: readonly number[];
  readonly ends: readonly number[];
  /** For every run the first run of the piece it is in. */
  readonly piece: readonly number[];
  /** For the first run of a piece how many pixels that has. */
  readonly sizes: readonly number[];
}

/**
 * Pixels that share a side are one piece. In one go over the mask, as a flood from
 * every pixel takes too long on a large picture.
 */
function piecesOf({ bounds: { width }, mask }: Selection): Pieces {
  const starts: number[] = [];
  const ends: number[] = [];
  const piece: number[] = [];
  const first = (run: number): number => {
    let root = run;
    while (piece[root] !== root) {
      piece[root] = piece[piece[root]!]!;
      root = piece[root]!;
    }
    return root;
  };
  // The first run in the row above that can still touch the next one.
  let above = 0;
  for (let i = mask!.indexOf(255); i >= 0; i = mask!.indexOf(255, ends.at(-1))) {
    const rowEnd = i - (i % width) + width;
    let end = i + 1;
    while (end < rowEnd && mask![end] !== 0) end++;
    const run = starts.length;
    starts.push(i);
    ends.push(end);
    piece.push(run);
    while (above < run && ends[above]! <= i - width) above++;
    for (let near = above; near < run && starts[near]! < end - width; near++) {
      const [a, b] = [first(near), first(run)];
      piece[Math.max(a, b)] = Math.min(a, b);
    }
  }
  const sizes = new Array<number>(starts.length).fill(0);
  for (let run = 0; run < starts.length; run++) {
    piece[run] = first(run);
    sizes[piece[run]!]! += ends[run]! - starts[run]!;
  }
  return { starts, ends, piece, sizes };
}
