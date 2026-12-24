// What pdf.js may hold in memory while it reads one PDF.
//
// The check in pdfGuard.ts measures a file before pdf.js sees it, but pdf.js sizes
// many things by numbers found deep inside: a picture written into the drawing
// commands, a JPEG's own header, the row length of packed data, the table of a
// sampled function, a font's tables, a shading's grid. No check in front can follow
// every one of them without being a second PDF reader. They all end in the same
// few calls, though: a typed array, an ArrayBuffer or an Array of a given length,
// or the browser's own unpacker, which pdf.js lets run to the end of the data
// whatever it needs of it. Those calls are counted here, inside the worker pdf.js
// runs in, and the one that goes too far fails.
//
// The rest grows bit by bit. Maps, Sets and lists that are pushed to are counted
// here too, at each entry. A few loops grow something without any call at all, by
// writing past the end of a list or by adding to a text: the ones whose length the
// file decides are changed in pdf.js itself (patches/pdfjs-dist@*.patch), to ask
// `globalThis.pdfBudget`. So do the drawings inside patterns and glyphs, which
// pdf.js collects to the end before it sends anything, and the places where pdf.js
// makes something large for each entry of a list in the file: annotations, layers,
// functions, color spaces, shadings, fonts, filters. The list can be short in the file
// and name one object millions of times.
//
// docs/PDF_LIMITS.md names every such loop in pdf.js, and what ends it.
//
// Not counted: lists copied with "...", which are as long as the list they copy,
// single objects, and the memory of the two WebAssembly decoders, whose pictures
// are sized in pdfGuard.ts.
//
// Where each kind of thing in a PDF ends up:
// - Fonts and their tables, CMaps, color profiles: the packed part is measured in
//   pdfGuard.ts; the tables made from it are typed arrays, counted here.
// - Color lookup tables: 256 entries at the most, by the format.
// - Functions: a sampled one is an Array as long as its own numbers say, counted
//   here; a calculated one has a small stack in pdf.js.
// - Shadings and patterns: their grids are typed arrays, counted here; the
//   canvases they are drawn on are counted in pdf.ts.
// - Soft masks, and pictures inside any of the above: unpacked through the calls
//   counted here, and the pixels handed to the page are added up in pdf.ts.
// - Type 3 glyphs and forms used many times: every use is drawing steps, which
//   pdfSteps.ts and MAXIMUM_STEPS count, and what a use unpacks is counted here
//   each time.
// - Dictionaries, names, commands, character maps: Maps, counted here.
// - Arrays, the letters of a long text, the characters of a font's own table: lists
//   that are pushed to, counted here.

export interface ArrayLimits {
  /** The largest single piece. */
  readonly one: number;
  /** All large pieces that are still in use, as far as can be told. */
  readonly live: number;
  /** All large pieces ever made, let go or not. */
  readonly made: number;
  /** All small pieces ever made: they cannot be followed one by one. */
  readonly small: number;
  /** What one packed part may unpack to in the browser's unpacker. The same as in pdfGuard.ts. */
  readonly unpacked: number;
  /** Everything ever added to a list, a Map, a Set or a text that grows. */
  readonly grown: number;
}

const MB = 1024 * 1024;
/**
 * The largest picture pdf.js is allowed (twice the largest canvas) with 16 bits for
 * each of four channels is 512 MB in one piece. A piece that grows is made again
 * at twice the size each time, so three times that is what one such picture can
 * come to while it is read.
 */
export const PDF_ARRAY_LIMITS: ArrayLimits = {
  one: 512 * MB,
  live: 1536 * MB,
  made: 4096 * MB,
  small: 512 * MB,
  unpacked: 256 * MB,
  grown: 768 * MB,
};

/**
 * Safari takes two to three times as much memory for the same lists and arrays, gives it
 * back later, and on a phone the tab is gone at little more than 1 GB. An
 * ordinary document stays below a quarter of these.
 */
export const WEBKIT_ARRAY_LIMITS: ArrayLimits = {
  one: 256 * MB,
  live: 448 * MB,
  made: 3072 * MB,
  small: 192 * MB,
  unpacked: 128 * MB,
  grown: 192 * MB,
};

/**
 * On a phone every browser is this one. Nothing in the language tells how much memory
 * there is, so what the browser says of itself has to do.
 */
