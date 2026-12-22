import { Bitmap } from '@app/engine';
import { Inflate } from 'fflate';
import { CodecError } from './errors.ts';
import { DEFLATE_RATIO, unreadable } from './limits.ts';

/** Far more than any contract has. */
export const MAXIMUM_PDF_PAGES = 10_000;
/** The most one compressed part of a PDF may unpack to: the largest canvas, twice over. */
const MAXIMUM_STREAM_BYTES = 256 * 1024 * 1024;
/**
 * And all of them together, so that many large parts are no way round it. Pictures
 * are left out: a long scan has more than this in them, and only the page that is
 * opened has its pictures unpacked. What one page may take is counted while it is
 * drawn (pdfBudget.ts, and the pictures pdf.ts receives).
 */
const MAXIMUM_TOTAL_BYTES = 1024 * 1024 * 1024;
/** A JPEG packed once more is kept whole to read its header. Real ones are far smaller. */
const MAXIMUM_PACKED_JPEG_BYTES = 64 * 1024 * 1024;
/** One row of a part that is stored as differences between rows. pdf.js keeps two. */
const MAXIMUM_ROW_BYTES = 16 * 1024 * 1024;
/** A part that holds other parts is kept whole to be searched. Honest ones are small. */
const MAXIMUM_OBJECT_STREAM_BYTES = 32 * 1024 * 1024;
/** The largest picture inside a page. pdf.js is told the same number. */
export const MAXIMUM_PICTURE_PIXELS = Bitmap.maximumPixelCount * 2;
/** How often each byte may be looked at. A file made to be read over and over runs out. */
const WORK_PER_BYTE = 8;

interface Work {
  left: number;
}

function spend(work: Work, bytes: number): void {
  work.left -= bytes;
  if (work.left < 0) throw unsafe();
}

/**
 * Neither PDF library limits how far a compressed part unpacks, so a small file
 * could take all the memory there is. Every part is unpacked here first, and thrown
 * away piece by piece, to see where it ends.
 *
 * The parts are found as a reader finds them: an object starts at "obj", and its
 * dictionary is read token by token. Searching for the words instead would be
 * fooled by a string or a comment that contains them.
 *
 * An encrypted file is refused whole: what its parts unpack to cannot be seen from
 * outside, with a password or without one.
 */
export function checkPdfStreams(bytes: Uint8Array): void {
  const work: Work = { left: bytes.length * WORK_PER_BYTE + 1_000_000 };
  for (let at = 0; (at = bytes.indexOf(0x74, at)) >= 0; at++) {
    if (!TRAILER.every((byte, i) => bytes[at + i] === byte)) continue;
    const dictionary = new DictionaryReader(bytes, at + TRAILER.length, work).dictionary();
    if (dictionary && present(dictionary, 'Encrypt')) throw lockedPdf();
  }
  let total = 0;
  let [jpx, jpeg] = [false, false];
  for (let at = 0; (at = bytes.indexOf(0x6f, at)) >= 0; at++) {
    // "obj", but not the end of "endobj".
    if (bytes[at + 1] !== 0x62 || bytes[at + 2] !== 0x6a || isLetter(bytes[at - 1])) continue;
    const reader = new DictionaryReader(bytes, at + 3, work);
    const dictionary = reader.dictionary();
    if (!dictionary) continue;
    // The trailer of a newer file is an object like any other.
    if (present(dictionary, 'Encrypt')) throw lockedPdf();
    if (!reader.streamFollows()) continue;
    const stream = describe(dictionary);
    const starts = dataStarts(bytes, reader.at);
    starts.forEach((start, i) => {
      // The last start is the one pdf.js uses.
      const size = unpackedSize(bytes.subarray(start), stream, i === starts.length - 1, work);
      if (!stream.isPicture) total += size;
      if (total > MAXIMUM_TOTAL_BYTES) throw tooLarge();
    });
    jpx ||= stream.filters.includes('JPXDecode');
    jpeg ||= stream.filters.includes('DCTDecode');
  }
  // Where such a picture ends is for its decoder to say, so every header in the file counts.
  if (jpx) checkJpxSizes(bytes, work);
  if (jpeg) checkJpegSizes(bytes, work);
}

