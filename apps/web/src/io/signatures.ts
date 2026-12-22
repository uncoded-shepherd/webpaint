import type { Bitmap, PaintColour } from '@app/engine';
import {
  COLOUR_BLACK,
  COLOUR_WHITE,
  colourToPixel,
  extractInk,
  prefersDarkContrast,
} from '@app/engine';
import { storageKey } from '../brand.ts';
import { codecs } from './codecs.ts';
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

/**
 * What is still on its way to the table. The dialog can be open again before a
 * signature is written, and must find it; and one that is being kept must not
 * outlive the wish to delete them all.
 */
let writing: Promise<unknown> = Promise.resolve();
function afterTheOthers<T>(job: () => Promise<T>): Promise<T> {
  const done = writing.then(job);
  // Its own caller hears of a failure. The next one starts all the same.
  writing = done.catch(() => undefined);
  return done;
}

/** Color 1, but never one that cannot be seen on paper. */
export const inkColour = (colour: PaintColour): PaintColour =>
  colour.alpha < 1 || prefersDarkContrast(colour) ? COLOUR_BLACK : colour;

/** Newest first. One that cannot be read any more is left out. */
export async function savedSignatures(): Promise<Signature[]> {
  await writing;
  const stored = (await table.all()).sort((a, b) => b.createdAt - a.createdAt);
  const read = await Promise.all(
    stored.map(async ({ id, png }) => {
      try {
        const blob = new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' });
        return { id, picture: await codecs.decodeImage([blob]) };
      } catch {
        return null;
      }
    }),
  );
  return read.filter((signature) => signature !== null);
}

export const saveSignature = (picture: Bitmap): Promise<void> =>
  afterTheOthers(async () => {
    const blob = await codecs.encodeImage([picture, 'png', { matte: COLOUR_WHITE }]);
    await table.put({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      createdAt: Date.now(),
      png: await bytesOf(blob),
    });
  });

export const deleteSignature = (id: string): Promise<void> =>
  afterTheOthers(() => table.delete(id));
export const deleteAllSignatures = (): Promise<void> => afterTheOthers(() => table.clear());

const KEEPS = storageKey('keeps-signatures');

/**
 * Whether a new signature is kept for next time. Off until its owner turns it
 * on: on a shared computer the next person could sign with it.
 */
export function keepsSignatures(): boolean {
  try {
    return window.localStorage.getItem(KEEPS) === 'yes';
  } catch {
    return false;
  }
}

/** Only a yes is remembered. A no is the way it was before anyone chose. */
export function setKeepsSignatures(keeps: boolean): void {
  try {
    if (keeps) window.localStorage.setItem(KEEPS, 'yes');
    else window.localStorage.removeItem(KEEPS);
  } catch {
    // Private windows refuse. The choice still holds while the dialog is open.
  }
}

/** The ink of a drawing or a photo, or the words for why there is none. */
export function signatureFrom(picture: Bitmap, colour: PaintColour): Bitmap | string {
  const found = extractInk(picture, colourToPixel(inkColour(colour)));
  if (found.ok) return found.ink;
  return found.reason === 'noInkFound'
    ? 'No signature found. It needs dark ink on a light page.'
    : 'Most of that picture is dark. Crop it closer to the signature and try again.';
}
