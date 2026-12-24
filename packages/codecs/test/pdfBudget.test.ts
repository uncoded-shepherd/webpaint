import { describe, expect, it, vi } from 'vitest';
import {
  ArrayBudget,
  MAXIMUM_STEPS,
  PDF_ARRAY_LIMITS,
  WEBKIT_ARRAY_LIMITS,
  isWebKit,
  limitArrays,
  limitCollections,
  limitLists,
} from '../src/pdfBudget.ts';
import { MAXIMUM_PICTURE_PIXELS } from '../src/pdfGuard.ts';

const MB = 1024 * 1024;

/** A set of constructors of its own, so the test's real ones stay as they are. */
function scope(
  limits = {
    one: 8 * MB,
    live: 20 * MB,
    made: 100 * MB,
    small: 2 * MB,
    unpacked: 4 * MB,
    grown: MB,
  },
) {
  const refused: string[] = [];
  const budget = new ArrayBudget(limits, (why) => refused.push(why));
  const names = Object.getOwnPropertyNames(globalThis).filter((name) =>
    /Array(Buffer)?$|^DecompressionStream$|^(Map|Set)$/.test(name),
  );
  const made = Object.fromEntries(names.map((name) => [name, (globalThis as never)[name]]));
  limitArrays(made, budget);
  limitCollections(made, budget);
  // Lists of the worker share one prototype. This one is only for the lists made here.
  class List extends Array<unknown> {}
  limitLists(List.prototype, budget);
  return { ...(made as unknown as typeof globalThis), List, budget, refused };
}

/** Unpack that many zeros, or these bytes, and hold everything that comes out. */
async function unpack(s: ReturnType<typeof scope>, data: number | Uint8Array) {
  const { deflateSync } = process.getBuiltinModule('node:zlib');
  const { readable, writable } = new s.DecompressionStream('deflate');
  const writer = writable.getWriter();
  writer.write(deflateSync(typeof data === 'number' ? Buffer.alloc(data) : data)).catch(() => {});
  writer.close().catch(() => {});
  const pieces: Uint8Array[] = [];
  for await (const piece of readable as unknown as AsyncIterable<Uint8Array>) pieces.push(piece);
  return pieces;
}

/** A stream as pdf.js has them, of that many rows: each has its number in every byte. */
function rows(budget: ArrayBudget, count: number, row: number) {
  const stream = {
    buffer: new Uint8Array(0),
    bufferLength: 0,
    pos: 0,
    made: 0,
    largest: 0,
    reset(): void {
      budget.rewind(stream);
      stream.pos = 0;
    },
    getBytes(length: number): Uint8Array {
      budget.dropRead(stream);
      const end = stream.pos + length;
      while (stream.bufferLength < end && stream.made < count) {
        if (stream.buffer.length < stream.bufferLength + row) {
          const larger = new Uint8Array((stream.bufferLength + row) * 2);
          larger.set(stream.buffer.subarray(0, stream.bufferLength));
          stream.buffer = larger;
          stream.largest = Math.max(stream.largest, larger.length);
        }
        stream.buffer.fill(stream.made++, stream.bufferLength, stream.bufferLength + row);
        stream.bufferLength += row;
      }
      const start = stream.pos;
      stream.pos = Math.min(end, stream.bufferLength);
      return stream.buffer.subarray(start, stream.pos);
    },
  };
  return stream;
}

