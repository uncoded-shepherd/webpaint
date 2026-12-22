import { decodeImage, encodeImage } from '@app/codecs';
import type { Bitmap, PaintColour } from '@app/engine';
import {
  COLOUR_BLACK,
  COLOUR_WHITE,
  colourToPixel,
  extractInk,
  prefersDarkContrast,
} from '@app/engine';
import { bytesOf } from './open.ts';
import { Table } from './database.ts';

interface StoredSignature {
  readonly id: string;
  readonly createdAt: number;
  /** Ink on nothing. Bytes and not a Blob, which some private windows refuse to store. */
  readonly png: Uint8Array;
}
export interface Signature {
  readonly id: string;
  readonly picture: Bitmap;
}

const table = new Table<StoredSignature>('signatures');

/** Color 1, but never one that cannot be seen on paper. */
export const inkColour = (colour: PaintColour): PaintColour =>
  colour.alpha < 1 || prefersDarkContrast(colour) ? COLOUR_BLACK : colour;

/** Newest first. One that cannot be read any more is left out. */
export async function savedSignatures(): Promise<Signature[]> {
  const stored = (await table.all()).sort((a, b) => b.createdAt - a.createdAt);
  const read = await Promise.all(
    stored.map(async ({ id, png }) => {
      try {
        const blob = new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' });
        return { id, picture: await decodeImage(blob) };
      } catch {
        return null;
      }
    }),
  );
  return read.filter((signature) => signature !== null);
}

export async function saveSignature(picture: Bitmap): Promise<void> {
  const blob = await encodeImage(picture, 'png', { matte: COLOUR_WHITE });
  await table.put({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    createdAt: Date.now(),
    png: await bytesOf(blob),
  });
}

export const deleteSignature = (id: string): Promise<void> => table.delete(id);

/** The ink of a drawing or a photo, or the words for why there is none. */
export function signatureFrom(picture: Bitmap, colour: PaintColour): Bitmap | string {
  const found = extractInk(picture, colourToPixel(inkColour(colour)));
  if (found.ok) return found.ink;
  return found.reason === 'noInkFound'
    ? 'No signature found. It needs dark ink on a light page.'
    : 'Most of that picture is dark. Crop it closer to the signature and try again.';
}
