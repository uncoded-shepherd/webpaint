import { describe, expect, it } from 'vitest';
import { ArrayBudget, PDF_ARRAY_LIMITS, limitArrays } from '../src/pdfBudget.ts';
import { MAXIMUM_PICTURE_PIXELS } from '../src/pdfGuard.ts';

const MB = 1024 * 1024;

/** A set of constructors of its own, so the test's real ones stay as they are. */
function scope(limits = { one: 8 * MB, live: 20 * MB, small: 2 * MB, unpacked: 4 * MB }) {
  const refused: string[] = [];
  const names = Object.getOwnPropertyNames(globalThis).filter((name) =>
    /Array(Buffer)?$|^DecompressionStream$/.test(name),
  );
  const made = Object.fromEntries(names.map((name) => [name, (globalThis as never)[name]]));
  limitArrays(made, new ArrayBudget(limits, () => refused.push('refused')));
  return { ...(made as unknown as typeof globalThis), refused };
}

describe('the memory pdf.js may ask for', () => {
  it('holds the largest picture pdf.js is allowed, and three pieces of that size', () => {
    expect(PDF_ARRAY_LIMITS.one).toBe(MAXIMUM_PICTURE_PIXELS * 8);
    expect(PDF_ARRAY_LIMITS.live).toBe(PDF_ARRAY_LIMITS.one * 3);
    expect(PDF_ARRAY_LIMITS.small).toBeLessThanOrEqual(PDF_ARRAY_LIMITS.one);
  });

  it('refuses one piece that is too large, of any kind, before it is made', () => {
    for (const make of [
      (s: ReturnType<typeof scope>) => new s.Uint8Array(9 * MB),
      (s: ReturnType<typeof scope>) => new s.Float64Array(2 * MB),
      (s: ReturnType<typeof scope>) => new s.Uint8ClampedArray(new s.Uint8Array(4 * MB).length * 3),
      (s: ReturnType<typeof scope>) => new s.ArrayBuffer(9 * MB),
      (s: ReturnType<typeof scope>) => new s.Array(2 * MB),
      (s: ReturnType<typeof scope>) => s.Array(2 * MB),
      (s: ReturnType<typeof scope>) => s.Uint16Array.from({ length: 5 * MB }),
      (s: ReturnType<typeof scope>) =>
        new s.Uint8Array(6 * MB).slice().length +
        new s.Uint8Array(7 * MB).slice().length +
        new s.Uint8Array(8 * MB).length,
    ]) {
      const s = scope();
      expect(() => make(s), String(make)).toThrow(RangeError);
      expect(s.refused).toEqual(['refused']);
      // And from then on everything, so that code which catches the error gets no further.
      expect(() => new s.Uint8Array(0)).toThrow(RangeError);
      expect(s.refused).toEqual(['refused']);
    }
  });

  it('adds up the large pieces that are still held, and the small ones ever made', () => {
    const s = scope();
    const held = [new s.Uint8Array(8 * MB), new s.Uint8Array(8 * MB)];
    expect(() => held.push(new s.Uint8Array(8 * MB))).toThrow(RangeError);
    const t = scope();
    expect(() => {
      for (let i = 0; i < 100; i++) new t.Uint8Array(64 * 1024);
    }).toThrow(RangeError);
    expect(held).toHaveLength(2);
  });

  it('counts what the browser unpacks, and stops it', async () => {
    const { deflateSync } = process.getBuiltinModule('node:zlib');
    const unpack = async (s: ReturnType<typeof scope>, bytes: number): Promise<number> => {
      const { readable, writable } = new s.DecompressionStream('deflate');
      const writer = writable.getWriter();
      writer.write(deflateSync(Buffer.alloc(bytes))).catch(() => undefined);
      writer.close().catch(() => undefined);
      let total = 0;
      for await (const piece of readable as unknown as AsyncIterable<Uint8Array>) {
        total += piece.byteLength;
      }
      return total;
    };
    const s = scope();
    expect(await unpack(s, 3 * MB)).toBe(3 * MB);
    expect(s.refused).toEqual([]);
    await expect(unpack(s, 300 * MB)).rejects.toThrow(RangeError);
    expect(s.refused).toEqual(['refused']);
    // Many parts that are each allowed still add up.
    const t = scope();
    await expect(
      (async () => {
        const held = [];
        for (let i = 0; i < 10; i++) held.push(await unpack(t, 3 * MB));
      })(),
    ).resolves.toBeUndefined();
  });

  it('does not charge for looking at memory that is already there', () => {
    const s = scope();
    const piece = new s.Uint8Array(8 * MB);
    for (let i = 0; i < 100; i++) {
      expect(new s.Uint8Array(piece.buffer, i, 5)).toHaveLength(5);
      expect(piece.subarray(i)).toHaveLength(8 * MB - i);
      expect(new DataView(piece.buffer).byteLength).toBe(8 * MB);
    }
    expect(s.refused).toEqual([]);
  });

  it('leaves arrays and lists working as they did', () => {
    const s = scope();
    const bytes = new s.Uint8Array([1, 2, 3]);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(new Uint8Array(3) instanceof s.Uint8Array).toBe(true);
    expect(new Uint8Array(3) instanceof s.Uint16Array).toBe(false);
    expect(s.Uint8Array.name).toBe('Uint8Array');
    expect(s.Uint8Array.BYTES_PER_ELEMENT).toBe(1);
    expect([...bytes.map((value) => value * 2)]).toEqual([2, 4, 6]);
    expect(s.Uint8Array.of(7).slice()).toBeInstanceOf(s.Uint8Array);
    expect(new s.ArrayBuffer(4)).toBeInstanceOf(ArrayBuffer);
    expect(new s.Array(3).fill(1)).toEqual([1, 1, 1]);
    expect(s.Array(2, 5)).toEqual([2, 5]);
    expect(s.Array.isArray(new s.Array(1))).toBe(true);
    expect([] instanceof s.Array).toBe(true);
    expect(s.Array.from('ab')).toEqual(['a', 'b']);
    expect(Object.getPrototypeOf(new s.Array(1))).toBe(Array.prototype);
    expect(s.refused).toEqual([]);
  });
});