export const isWebKit = (agent: string): boolean =>
  agent.includes('AppleWebKit/') && !/Chrom(?:e|ium)\//.test(agent);

/**
 * Drawing steps on one page. Parts can repeat each other, so a small file can ask for
 * billions, and pdf.js keeps every one in memory.
 */
export const MAXIMUM_STEPS = 1_000_000;

/** What a thing that grows takes, as measured in browsers, with room for its own growth. */
const GROWN = {
  /** A list entry that holds all there is to it: a number, one letter. */
  entry: 12,
  /** One that holds an object or a text, which is there too. */
  held: 96,
  map: 200,
  mapEntry: 96,
  setEntry: 48,
} as const;

/** Pieces from this size on are followed until they are let go. */
const LARGE = 256 * 1024;
/**
 * The same for copies of lists. A thousand things in a file can each keep a copy of one
 * list, so this is lower. Shorter ones belong to something that is counted itself.
 */
const COPIED = 1024;
/** Packed bytes handed to the browser's unpacker at a time: 4 MB unpacked at the most. */
const FEED = 4096;
/** A list entry, which is a number or a reference. */
const BYTES_PER_ENTRY = 8;

const TYPED = [
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float16Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
] as const;

type Scope = Record<string, unknown>;
/** Newer than the language level of this project, and than some browsers. */
interface Emptied {
  transfer?(length: number): unknown;
}
type Constructor = new (...args: unknown[]) => object;
export type Refusal = 'tooLarge' | 'tooManySteps';

/** A stream of pdf.js: what it has unpacked, and the stream it unpacks. */
interface Step {
  readonly buffer?: object | null;
  readonly stream?: Step | null;
}
/** A picture of pdf.js, as far as it matters here. A mask can also be a list of colors. */
interface Decoded {
  readonly image?: Step | null;
  readonly smask?: object | null;
  readonly mask?: object | null;
}

/** A stream of pdf.js that unpacks into a buffer of its own. */
interface ReadStream {
  buffer: Uint8Array;
  bufferLength: number;
  pos: number;
  /** Of a predictor: the length of a row. */
  rowBytes?: number;
}
/** A stream of pdf.js that is read a part at a time. */
interface RowStream extends ReadStream {
  reset(): void;
  getBytes(length: number): Uint8Array;
}
/** Bytes that are read when they are asked for, front to back. */
interface Rows {
  readonly length: number;
  subarray(start: number, end: number): Uint8Array;
}
/** What is read of a stream read once is dropped in pieces of at least this. */
const DROP_AFTER = 1024 * 1024;
/** What stays of a stream read once: the 32 KB a packed part may copy from, and more. */
const KEEP = 64 * 1024;

const bufferOf = (piece: object): object => (ArrayBuffer.isView(piece) ? piece.buffer : piece);

export class ArrayBudget {
  private limits: ArrayLimits;
  private readonly refuse: (why: Refusal) => void;
  private live = 0;
  private made = 0;
  private small = 0;
  private grown = 0;
  private steps = 0;
  private over = false;
  /** Done when the picture being read is. */
  private turn = Promise.resolve();
  // Tells when a piece is gone without holding on to it. A weak reference would
  // keep every piece until the running task ends, which can be a whole page. So can the
  // browser with this: what is known to be let go is taken off by `release`.
  private readonly gone = new FinalizationRegistry<number>((bytes) => (this.live -= bytes));
  /** What each piece was counted with, by its buffer: any view of it will do. */
  private readonly counted = new WeakMap<object, number>();

  constructor(limits: ArrayLimits, refuse: (why: Refusal) => void) {
    this.limits = limits;
    this.refuse = refuse;
  }

  /** Before the piece is made. Throws when it is one too many. */
  charge(bytes: number): void {
    if (!(bytes >= 0)) return;
    if (bytes < LARGE) {
      this.small += bytes;
      if (this.small > this.limits.small) this.fail();
      return;
    }
    if (bytes > this.limits.one || !this.hasRoomFor(bytes)) this.fail();
  }

  /** After it was made. */
  follow(piece: object, bytes: number): void {
    if (bytes >= LARGE) this.hold(piece, bytes);
  }

  /**
   * The piece this is, or is a part of, is not needed any more. Browsers say so
   * themselves only when a page is done, and a page of photos would be refused long
   * before for memory that nobody holds.
   */
  release(piece: object | null | undefined): void {
    if (!piece) return;
    const key = bufferOf(piece);
    const bytes = this.counted.get(key);
    if (bytes === undefined) return;
    this.counted.delete(key);
    this.gone.unregister(key);
    this.live -= bytes;
  }