const TRAILER = Array.from('trailer', (letter) => letter.charCodeAt(0));

const isLetter = (byte = 0): boolean => (byte | 32) >= 0x61 && (byte | 32) <= 0x7a;

const tooLarge = (): CodecError =>
  new CodecError('tooLarge', 'This PDF unpacks to more than can be opened safely.');
const unsafe = (): CodecError =>
  unreadable('This PDF is packed in a way that is not safe to open.');
export const lockedPdf = (cause?: unknown): CodecError =>
  new CodecError(
    'locked',
    'This PDF is locked or protected. Print it to a new PDF, or save a copy without the protection, then open that.',
    cause === undefined ? undefined : { cause },
  );

/** The data starts on the next line. When that is not right here, readers disagree. */
function dataStarts(bytes: Uint8Array, from: number): number[] {
  let at = from;
  while (at < bytes.length && bytes[at] !== 10 && bytes[at] !== 13) at++;
  const next = bytes[at] === 13 && bytes[at + 1] === 10 ? at + 2 : at + 1;
  return at === from ? [next] : [from, next];
}

const SHORT_NAMES: Readonly<Record<string, string>> = {
  Fl: 'FlateDecode',
  LZW: 'LZWDecode',
  RL: 'RunLengthDecode',
  A85: 'ASCII85Decode',
  AHx: 'ASCIIHexDecode',
  CCF: 'CCITTFaxDecode',
  JPX: 'JPXDecode',
  DCT: 'DCTDecode',
};
/** These unpack to whatever size their own headers or parameters say. */
const PICTURE_FILTERS: ReadonlySet<string> = new Set([
  'CCITTFaxDecode',
  'JBIG2Decode',
  'JPXDecode',
]);

interface StreamFacts {
  readonly dictionary: Dictionary;
  readonly filters: readonly string[];
  /** A part that holds other parts. pdf.js asks for no more than these two entries. */
  readonly holdsObjects: boolean;
  readonly isPicture: boolean;
}

const present = (dictionary: Dictionary, key: string): boolean =>
  (dictionary.get(key) ?? []).some((value) => value !== 'null');

function describe(dictionary: Dictionary): StreamFacts {
  const kinds = dictionary.get('Subtype') ?? [];
  return {
    dictionary,
    filters: filterNames(dictionary),
    holdsObjects:
      (present(dictionary, 'First') && present(dictionary, 'N')) ||
      (dictionary.get('Type') ?? []).includes('/ObjStm'),
    isPicture: kinds.length > 0 && kinds.every((kind) => kind === '/Image'),
  };
}

function filterNames(dictionary: Dictionary): string[] {
  const found = [
    ...(dictionary.get('Filter') ?? []),
    // A stream can also carry "F" as the name of a file, which is no filter.
    ...(dictionary.get('F') ?? []).filter(
      (value) => value !== '()' && value !== 'null' && !(value instanceof Map),
    ),
  ];
  if (found.length === 0) return [];
  // Two answers, or an answer that is somewhere else in the file.
  if (found.length > 1) throw unsafe();
  const names = Array.isArray(found[0]) ? (found[0] as Value[]) : [found[0]!];
  return names.map((name) => {
    if (typeof name === 'string' && name.startsWith('/')) {
      return SHORT_NAMES[name.slice(1)] ?? name.slice(1);
    }
    if (name === 'null') return '';
    throw unsafe();
  });
}

