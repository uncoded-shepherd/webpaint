import { Inflate } from 'fflate';
import { CodecError } from './errors.ts';
import { DEFLATE_RATIO, unreadable } from './limits.ts';

/** Far more than any contract has. */
export const MAXIMUM_PDF_PAGES = 10_000;
/** The most one compressed part of a PDF may unpack to: the largest canvas, twice over. */
const MAXIMUM_STREAM_BYTES = 256 * 1024 * 1024;
/** And all of them together, so that many large parts are no way round it. */
const MAXIMUM_TOTAL_BYTES = 1024 * 1024 * 1024;

/**
 * Neither PDF library limits how far a compressed part unpacks, so a small file
 * could take all the memory there is. Every part is unpacked here first, and thrown
 * away piece by piece, to see where it ends.
 *
 * The parts are found as a reader finds them: an object starts at "obj", and its
 * dictionary is read token by token. Searching for the words instead would be
 * fooled by a string or a comment that contains them.
 */
export function checkPdfStreams(bytes: Uint8Array): void {
  let total = 0;
  for (let at = 0; (at = bytes.indexOf(0x6f, at)) >= 0; at++) {
    // "obj", but not the end of "endobj".
    if (bytes[at + 1] !== 0x62 || bytes[at + 2] !== 0x6a || isLetter(bytes[at - 1])) continue;
    const reader = new DictionaryReader(bytes, at + 3);
    const filters = reader.streamFilters();
    if (!filters) continue;
    for (const start of dataStarts(bytes, reader.at)) {
      total += unpackedSize(bytes, start, filters);
      if (total > MAXIMUM_TOTAL_BYTES) throw tooLarge();
    }
  }
}

const isLetter = (byte = 0): boolean => (byte | 32) >= 0x61 && (byte | 32) <= 0x7a;

const tooLarge = (): CodecError =>
  new CodecError('tooLarge', 'This PDF unpacks to more than can be opened safely.');
const unsafe = (): CodecError =>
  unreadable('This PDF is packed in a way that is not safe to open.');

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
};

function unpackedSize(bytes: Uint8Array, start: number, names: readonly string[]): number {
  const filters = names.map((name) => SHORT_NAMES[name] ?? name);
  let data = bytes.subarray(start);
  while (filters[0] === 'ASCII85Decode' || filters[0] === 'ASCIIHexDecode') {
    data = filters.shift() === 'ASCII85Decode' ? fromAscii85(data) : fromHex(data);
  }
  const packed = filters.filter((name) =>
    /^(Flate|LZW|RunLength|Brotli|ASCII.*)Decode$/.test(name),
  );
  if (packed.length === 0) return 0;
  // Compressing twice squares the ratio, and nothing honest does it. Brotli can say
  // "a billion zeros" in a few bytes.
  if (packed.length > 1 || packed[0] !== filters[0] || packed[0] === 'BrotliDecode') throw unsafe();
  if (packed[0] === 'FlateDecode') return inflatedSize(data);
  if (packed[0] === 'RunLengthDecode') return runLengthSize(data);
  // The two dialects widen their codes at different moments.
  return Math.max(lzwSize(data, 0), lzwSize(data, 1));
}

function inflatedSize(data: Uint8Array): number {
  let size = 0;
  let last = 0;
  const inflater = new Inflate((chunk) => {
    last = chunk.length;
    size += last;
  });
  try {
    // Two bytes of zlib header, then the data; its own end mark says where it stops.
    for (let at = 2; at < data.length; at += 65536) {
      inflater.push(data.subarray(at, at + 65536));
      if (size > MAXIMUM_STREAM_BYTES) throw tooLarge();
      // Past the end mark nothing more comes out.
      if (last === 0) break;
    }
  } catch (error) {
    // Damaged data is for the reader to judge. It cannot unpack further than this.
    if (error instanceof CodecError) throw error;
  }
  return Math.min(size, data.length * DEFLATE_RATIO);
}