  /** The points of a picture were read. What it was unpacked into on the way is not read again. */
  releaseSteps(picture: Decoded): void {
    for (const one of [picture, picture.smask, picture.mask]) {
      const { image } = (one ?? {}) as Decoded;
      for (let step = image; step; step = step.stream) this.release(step.buffer);
    }
  }

  /**
   * Waits until the picture before is read. pdf.js begins to read the next one before the
   * last is done, and two large ones at once take twice the memory: in Safari, two of 33
   * megapixels were refused that fit one after the other. What this gives goes to
   * `pictureDone`.
   */
  async pictureTurn(): Promise<() => void> {
    const before = this.turn;
    let done = (): void => {};
    this.turn = new Promise((resolve) => (done = resolve));
    await before;
    return done;
  }

  /** The picture was read, or could not be. Twice is the same as once. */
  pictureDone(turn: (() => void) | undefined): void {
    turn?.();
  }

  /**
   * The most points a picture is read with, from pdf.ts before the page is drawn. One
   * larger than this is read at a half, a quarter or less of its width and height:
   * it is drawn smaller than that anyway, and at full size two photos of a scanner
   * are too much for a phone.
   */
  pictureArea = Infinity;

  /** Streams read once, front to back, and how much of each is gone. */
  private readonly readers = new WeakMap<object, number>();

  /**
   * The stream a predictor reads is read once, a row at a time, and pdf.js would keep
   * everything it unpacked to the end: for a picture of 33 megapixels, 100 MB that
   * nobody reads again.
   */
  readOnce(stream: object): void {
    if (!this.readers.has(stream)) this.readers.set(stream, 0);
  }

  /**
   * Before such a stream gives out more: what was read of it goes. Its last part stays,
   * as an unpacker copies from what it unpacked before, and a predictor from the row above.
   */
  dropRead(stream: ReadStream): void {
    const gone = this.readers.get(stream);
    const cut = Math.min(stream.pos, stream.bufferLength - Math.max(KEEP, stream.rowBytes ?? 0));
    if (gone === undefined || cut < DROP_AFTER) return;
    stream.buffer.copyWithin(0, cut, stream.bufferLength);
    stream.bufferLength -= cut;
    this.readers.set(stream, gone + cut);
    stream.pos -= cut;
  }

  /**
   * The rows of a picture, as pdf.js reads them to make it smaller: front to back, a
   * few at a time. Each part is read when it is asked for, and nothing is kept of it.
   */
  rowsOf(stream: RowStream, length: number): Rows {
    stream.reset();
    this.readOnce(stream);
    let at = 0;
    const skip = (to: number): void => {
      for (; at < to; at += DROP_AFTER) stream.getBytes(Math.min(DROP_AFTER, to - at));
      at = to;
    };
    return {
      length,
      subarray: (start, end) => {
        if (start < at) throw new Error('This part of the PDF can be read only once.');
        skip(start);
        const bytes = stream.getBytes(end - start);
        at = end;
        if (bytes.length === end - start) return bytes;
        // A file cut short: what is missing is left dark, as a picture that ends early.
        const all = new Uint8Array(end - start);
        all.set(bytes);
        return all;
      },
    };
  }

  /** A stream something was dropped of cannot begin again. */
  rewind(stream: object): void {
    if (this.readers.get(stream)) throw new Error('This part of the PDF can be read only once.');
  }

  private hasRoomFor(bytes: number): boolean {
    return this.live + bytes <= this.limits.live && this.made + bytes <= this.limits.made;
  }
  private hold(piece: object, bytes: number): void {
    const key = bufferOf(piece);
    this.gone.register(piece, bytes, key);
    this.counted.set(key, bytes);
    this.live += bytes;
    this.made += bytes;
  }

  /** A copy of a list, long enough to matter. */
  copied(list: unknown[]): void {
    const bytes = list.length * BYTES_PER_ENTRY;
    if (bytes < COPIED) return;
    if (this.live + bytes > this.limits.live) this.fail();
    this.gone.register(list, bytes);
    this.live += bytes;
  }