describe('the memory pdf.js may ask for', () => {
  it('has pictures read one after the other', async () => {
    const { budget } = scope();
    const order: string[] = [];
    const read = async (name: string, take: () => Promise<void>) => {
      const turn = await budget.pictureTurn();
      order.push(`${name} begins`);
      await take();
      order.push(`${name} ends`);
      budget.pictureDone(turn);
      // Twice, as when what follows the reading fails: the next one is not let in early.
      budget.pictureDone(turn);
    };
    let finish = () => {};
    const slow = new Promise<void>((resolve) => (finish = resolve));
    const all = [
      read('first', () => slow),
      read('second', async () => {}),
      read('third', async () => {}),
    ];
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toEqual(['first begins']);
    finish();
    await Promise.all(all);
    expect(order).toEqual([
      'first begins',
      'first ends',
      'second begins',
      'second ends',
      'third begins',
      'third ends',
    ]);
  });

  it('drops what was read of a stream read once, and does not begin it again', () => {
    const { budget } = scope();
    const stream = { buffer: new Uint8Array(4 * MB), bufferLength: 3 * MB, pos: 2 * MB };
    stream.buffer[2 * MB] = 7;
    // Any other stream is left as it is.
    budget.dropRead(stream);
    expect(stream.pos).toBe(2 * MB);
    budget.rewind(stream);
    budget.readOnce(stream);
    budget.dropRead(stream);
    expect(stream).toMatchObject({ pos: 0, bufferLength: MB });
    expect(stream.buffer[0]).toBe(7);
    expect(() => budget.rewind(stream)).toThrow('read only once');
    // A little that was read stays until there is more.
    stream.pos = 1000;
    budget.dropRead(stream);
    expect(stream.pos).toBe(1000);
    // All of it read: the last 64 KB stay, for an unpacker that copies from them.
    Object.assign(stream, { pos: 3 * MB, bufferLength: 3 * MB });
    stream.buffer[3 * MB - 1] = 9;
    budget.dropRead(stream);
    expect(stream).toMatchObject({ pos: 64 * 1024, bufferLength: 64 * 1024 });
    expect(stream.buffer[64 * 1024 - 1]).toBe(9);
    // And of a predictor, the row above.
    const rowsOf = { ...stream, pos: 3 * MB, bufferLength: 3 * MB, rowBytes: 300_000 };
    budget.readOnce(rowsOf);
    budget.dropRead(rowsOf);
    expect(rowsOf).toMatchObject({ pos: 300_000, bufferLength: 300_000 });
  });

  it('gives the rows of a picture as they are asked for, and keeps none of them', () => {
    const { budget } = scope();
    const [ROW, ROWS] = [300_000, 40];
    const stream = rows(budget, ROWS, ROW);
    const all = budget.rowsOf(stream, (ROWS + 1) * ROW);
    expect(all.length).toBe((ROWS + 1) * ROW);
    expect(new Set(all.subarray(0, ROW))).toEqual(new Set([0]));
    // A row that is not needed is passed over.
    expect(new Set(all.subarray(2 * ROW, 3 * ROW))).toEqual(new Set([2]));
    const last = all.subarray(39 * ROW, 41 * ROW);
    // The file ends a row early.
    expect(new Set(last.subarray(0, ROW))).toEqual(new Set([39]));
    expect(new Set(last.subarray(ROW))).toEqual(new Set([0]));
    expect(() => all.subarray(0, ROW)).toThrow('read only once');
    expect(() => stream.reset()).toThrow('read only once');
    // Of 12 MB, a few rows at the most were there at one time.
    expect(stream.largest).toBeLessThan(6 * MB);
  });

  it('holds the largest picture pdf.js is allowed, and three pieces of that size', () => {
    expect(PDF_ARRAY_LIMITS.one).toBe(MAXIMUM_PICTURE_PIXELS * 8);
    expect(PDF_ARRAY_LIMITS.live).toBe(PDF_ARRAY_LIMITS.one * 3);
    expect(PDF_ARRAY_LIMITS.small).toBeLessThanOrEqual(PDF_ARRAY_LIMITS.one);
  });

  it('is less in Safari, and in every browser of a phone made by Apple', () => {
    for (const [key, most] of Object.entries(WEBKIT_ARRAY_LIMITS)) {
      expect(most, key).toBeLessThan(PDF_ARRAY_LIMITS[key as keyof typeof PDF_ARRAY_LIMITS]);
    }
    // A page scanned at 600 dots an inch, Letter or A4, in color and in three pieces.
    expect(WEBKIT_ARRAY_LIMITS.live).toBeGreaterThanOrEqual(4960 * 7016 * 4 * 3);
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like';
    const phone =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like';
    expect(isWebKit(`${mac} Gecko) Version/18.5 Safari/605.1.15`)).toBe(true);
    expect(isWebKit(`${phone} Gecko) CriOS/137.0.7151.79 Mobile/15E148 Safari/604.1`)).toBe(true);
    expect(isWebKit(`${phone} Gecko) FxiOS/139.0 Mobile/15E148 Safari/605.1.15`)).toBe(true);
    const others = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko)';
    expect(isWebKit(`${others} Chrome/137.0.0.0 Safari/537.36`)).toBe(false);
    expect(isWebKit(`${others} HeadlessChrome/137.0.0.0 Safari/537.36`)).toBe(false);
    expect(isWebKit(`${others} Chrome/137.0.0.0 Safari/537.36 Edg/137.0.0.0`)).toBe(false);
    const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:139.0) Gecko/20100101 Firefox/139.0';
    expect(isWebKit(firefox)).toBe(false);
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
      expect(s.refused).toEqual(['tooLarge']);
      // And from then on everything, so that code which catches the error gets no further.
      expect(() => new s.Uint8Array(0)).toThrow(RangeError);
      expect(s.refused).toEqual(['tooLarge']);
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
    const s = scope();
    expect((await unpack(s, 3 * MB))[0]).toHaveLength(3 * MB);
    expect(s.refused).toEqual([]);
    await expect(unpack(s, 30 * MB)).rejects.toThrow(RangeError);
    expect(s.refused).toEqual(['tooLarge']);
    // Many parts that are each allowed still add up, for as long as they are held.
    const t = scope();
    const held: Uint8Array[] = [];
    const more = async () => {
      for (let i = 0; i < 10; i++) held.push(...(await unpack(t, 3 * MB)));
    };
    await expect(more()).rejects.toThrow(RangeError);
    // Five are 15 of the 20 MB. The sixth still gets here, but has no room to be joined.
    expect(held.map(({ length }) => length)).toEqual(Array(5).fill(3 * MB));
  });

  it('hands over what was unpacked in one piece, with every byte in its place', async () => {
    const s = scope();
    const bytes = Uint8Array.from({ length: 3 * MB }, (_, i) => (i * 7919) >>> 5);
    const pieces = await unpack(s, bytes);
    expect(pieces).toHaveLength(1);
    expect(Buffer.compare(pieces[0]!, bytes)).toBe(0);
    expect((await unpack(s, new Uint8Array(0))).map(({ length }) => length)).toEqual([0]);
  });

  it('takes off what is let go, once, and by any part of it', () => {
    const s = scope();
    for (let i = 0; i < 12; i++) {
      const piece = new s.Uint8Array(8 * MB);
      s.budget.release(i % 2 ? piece.subarray(5, 9) : piece.buffer);
      // A second time, or what was never counted, takes nothing off.
      s.budget.release(piece);
      s.budget.release(new Uint8Array(8 * MB));
    }
    expect(s.refused).toEqual([]);
    // All that was ever made has an end of its own: 96 of 100 MB so far.
    expect(() => new s.Uint8Array(5 * MB)).toThrow(RangeError);
    const t = scope();
    const held = [new t.Uint8Array(8 * MB), new t.Uint8Array(8 * MB)];
    t.budget.release(held[0]);
    t.budget.release(held[0]);
    held.push(new t.Uint8Array(8 * MB));
    expect(() => new t.Uint8Array(8 * MB)).toThrow(RangeError);
    expect(held).toHaveLength(3);
  });

  it('takes off every step a picture and its masks were read in', () => {
    const s = scope();
    for (let i = 0; i < 6; i++) {
      const step = (stream: object | null = null) => ({ buffer: new s.Uint8Array(3 * MB), stream });
      s.budget.releaseSteps({
        image: step(step({ buffer: null })),
        smask: { image: step(step()) },
        mask: [0, 255],
      });
    }
    expect(s.refused).toEqual([]);
    new s.Uint8Array(8 * MB);
  });

  it('takes off what the browser says is gone, unless that was known', () => {
    // When a browser says so is up to it, so here it is up to the test.
    const waiting = new Map<unknown, () => void>();
    vi.stubGlobal(
      'FinalizationRegistry',
      class {
        constructor(private readonly tell: (bytes: number) => void) {}
        register(_piece: object, bytes: number, key: unknown) {
          waiting.set(key, () => this.tell(bytes));
        }
        unregister(key: unknown) {
          waiting.delete(key);
        }
      },
    );
    const s = scope();
    vi.unstubAllGlobals();
    const pieces = [new s.Uint8Array(8 * MB), new s.Uint8Array(8 * MB)];
    s.budget.release(pieces[0]);
    expect(waiting.size).toBe(1);
    waiting.forEach((tell) => tell());
    pieces.push(new s.Uint8Array(8 * MB), new s.Uint8Array(8 * MB));
    expect(() => new s.Uint8Array(8 * MB)).toThrow(RangeError);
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

  it('counts what grows one entry at a time, in every way it can grow', () => {
    type S = ReturnType<typeof scope>;
    const native = Map.prototype as unknown as Record<string, unknown>;
    const ways: Record<string, (s: S) => (i: number) => unknown> = {
      'a list of numbers': (s) => {
        const list = new s.List();
        return (i) => list.push(i);
      },
      'a list of lists': (s) => {
        const list = new s.List();
        return () => list.push([], []);
      },
      'a list pushed to from a list': (s) => {
        const list = new s.List();
        return () => list.push(...[1, 2, 3, 4]);
      },
      'a Map': (s) => {
        const map = new s.Map();
        return (i) => map.set(i, i);
      },
      'many Maps': (s) => () => new s.Map(),
      'Maps made from entries': (s) => () => new s.Map([[1, 1]]),
      'a Set': (s) => {
        const set = new s.Set();
        return (i) => set.add(i);
      },
      'many Sets': (s) => () => new s.Set([1, 2]),
      'what pdf.js asks for itself': (s) => () => s.budget.grow(24),
    };
    if (native['getOrInsertComputed']) {
      ways['a Map filled on demand'] = (s) => {
        const map = new s.Map() as unknown as {
          getOrInsertComputed(key: number, make: () => number): number;
        };
        return (i) => map.getOrInsertComputed(i, () => i);
      };
    }
    for (const [way, make] of Object.entries(ways)) {
      const s = scope();
      const add = make(s);
      let i = 0;
      expect(() => {
        for (; i < 200_000; i++) add(i);
      }, way).toThrow(RangeError);
      expect(s.refused, way).toEqual(['tooLarge']);
      expect(i, way).toBeGreaterThan(2_000);
    }
  });

  it('counts long copies of lists for as long as they are held', () => {
    for (const copy of [
      (list: unknown[]) => list.slice(),
      (list: unknown[]) => list.concat([1]),
      (list: unknown[]) => list.map((one) => one),
      (list: unknown[]) => list.filter(() => true),
      (list: unknown[]) => list.flat(),
    ]) {
      const s = scope();
      const list = s.List.from({ length: MB / 2 }, () => 1);
      const held: unknown[][] = [];
      expect(() => {
        for (let i = 0; i < 10; i++) held.push(copy(list));
      }, String(copy)).toThrow(RangeError);
      expect(held.length, String(copy)).toBeGreaterThan(1);
    }
  });

  it('counts copies of one list for each that keeps one, and not the shortest', () => {
    const s = scope();
    const list = s.List.from({ length: 1000 }, () => 1);
    const held: unknown[][] = [];
    expect(() => {
      for (let i = 0; i < 100_000; i++) held.push(list.slice());
    }).toThrow(RangeError);
    expect(held.length).toBeGreaterThan(100);
    const other = scope();
    const short = other.List.from({ length: 100 }, () => 1);
    for (let i = 0; i < 100_000; i++) short.slice();
    expect(other.refused).toEqual([]);
  });

  it('leaves Maps, Sets and lists working as they did', () => {
    const s = scope();
    const map = new s.Map([[1, 'a']]).set(2, 'b');
    expect([...map]).toEqual([
      [1, 'a'],
      [2, 'b'],
    ]);
    expect(map).toBeInstanceOf(Map);
    expect(new Map() instanceof s.Map).toBe(true);
    expect(new Set() instanceof s.Set).toBe(true);
    expect(new Set() instanceof s.Map).toBe(false);
    expect([...new s.Set([1, 1, 2]).add(3)]).toEqual([1, 2, 3]);
    expect(structuredClone(map)).toEqual(new Map(map));
    const list = new s.List();
    expect(list.push('a')).toBe(1);
    expect(list.push()).toBe(1);
    expect(list.push('b', 'c')).toBe(3);
    expect(list.push(undefined)).toBe(4);
    expect([...list.slice(1, 3)]).toEqual(['b', 'c']);
    expect([...list.splice(0, 2, 'z')]).toEqual(['a', 'b']);
    expect([...list]).toEqual(['z', 'c', undefined]);
    expect(Object.keys(list)).toEqual(['0', '1', '2']);
    expect(s.refused).toEqual([]);
  });

  it('stops drawings that pdf.js collects, and says that it was their number', () => {
    const s = scope();
    for (let i = 0; i < MAXIMUM_STEPS; i++) s.budget.step();
    expect(() => s.budget.step()).toThrow(RangeError);
    expect(s.refused).toEqual(['tooManySteps']);
  });
});
