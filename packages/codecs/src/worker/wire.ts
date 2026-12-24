import { Bitmap } from '@app/engine';
import { CodecError, type CodecErrorCode } from '../errors.ts';

// How calls travel between the page and the worker. A bitmap loses its class on
// the way, so it goes as its buffer and is put back together on the other side.

export interface Request {
  readonly id: number;
  readonly call: string;
  readonly args: readonly unknown[];
}

export type Reply = { readonly id: number } & (
  | { readonly value: unknown }
  // Not the answer yet: the call may take this long from now, and what to say if it does.
  | { readonly within: number; readonly message: string }
  // Not the answer yet either: this much of the work is done.
  | { readonly progress: readonly [done: number, total: number] }
  | { readonly error: { readonly code: CodecErrorCode; readonly message: string } }
);

interface PackedBitmap {
  readonly packedBitmap: true;
  readonly width: number;
  readonly height: number;
  readonly buffer: ArrayBuffer;
}

const isPacked = (value: unknown): value is PackedBitmap =>
  typeof value === 'object' && value !== null && 'packedBitmap' in value;

/**
 * Bitmaps sit at most three levels down in everything this package passes: the pages of
 * a document's plan are a list in an object.
 */
function convert(value: unknown, change: (value: unknown) => unknown, depth = 0): unknown {
  const changed = change(value);
  if (changed !== value || typeof value !== 'object' || value === null || depth >= 3) {
    return changed;
  }
  if (Array.isArray(value)) return value.map((item) => convert(item, change, depth + 1));
  if (Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [key, convert(field, change, depth + 1)]),
  );
}

/**
 * With a `transfer` list the bitmap is given away; without one it is copied. A bitmap
 * that is in the value twice, as the first page of a document is, is given once.
 */
export const pack = (value: unknown, transfer?: Transferable[]): unknown =>
  convert(value, (item) => {
    if (!(item instanceof Bitmap)) return item;
    const { width, height, words } = item;
    if (transfer && !transfer.includes(words.buffer)) transfer.push(words.buffer);
    return { packedBitmap: true, width, height, buffer: words.buffer } satisfies PackedBitmap;
  });

export const unpack = (value: unknown): unknown =>
  convert(value, (item) =>
    isPacked(item) ? Bitmap.fromBuffer(item.width, item.height, item.buffer) : item,
  );

export const packError = (error: unknown): { code: CodecErrorCode; message: string } =>
  error instanceof CodecError
    ? { code: error.code, message: error.message }
    : { code: 'unreadable', message: 'The file is damaged.' };