  /** A piece the browser's unpacker made, of whatever size, and all of its part so far. */
  unpacked(piece: Uint8Array, soFar: number): void {
    if (soFar > this.limits.unpacked || !this.hasRoomFor(piece.byteLength)) this.fail();
    this.hold(piece, piece.byteLength);
  }

  /** Before something that grows takes that much more. */
  grow(bytes: number): void {
    this.grown += bytes;
    if (this.grown > this.limits.grown) this.fail();
  }

  /** One drawing step inside a pattern or a glyph, which pdf.js holds until it has them all. */
  step(): void {
    if (++this.steps > MAXIMUM_STEPS) this.fail('tooManySteps');
  }

  /** One past the size it is told to draw, which pdf.js would leave out and not mention. */
  refusePicture(): never {
    this.fail();
  }

  private fail(why: Refusal = 'tooLarge'): never {
    if (!this.over) {
      this.over = true;
      this.refuse(why);
    }
    // Whatever catches this, every later piece fails the same way.
    this.limits = { one: -1, live: -1, made: -1, small: -1, unpacked: -1, grown: -1 };
    throw new RangeError('This PDF needs more memory than a page may take.');
  }
}

/** What a constructor is about to allocate, in elements. Views of existing memory are free. */
function requested(first: unknown, isBuffer: (value: unknown) => boolean): number {
  if (typeof first === 'number') return first;
  if (first === null || typeof first !== 'object' || isBuffer(first)) return 0;
  const { length } = first as { length?: unknown };
  return typeof length === 'number' ? length : 0;
}

/**
 * Replaces the array constructors of `scope` with ones that ask the budget first.
 * Must run before pdf.js is loaded, so that pdf.js finds these.
 */
export function limitArrays(scope: Scope, budget: ArrayBudget): void {
  const NativeBuffer = scope['ArrayBuffer'] as Constructor;
  const NativeShared = scope['SharedArrayBuffer'] as Constructor | undefined;
  const isBuffer = (value: unknown): boolean =>
    value instanceof NativeBuffer || (NativeShared !== undefined && value instanceof NativeShared);

  const counted = (Native: Constructor, bytesPerElement: number): Constructor => {
    const Counted = class extends Native {
      constructor(...args: unknown[]) {
        const bytes = requested(args[0], isBuffer) * bytesPerElement;
        budget.charge(bytes);
        super(...args);
        budget.follow(this, bytes);
      }

      // Arrays that arrive in a message were made by the browser, not by this class.
      static override [Symbol.hasInstance](value: unknown): boolean {
        return value instanceof Native;
      }
    };
    Object.defineProperty(Counted, 'name', { value: Native.name });
    return Counted;
  };

  for (const name of TYPED) {
    const Native = scope[name] as (Constructor & { BYTES_PER_ELEMENT: number }) | undefined;
    if (Native) scope[name] = counted(Native, Native.BYTES_PER_ELEMENT);
  }
  scope['ArrayBuffer'] = counted(NativeBuffer, 1);

  const joined = (parts: readonly Uint8Array[], length: number): Uint8Array<ArrayBuffer> => {
    const Bytes = scope['Uint8Array'] as Uint8ArrayConstructor;
    const all = new Bytes(length);
    let at = 0;
    for (const part of parts) {
      all.set(part, at);
      at += part.byteLength;
    }
    for (const { buffer } of parts) {
      budget.release(buffer);
      // Gives the memory back at once, where the browser can.
      (buffer as Emptied).transfer?.(0);
    }
    return all;
  };

  type Unpacker = new (format: string) => {
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream;
  };
  const NativeUnpacker = scope['DecompressionStream'] as Unpacker | undefined;
  if (NativeUnpacker) {
    const Native = NativeUnpacker;
    scope['DecompressionStream'] = class DecompressionStream {
      readonly readable: ReadableStream<Uint8Array>;
      readonly writable: WritableStream;

      constructor(format: string) {
        const native = new Native(format);
        const feed = native.writable.getWriter();
        const parts: Uint8Array[] = [];
        let soFar = 0;
        // Fed a little at a time, and no faster than the result is taken: given all
        // of the data at once, the browser unpacks all of it before anyone can count.
        this.writable = new WritableStream<Uint8Array>({
          async write(data) {
            for (let at = 0; at < data.byteLength; at += FEED) {
              await feed.ready;
              feed.write(data.subarray(at, at + FEED)).catch(() => undefined);
            }
          },
          close: () => feed.close(),
          abort: (reason) => feed.abort(reason),
        });
        // The next piece is only taken once this one has been counted. The reader gets
        // all of them as one: pdf.js would join them itself, and nobody would know that
        // the pieces are not needed after that.
        this.readable = native.readable.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(piece) {
              soFar += piece.byteLength;
              budget.unpacked(piece, soFar);
              parts.push(piece);
            },
            flush(controller) {
              controller.enqueue(parts.length === 1 ? parts[0]! : joined(parts, soFar));
            },
          }),
        );
      }
    };
  }

  // Array is also called without "new", which a class does not allow. Sharing the
  // prototype keeps every list a plain one.
  const NativeArray = scope['Array'] as Constructor & { prototype: object };
  const CountedArray = function (this: unknown, ...args: unknown[]): object {
    const entries = args.length === 1 && typeof args[0] === 'number' ? args[0] : 0;
    const bytes = entries * BYTES_PER_ENTRY;
    budget.charge(bytes);
    const list = Reflect.construct(NativeArray, args, new.target ?? NativeArray) as object;
    budget.follow(list, bytes);
    return list;
  };
  Object.setPrototypeOf(CountedArray, NativeArray);
  CountedArray.prototype = NativeArray.prototype;
  scope['Array'] = CountedArray;
}