function unpackedSize(data: Uint8Array, stream: StreamFacts, primary: boolean, work: Work): number {
  const filters = [...stream.filters];
  let inLetters = false;
  while (filters[0] === 'ASCII85Decode' || filters[0] === 'ASCIIHexDecode') {
    data = filters.shift() === 'ASCII85Decode' ? fromAscii85(data, work) : fromHex(data, work);
    inLetters = true;
  }
  if (stream.holdsObjects) return objectStreamSize(data, filters, stream.dictionary, primary, work);
  const isJpeg = filters.at(-1) === 'DCTDecode';
  if (isJpeg && inLetters && filters.length === 1) checkJpegSizes(data, work);
  const packed = filters.filter((name) =>
    /^(Flate|LZW|RunLength|Brotli|CCITTFax|JBIG2|JPX|ASCII.*)Decode$/.test(name),
  );
  if (packed.length === 0) return 0;
  // Compressing twice squares the ratio, and nothing honest does it. Brotli can say
  // "a billion zeros" in a few bytes.
  if (packed.length > 1 || packed[0] !== filters[0] || packed[0] === 'BrotliDecode') throw unsafe();
  if (PICTURE_FILTERS.has(packed[0]!)) {
    // As drawing commands or a font they would unpack with no limit at all.
    if (!stream.isPicture || filters.length !== 1) throw unsafe();
    checkPicture(stream.dictionary, packed[0]!);
    if (packed[0] === 'JPXDecode' && inLetters) checkJpxSizes(data, work);
    return 0;
  }
  checkRows(stream.dictionary);
  if (packed[0] === 'FlateDecode') {
    const kept: Uint8Array[] = [];
    const { size, failed } = isJpeg
      ? inflate(data, MAXIMUM_PACKED_JPEG_BYTES, work, (chunk) => kept.push(chunk.slice()))
      : inflate(data, MAXIMUM_STREAM_BYTES, work);
    // pdf.js reads on past some damage that stops this reader, to who knows where.
    if (failed && primary) throw unsafe();
    // The JPEG inside says its own size, and that is the one its decoder goes by.
    if (isJpeg) checkJpegSizes(joined(kept), work);
    return size;
  }
  // A JPEG behind these would have to be unpacked and kept to be read. Nothing writes one.
  if (isJpeg) throw unsafe();
  if (packed[0] === 'RunLengthDecode') return runLengthSize(data, work);
  // The two dialects widen their codes at different moments.
  return Math.max(lzwSize(data, 0, work), lzwSize(data, 1, work));
}

function joined(chunks: readonly Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.length;
  }
  return whole;
}

/**
 * Data stored as differences between rows is rebuilt a row at a time, and pdf.js makes
 * each row as long as these numbers say before it has read a byte. Numbers that are
 * somewhere else in the file are not looked up here: what they cost is counted
 * while the page is drawn.
 */
function checkRows(dictionary: Dictionary): void {
  const given = [...(dictionary.get('DecodeParms') ?? []), ...(dictionary.get('DP') ?? [])].flatMap(
    (value) => (Array.isArray(value) ? (value as Value[]) : [value]),
  );
  for (const parameters of given) {
    if (!(parameters instanceof Map)) continue;
    const number = (key: string, otherwise: number): number =>
      parameters.has(key) ? whole(parameters, key) : otherwise;
    if (!parameters.has('Predictor') || whole(parameters, 'Predictor') === 1) continue;
    const row = number('Columns', 1) * number('Colors', 1) * number('BitsPerComponent', 8);
    // Not a number: one of them is a reference, or written twice.
    if (row / 8 > MAXIMUM_ROW_BYTES) throw tooLarge();
  }
}

/** The one whole number an entry gives, under either of its names. */
function whole(dictionary: Dictionary, ...keys: string[]): number {
  const values = keys.flatMap((key) => dictionary.get(key) ?? []);
  const [value] = values;
  return values.length === 1 && typeof value === 'string' && /^\d{1,15}$/.test(value)
    ? Number(value)
    : Number.NaN;
}

