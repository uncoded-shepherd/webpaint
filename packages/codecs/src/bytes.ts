import { unreadable } from './limits.ts';

/** Reads numbers out of a file. Every read is bounds-checked, so a truncated file ends in a CodecError. */
export class ByteReader {
  readonly bytes: Uint8Array;
  private readonly view: DataView;
  private readonly little: boolean;

  constructor(bytes: Uint8Array, littleEndian: boolean) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.little = littleEndian;
  }

  get length(): number {
    return this.bytes.length;
  }

  private check(offset: number, count: number): void {
    if (!(offset >= 0 && offset + count <= this.bytes.length)) {
      throw unreadable('The file ends too early.');
    }
  }

  u8(offset: number): number {
    this.check(offset, 1);
    return this.view.getUint8(offset);
  }

  u16(offset: number): number {
    this.check(offset, 2);
    return this.view.getUint16(offset, this.little);
  }

  u32(offset: number): number {
    this.check(offset, 4);
    return this.view.getUint32(offset, this.little);
  }

  i32(offset: number): number {
    this.check(offset, 4);
    return this.view.getInt32(offset, this.little);
  }

  /** A view, not a copy. */
  slice(offset: number, count: number): Uint8Array {
    this.check(offset, count);
    return this.bytes.subarray(offset, offset + count);
  }

  /** Four ASCII characters, as RIFF, PNG and MP4 name their parts. */
  tag(offset: number): string {
    return String.fromCharCode(...this.slice(offset, 4));
  }
}

export type Bytes = Uint8Array<ArrayBuffer>;

/** Run chunks through the browser's own zlib, which is several times faster than any script. */
export async function deflate(chunks: Iterable<Bytes>): Promise<Bytes[]> {
  const iterator = chunks[Symbol.iterator]();
  const source = new ReadableStream<Bytes>({
    pull(controller) {
      const next = iterator.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
  });
  const reader = source.pipeThrough(new CompressionStream('deflate')).getReader();
  const out: Bytes[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out;
    out.push(value);
  }
}

export function concatBytes(chunks: readonly Uint8Array[]): Bytes {
  const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

export const ascii = (text: string): Bytes => Uint8Array.from(text, (c) => c.charCodeAt(0));