/**
 * The same for Maps and Sets. Everything that needs to put something into one, their
 * own constructors too, goes through the methods changed here.
 */
export function limitCollections(scope: Scope, budget: ArrayBudget): void {
  const NativeMap = scope['Map'] as MapConstructor;
  scope['Map'] = class Map<K, V> extends NativeMap<K, V> {
    constructor(entries?: Iterable<readonly [K, V]> | null) {
      budget.grow(GROWN.map);
      super(entries);
    }

    override set(key: K, value: V): this {
      budget.grow(GROWN.mapEntry);
      return super.set(key, value);
    }

    // Maps that arrive in a message were made by the browser, not by this class.
    static override [Symbol.hasInstance](value: unknown): boolean {
      return value instanceof NativeMap;
    }
  };
  // These two, where the browser has them, put an entry in without calling "set".
  const methods = (scope['Map'] as MapConstructor).prototype as unknown as Record<string, unknown>;
  for (const name of ['getOrInsert', 'getOrInsertComputed']) {
    const native = methods[name] as
      ((this: unknown, key: unknown, value: unknown) => unknown) | undefined;
    if (!native) continue;
    methods[name] = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
      if (!this.has(key)) budget.grow(GROWN.mapEntry);
      return native.call(this, key, value);
    };
  }
  const NativeSet = scope['Set'] as SetConstructor;
  scope['Set'] = class Set<T> extends NativeSet<T> {
    constructor(values?: Iterable<T> | null) {
      budget.grow(GROWN.map);
      super(values);
    }

    override add(value: T): this {
      budget.grow(GROWN.setEntry);
      return super.add(value);
    }

    static override [Symbol.hasInstance](value: unknown): boolean {
      return value instanceof NativeSet;
    }
  };
}

type ListMethod = (this: unknown[], ...args: unknown[]) => unknown;

/**
 * And for lists. `prototype` is the one that every list shares, also those written as
 * `[]`, so this cannot be undone and is only for the worker pdf.js has to itself.
 */
export function limitLists(prototype: unknown[], budget: ArrayBudget): void {
  const methods = prototype as unknown as Record<string, ListMethod>;
  const weigh = (item: unknown): number =>
    (typeof item === 'object' && item !== null) || (typeof item === 'string' && item.length > 1)
      ? GROWN.held
      : GROWN.entry;
  const replace = (name: string, value: ListMethod): void => {
    Object.defineProperty(prototype, name, { value, writable: true, configurable: true });
  };

  const push = methods['push']!;
  replace('push', function (...items) {
    // Nearly every call has one item, and there are millions of them.
    if (items.length === 1) {
      budget.grow(weigh(items[0]));
      return push.call(this, items[0]);
    }
    for (const item of items) budget.grow(weigh(item));
    return Reflect.apply(push, this, items);
  });

  // Copies. A long one counts for as long as it is held.
  for (const name of ['slice', 'concat', 'splice', 'map', 'filter', 'flat']) {
    const native = methods[name]!;
    replace(name, function (...args) {
      const list = Reflect.apply(native, this, args) as unknown[];
      budget.copied(list);
      return list;
    });
  }
}