/** The decoders make a picture as large as these numbers say, so they have to be here to read. */
function checkPicture(dictionary: Dictionary, filter: string): void {
  const [width, height] = [whole(dictionary, 'Width', 'W'), whole(dictionary, 'Height', 'H')];
  if (!(width > 0 && height > 0)) throw unsafe();
  if (width * height > MAXIMUM_PICTURE_PIXELS) throw tooLarge();
  if (filter !== 'CCITTFaxDecode') return;
  const given = [...(dictionary.get('DecodeParms') ?? []), ...(dictionary.get('DP') ?? [])]
    .flatMap((value) => (Array.isArray(value) ? (value as Value[]) : [value]))
    .filter((value) => value !== 'null');
  if (given.length === 0) return;
  const [parameters] = given;
  if (given.length > 1 || !(parameters instanceof Map)) throw unsafe();
  // A fax line is 1728 dots unless it says otherwise, and the picture's height is the default.
  const columns = parameters.has('Columns') ? whole(parameters, 'Columns') : 1728;
  const rows = parameters.has('Rows') ? whole(parameters, 'Rows') : 0;
  if (!(columns * Math.max(rows, height) <= MAXIMUM_PICTURE_PIXELS)) throw tooLarge();
}

/**
 * A JPEG 2000 picture is as large as its own header says, whatever the PDF says. A real
 * header's length matches the channels it lists; other bytes that look like one are chance.
 */
function checkJpxSizes(data: Uint8Array, work: Work): void {
  spend(work, data.length);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let at = 0; (at = data.indexOf(0xff, at)) >= 0 && at + 42 <= data.length; at++) {
    if (data[at + 1] !== 0x4f || data[at + 2] !== 0xff || data[at + 3] !== 0x51) continue;
    const channels = view.getUint16(at + 40);
    if (view.getUint16(at + 4) !== 38 + 3 * channels) continue;
    const width = view.getUint32(at + 8) - view.getUint32(at + 16);
    const height = view.getUint32(at + 12) - view.getUint32(at + 20);
    if (!(width * height * channels <= MAXIMUM_PICTURE_PIXELS * 4)) throw tooLarge();
  }
}

/**
 * A JPEG is as large as its own header says too. In the picture data itself no byte
 * pair can look like a header, so chance has only the rest of the file to work with,
 * and has to get the length and every channel's entry right as well.
 */
function checkJpegSizes(data: Uint8Array, work: Work): void {
  spend(work, data.length);
  for (let at = 0; (at = data.indexOf(0xff, at)) >= 0 && at + 13 <= data.length; at++) {
    const marker = data[at + 1]!;
    // The sixteen kinds of frame header, less the three other things in that range.
    if (marker < 0xc0 || marker > 0xcf || marker === 0xc4 || marker === 0xc8 || marker === 0xcc) {
      continue;
    }
    const channels = data[at + 9]!;
    const length = (data[at + 2]! << 8) | data[at + 3]!;
    if (channels < 1 || channels > 4 || length !== 8 + 3 * channels) continue;
    if (at + 10 + 3 * channels > data.length) continue;
    let real = true;
    for (let channel = 0; channel < channels; channel++) {
      const sampling = data[at + 11 + 3 * channel]!;
      const [across, down] = [sampling >> 4, sampling & 15];
      real &&= across >= 1 && across <= 4 && down >= 1 && down <= 4;
      real &&= data[at + 12 + 3 * channel]! <= 3;
    }
    if (!real) continue;
    // A height of zero means "told later", and later it can be told anything.
    const height = (data[at + 5]! << 8) | data[at + 6]! || 65535;
    const width = (data[at + 7]! << 8) | data[at + 8]!;
    if (width * height > MAXIMUM_PICTURE_PIXELS) throw tooLarge();
  }
}

/**
 * pdf.js reads the objects inside such a part wherever its numbers point, and makes a
 * stream of any that says it is one: packing inside packing, with nothing measured.
 * No honest file puts a stream there, so none may be there to find.
 */