function runLengthSize(data: Uint8Array): number {
  let size = 0;
  for (let at = 0; at < data.length && data[at] !== 128;) {
    const control = data[at]!;
    size += control < 128 ? control + 1 : 257 - control;
    at += control < 128 ? control + 2 : 2;
    if (size > MAXIMUM_STREAM_BYTES) throw tooLarge();
  }
  return size;
}

/** Only the lengths of the strings, which is all that decides the size. */
function lzwSize(data: Uint8Array, early: 0 | 1): number {
  const lengths = new Uint32Array(4097).fill(1);
  let [next, width, previous, size] = [258, 9, 0, 0];
  let [buffer, held, at] = [0, 0, 0];
  for (;;) {
    while (held < width) {
      if (at >= data.length) return size;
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

function fromAscii85(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  const group: number[] = [];
  const flush = (): void => {
    const length = group.length;
    while (group.length < 5) group.push(84);
    const word = group.reduce((sum, digit) => sum * 85 + digit, 0);
    for (let i = 0; i < length - 1; i++) out.push((word / 256 ** (3 - i)) & 255);
    group.length = 0;
  };
  for (const byte of data) {
    if (isSpace(byte)) continue;
    if (byte === 0x7e) break;
    if (byte === 0x7a && group.length === 0) out.push(0, 0, 0, 0);
    else if (group.push(byte - 33) === 5) flush();
  }
  if (group.length > 0) flush();
  return Uint8Array.from(out);
}

function fromHex(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let high = -1;
  for (const byte of data) {
    if (byte === 0x3e) break;
    const digit = parseInt(String.fromCharCode(byte), 16);
    if (Number.isNaN(digit)) continue;
    if (high < 0) high = digit;
    else {
      out.push(high * 16 + digit);
      high = -1;
    }
  }
  if (high >= 0) out.push(high * 16);
  return Uint8Array.from(out);
}

type Token = string;
type Value = Token | readonly Value[];

/** Reads one dictionary the way a PDF reader does: strange entries are skipped over. */
class DictionaryReader {
  at: number;
  private readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array, at: number) {
    this.bytes = bytes;
    this.at = at;
  }

  /** The names of the filters, if there is a dictionary here with a stream after it. */
  streamFilters(): string[] | null {
    if (this.token() !== '<<') return null;
    const found: Value[] = [];
    const complete = this.entries(0, (key, value) => {
      // A stream can also carry "F" as the name of a file, which is no filter.
      if (
        key === '/Filter' ||
        (key === '/F' && (typeof value !== 'string' || value.startsWith('/')))
      ) {
        found.push(value);
      }
    });
    if (!complete || this.token() !== 'stream') return null;
    if (found.length === 0) return [];
    const names = Array.isArray(found[0]) ? (found[0] as Value[]) : [found[0]!];
    // Two answers, or an answer that is somewhere else in the file.
    if (found.length > 1) throw unsafe();
    return names.map((name) => {
      if (typeof name === 'string' && name.startsWith('/')) return name.slice(1);
      if (name === 'null') return '';
      throw unsafe();
    });
  }

  private entries(depth: number, visit?: (key: Token, value: Value) => void): boolean {
    if (depth > 64) throw unsafe();
    for (;;) {
      const key = this.token();
      if (key === '>>') return true;
      if (key === '' || key === ')') return false;
      if (!key.startsWith('/')) continue;
      const value = this.value(this.token(), depth);
      if (value === null) return false;
      if (value === '>>') return true;
      visit?.(key, value);
    }
  }

  private value(token: Token, depth: number): Value | null {
    if (token === '' || token === ')') return null;
    if (token === '<<') return this.entries(depth + 1) ? '<<>>' : null;
    if (token === '[') {
      if (depth > 64) throw unsafe();
      const items: Value[] = [];
      for (;;) {
        const next = this.token();
        if (next === ']') return items;
        const item = this.value(next, depth + 1);
        if (item === null) return null;
        items.push(item);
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