function objectStreamSize(
  data: Uint8Array,
  filters: readonly string[],
  dictionary: Dictionary,
  primary: boolean,
  work: Work,
): number {
  // Left as it is, the numbers would point anywhere in the file. A predictor would
  // turn the bytes searched here into other ones.
  if (filters.length !== 1 || filters[0] !== 'FlateDecode') throw unsafe();
  if (present(dictionary, 'DecodeParms') || present(dictionary, 'DP')) throw unsafe();
  const kept: Uint8Array[] = [];
  const { size, clean } = inflate(data, MAXIMUM_OBJECT_STREAM_BYTES, work, (chunk) =>
    kept.push(chunk.slice()),
  );
  if (!clean) {
    if (primary) throw unsafe();
    return size;
  }
  if (holdsStream(joined(kept))) throw unsafe();
  return size;
}

const STREAM = Array.from('stream', (letter) => letter.charCodeAt(0));

/** A dictionary's end with "stream" as the next word, spaces and comments aside. */
function holdsStream(data: Uint8Array): boolean {
  let [comment, lineEnd] = [-1, -1];
  for (let at = 0; (at = data.indexOf(0x3e, at)) >= 0; at++) {
    if (data[at + 1] !== 0x3e) continue;
    let next = at + 2;
    for (;;) {
      while (next < data.length && isSpace(data[next]!)) next++;
      if (data[next] !== 0x25) break;
      // One long comment full of ">>" is walked once, not once for each.
      if (next < comment || next >= lineEnd) {
        comment = next;
        lineEnd = next;
        while (lineEnd < data.length && data[lineEnd] !== 10 && data[lineEnd] !== 13) lineEnd++;
      }
      next = lineEnd;
    }
    if (STREAM.every((byte, i) => data[next + i] === byte)) return true;
  }
  return false;
}

interface Inflated {
  readonly size: number;
  /** Ended at its own end mark. */
  readonly clean: boolean;
  /** Stopped at damage. */
  readonly failed: boolean;
}

function inflate(
  data: Uint8Array,
  limit: number,
  work: Work,
  keep?: (chunk: Uint8Array) => void,
): Inflated {
  // pdf.js checks the two bytes of zlib header and reads nothing when they are wrong.
  const [method, flags] = [data[0] ?? 0, data[1] ?? 0];
  if (data.length < 2 || (method & 15) !== 8 || ((method << 8) + flags) % 31 !== 0 || flags & 32) {
    return { size: 0, clean: false, failed: false };
  }
  let size = 0;
  const inflater = new Inflate((chunk) => {
    size += chunk.length;
    keep?.(chunk);
  });
  // The library's own sign that the last block is done. Going by "nothing came out"
  // would stop at a run of empty blocks, with the bomb behind them.
  const state = inflater as unknown as { s: { f?: number; l?: unknown } };
  let [clean, failed] = [false, false];
  try {
    // Small pieces first: most parts are short, and each is charged for what it is fed.
    // Many parts that each read on to the end of the file would read it many times.
    for (let at = 2, step = 1024; at < data.length && !clean; at += step, step = nextStep(step)) {
      spend(work, Math.min(step, data.length - at));
      inflater.push(data.subarray(at, at + step));
      if (size > limit) throw tooLarge();
      clean = Boolean(state.s.f) && !state.s.l;
    }
  } catch (error) {
    if (error instanceof CodecError) throw error;
    failed = true;
  }
  return { size: Math.min(size, data.length * DEFLATE_RATIO), clean, failed };
}

const nextStep = (step: number): number => Math.min(step * 2, 65536);

function runLengthSize(data: Uint8Array, work: Work): number {
  let [size, at] = [0, 0];
  try {
    while (at < data.length && data[at] !== 128) {
      const control = data[at]!;
      size += control < 128 ? control + 1 : 257 - control;
      at += control < 128 ? control + 2 : 2;
      if (size > MAXIMUM_STREAM_BYTES) throw tooLarge();
    }
  } finally {
    spend(work, Math.min(at, data.length));
  }
  return size;
}

/** Only the lengths of the strings, which is all that decides the size. */
function lzwSize(data: Uint8Array, early: 0 | 1, work: Work): number {
  const lengths = new Uint32Array(4097).fill(1);
  let [next, width, previous, size] = [258, 9, 0, 0];
  let [buffer, held, at] = [0, 0, 0];
  for (;;) {
    while (held < width) {
      if (at >= data.length) return size;
      if ((at & 4095) === 4095) spend(work, 4096);
      buffer = ((buffer << 8) | data[at++]!) & 0xffffff;
      held += 8;
    }
    const code = (buffer >> (held - width)) & ((1 << width) - 1);
    held -= width;
    if (code === 257) return size;
    if (code === 256) {
      [next, width, previous] = [258, 9, 0];
      continue;
    }
    // A code that is not there yet repeats the last string and its first byte.
    const length = code < 256 ? 1 : code < next ? lengths[code]! : previous + 1;
    if (previous > 0 && next < 4096) lengths[next++] = previous + 1;
    if (next + early >= 1 << width && width < 12) width++;
    previous = length;
    size += length;
    if (size > MAXIMUM_STREAM_BYTES) throw tooLarge();
  }
}

const isSpace = (byte: number): boolean =>
  byte === 32 || byte === 10 || byte === 13 || byte === 9 || byte === 12 || byte === 0;

/** Bytes as they come, without a list of numbers as long as the file. */
class Output {
  private bytes = new Uint8Array(4096);
  private length = 0;

  push(byte: number): void {
    if (this.length === this.bytes.length) {
      if (this.length >= MAXIMUM_STREAM_BYTES) throw tooLarge();
      const larger = new Uint8Array(this.length * 2);
      larger.set(this.bytes);
      this.bytes = larger;
    }
    this.bytes[this.length++] = byte;
  }

  done(): Uint8Array {
    return this.bytes.subarray(0, this.length);
  }
}

function fromAscii85(data: Uint8Array, work: Work): Uint8Array {
  const out = new Output();
  const group = [0, 0, 0, 0, 0];
  let held = 0;
  const flush = (): void => {
    const length = held;
    while (held < 5) group[held++] = 84;
    const word = group.reduce((sum, digit) => sum * 85 + digit, 0);
    for (let i = 0; i < length - 1; i++) out.push((word / 256 ** (3 - i)) & 255);
    held = 0;
  };
  let at = 0;
  for (; at < data.length; at++) {
    const byte = data[at]!;
    if (isSpace(byte)) continue;
    if (byte === 0x7e) break;
    if (byte === 0x7a && held === 0) for (let i = 0; i < 4; i++) out.push(0);
    else {
      group[held++] = byte - 33;
      if (held === 5) flush();
    }
  }
  spend(work, at);
  if (held > 0) flush();
  return out.done();
}

const hexDigit = (byte: number): number =>
  byte >= 0x30 && byte <= 0x39
    ? byte - 0x30
    : (byte | 32) >= 0x61 && (byte | 32) <= 0x66
      ? (byte | 32) - 0x57
      : -1;

function fromHex(data: Uint8Array, work: Work): Uint8Array {
  const out = new Output();
  let high = -1;
  let at = 0;
  for (; at < data.length && data[at] !== 0x3e; at++) {
    const digit = hexDigit(data[at]!);
    if (digit < 0) continue;
    if (high < 0) high = digit;
    else {
      out.push(high * 16 + digit);
      high = -1;
    }
  }
  spend(work, at);
  if (high >= 0) out.push(high * 16);
  return out.done();
}

type Token = string;
type Value = Token | readonly Value[] | Dictionary;
/** The entries that matter here, each with every value it was given. */
type Dictionary = Map<string, Value[]>;

const KEPT: ReadonlySet<string> = new Set(
  'Filter F DecodeParms DP First N Type Subtype Encrypt Width W Height H Columns Rows Predictor Colors BitsPerComponent'.split(
    ' ',
  ),
);
/** Longer lists are of no use here, and are not kept. */
const MAXIMUM_LIST = 64;

/** Reads one dictionary the way a PDF reader does: strange entries are skipped over. */
class DictionaryReader {
  at: number;
  private readonly bytes: Uint8Array;
  private readonly work: Work;

  constructor(bytes: Uint8Array, at: number, work: Work) {
    this.bytes = bytes;
    this.at = at;
    this.work = work;
  }

  /** The dictionary that starts here, if one does and it has an end. */
  dictionary(): Dictionary | null {
    return this.token() === '<<' ? this.entries(0) : null;
  }

  streamFollows(): boolean {
    return this.token() === 'stream';
  }

  private entries(depth: number): Dictionary | null {
    if (depth > 64) throw unsafe();
    const found: Dictionary = new Map();
    for (;;) {
      const key = this.token();
      if (key === '>>') return found;
      if (key === '' || key === ')') return null;
      if (!key.startsWith('/')) continue;
      const value = this.value(this.token(), depth);
      if (value === null) return null;
      // pdf.js takes the ">>" as this entry's value and reads on. Other readers stop.
      if (value === '>>') throw unsafe();
      const name = key.slice(1);
      if (!KEPT.has(name)) continue;
      const values = found.get(name) ?? [];
      if (values.length <= MAXIMUM_LIST) values.push(value);
      found.set(name, values);
    }
  }

  private value(token: Token, depth: number): Value | null {
    if (token === '' || token === ')') return null;
    if (token === '<<') return this.entries(depth + 1);
    if (token === '[') {
      if (depth > 64) throw unsafe();
      const items: Value[] = [];
      for (;;) {
        const next = this.token();
        if (next === ']') return items;
        const item = this.value(next, depth + 1);
        if (item === null) return null;
        // One more than the limit, so that a cut list is never taken for a whole one.
        if (items.length < MAXIMUM_LIST) items.push(item);
        else if (items.length === MAXIMUM_LIST) items.push('...');
      }
    }
    if (/^\d+$/.test(token)) {
      const back = this.at;
      if (/^\d+$/.test(this.token()) && this.token() === 'R') return 'reference';
      this.at = back;
    }
    return token;
  }

  /** The next token, or '' at the end. A string is just "()", whatever it says. */
  private token(): Token {
    const before = this.at;
    const token = this.read();
    spend(this.work, this.at - before);
    return token;
  }

  private read(): Token {
    const { bytes } = this;
    for (; this.at < bytes.length; this.at++) {
      if (bytes[this.at] === 0x25) {
        while (this.at < bytes.length && bytes[this.at] !== 10 && bytes[this.at] !== 13) this.at++;
      } else if (!isSpace(bytes[this.at]!)) break;
    }
    if (this.at >= bytes.length) return '';
    const start = this.at++;
    const first = String.fromCharCode(bytes[start]!);
    if (first === '(') return this.skipString();
    if (first === '<' || first === '>') {
      if (bytes[this.at] === bytes[start]) {
        this.at++;
        return first + first;
      }
      if (first === '<') while (this.at < bytes.length && bytes[this.at++] !== 0x3e);
      return '()';
    }
    if ('[]{})'.includes(first)) return first;
    while (this.at < bytes.length && !isSpace(bytes[this.at]!) && !isDelimiter(bytes[this.at]!)) {
      this.at++;
    }
    // No word that matters here is longer.
    const text = String.fromCharCode(...bytes.subarray(start, Math.min(this.at, start + 256)));
    // Names can be spelled with #xx escapes.
    return first === '/'
      ? text.replace(/#([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      : text;
  }

  private skipString(): Token {
    for (let depth = 1; depth > 0 && this.at < this.bytes.length; this.at++) {
      const byte = this.bytes[this.at];
      if (byte === 0x5c) this.at++;
      else if (byte === 0x28) depth++;
      else if (byte === 0x29) depth--;
    }
    return '()';
  }
}

const isDelimiter = (byte: number): boolean => '()<>[]{}/%'.includes(String.fromCharCode(byte));
