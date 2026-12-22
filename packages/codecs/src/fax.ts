import { unreadable } from './limits.ts';

// Fax compression (ITU-T T.4 and T.6), which is how scanned pages are stored in
// TIFF. The code words below are in run-length order: 0 to 63, then 64 to 1728
// in steps of 64. LONG continues both, 1792 to 2560.

const WHITE = `
  00110101 000111 0111 1000 1011 1100 1110 1111 10011 10100 00111 01000 001000 000011 110100
  110101 101010 101011 0100111 0001100 0001000 0010111 0000011 0000100 0101000 0101011
  0010011 0100100 0011000 00000010 00000011 00011010 00011011 00010010 00010011 00010100
  00010101 00010110 00010111 00101000 00101001 00101010 00101011 00101100 00101101 00000100
  00000101 00001010 00001011 01010010 01010011 01010100 01010101 00100100 00100101 01011000
  01011001 01011010 01011011 01001010 01001011 00110010 00110011 00110100 11011 10010 010111
  0110111 00110110 00110111 01100100 01100101 01101000 01100111 011001100 011001101 011010010
  011010011 011010100 011010101 011010110 011010111 011011000 011011001 011011010 011011011
  010011000 010011001 010011010 011000 010011011
`;
const BLACK = `
  0000110111 010 11 10 011 0011 0010 00011 000101 000100 0000100 0000101 0000111 00000100
  00000111 000011000 0000010111 0000011000 0000001000 00001100111 00001101000 00001101100
  00000110111 00000101000 00000010111 00000011000 000011001010 000011001011 000011001100
  000011001101 000001101000 000001101001 000001101010 000001101011 000011010010 000011010011
  000011010100 000011010101 000011010110 000011010111 000001101100 000001101101 000011011010
  000011011011 000001010100 000001010101 000001010110 000001010111 000001100100 000001100101
  000001010010 000001010011 000000100100 000000110111 000000111000 000000100111 000000101000
  000001011000 000001011001 000000101011 000000101100 000001011010 000001100110 000001100111
  0000001111 000011001000 000011001001 000001011011 000000110011 000000110100 000000110101
  0000001101100 0000001101101 0000001001010 0000001001011 0000001001100 0000001001101
  0000001110010 0000001110011 0000001110100 0000001110101 0000001110110 0000001110111
  0000001010010 0000001010011 0000001010100 0000001010101 0000001011010 0000001011011
  0000001100100 0000001100101
`;
const LONG = `
  00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101
  000000010110 000000010111 000000011100 000000011101 000000011110 000000011111
`;

const LONGEST = 13;

/** Looked up by the next 13 bits: run length times 16, plus the code's length. 0 is no code. */
function buildTable(words: string): Int32Array {
  const table = new Int32Array(1 << LONGEST);
  const codes = (words + LONG).trim().split(/\s+/);
  for (const [index, code] of codes.entries()) {
    const run = index < 64 ? index : (index - 63) * 64;
    const first = parseInt(code, 2) << (LONGEST - code.length);
    table.fill(run * 16 + code.length, first, first + (1 << (LONGEST - code.length)));
  }
  return table;
}

let tables: readonly [Int32Array, Int32Array] | null = null;

export interface FaxOptions {
  /** 2 is one-dimensional rows on byte edges, 3 is Group 3, 4 is Group 4. */
  readonly compression: 2 | 3 | 4;
  /** Group 3 with two-dimensional rows. */
  readonly twoDimensional: boolean;
}

/** One bit per pixel, 1 for black, rows padded to bytes. Rows that never arrive stay white. */
export function decodeFax(
  input: Uint8Array,
  width: number,
  rows: number,
  { compression, twoDimensional }: FaxOptions,
): Uint8Array {
  tables ??= [buildTable(WHITE), buildTable(BLACK)];
  const [white, black] = tables;
  const rowBytes = Math.ceil(width / 8);
  const out = new Uint8Array(rowBytes * rows);
  const end = input.length * 8;
  let bit = 0;

  const peek = (count: number): number => {
    const at = bit >> 3;
    const word = ((input[at] ?? 0) << 16) | ((input[at + 1] ?? 0) << 8) | (input[at + 2] ?? 0);
    return (word >> (24 - (bit & 7) - count)) & ((1 << count) - 1);
  };

  const readRun = (table: Int32Array): number => {
    let total = 0;
    for (;;) {
      const found = table[peek(LONGEST)]!;
      if (found === 0 || bit >= end) throw unreadable('The scanned image is damaged.');
      bit += found & 15;
      const run = found >> 4;
      total += run;
      // Codes of 64 and up are followed by the rest of the same run.
      if (run < 64) return total;
      if (total > width) throw unreadable('The scanned image is damaged.');
    }
  };

  /** Skip to just past an end-of-line mark, if one is next (padding before it is allowed). */
  const skipEndOfLine = (): boolean => {
    const start = bit;
    while (bit < end && peek(1) === 0) bit++;
    if (bit < end && bit - start >= 11) {
      bit++;
      return true;
    }
    bit = start;
    return false;
  };

  // Where the color changes along a row, ending in `width` twice.
  let above: number[] = [width, width];

  for (let y = 0; y < rows; y++) {
    if (bit >= end) break;
    let flat = compression !== 4;
    if (compression === 2) bit = Math.ceil(bit / 8) * 8;
    if (compression === 3) {
      const marked = skipEndOfLine();
      // One bit says whether the next row stands alone or builds on this one.
      if (marked && twoDimensional) {
        flat = peek(1) === 1;
        bit++;
      }
      // Two marks in a row end the page.
      if (bit >= end || (marked && peek(12) === 1)) break;
    }
    const changes: number[] = [];
    // Runs of no length move nothing forward, so a row could list changes without end.
    const note = (at: number): void => {
      if (changes.length > width + 1) throw unreadable('The scanned image is damaged.');
      changes.push(at);
    };
    let x = 0;
    let dark = false;

    if (flat) {
      while (x < width) {
        x += readRun(dark ? black : white);
        if (x > width) throw unreadable('The scanned image is damaged.');
        note(x);
        dark = !dark;
      }
    } else {
      let started = false;
      let cursor = 0;
      while (x < width) {
        // The next change on the row above, right of here, into the other color.
        // Never more than one step behind the last answer.
        cursor = Math.max(0, cursor - 2);
        if ((cursor & 1) !== (dark ? 1 : 0)) cursor++;
        while (cursor < above.length && above[cursor]! <= (started ? x : -1)) cursor += 2;
        const b1 = above[cursor] ?? width;
        const b2 = above[cursor + 1] ?? width;

        let shift: number | null = null;
        if (peek(1) === 1) [shift, bit] = [0, bit + 1];
        else if (peek(3) === 0b011) [shift, bit] = [1, bit + 3];
        else if (peek(3) === 0b010) [shift, bit] = [-1, bit + 3];
        else if (peek(6) === 0b000011) [shift, bit] = [2, bit + 6];
        else if (peek(6) === 0b000010) [shift, bit] = [-2, bit + 6];
        else if (peek(7) === 0b0000011) [shift, bit] = [3, bit + 7];
        else if (peek(7) === 0b0000010) [shift, bit] = [-3, bit + 7];

        if (shift !== null) {
          const to = b1 + shift;
          if (to < x || to > width) throw unreadable('The scanned image is damaged.');
          x = to;
          note(x);
          dark = !dark;
        } else if (peek(3) === 0b001) {
          bit += 3;
          for (let i = 0; i < 2; i++) {
            x += readRun(dark ? black : white);
            if (x > width) throw unreadable('The scanned image is damaged.');
            note(x);
            dark = !dark;
          }
        } else if (peek(4) === 0b0001) {
          bit += 4;
          x = b2;
        } else if (peek(12) === 1) {
          // The end mark: the rest of the page is blank.
          return out;
        } else throw unreadable('The scanned image is damaged.');
        started = true;
        if (bit > end) throw unreadable('The scanned image is damaged.');
      }
    }

    for (let i = 0; i < changes.length; i += 2) {
      fillBits(out, y * rowBytes, changes[i]!, Math.min(width, changes[i + 1] ?? width));
    }
    above = [...changes, width, width];
  }
  return out;
}

function fillBits(out: Uint8Array, row: number, from: number, to: number): void {
  while (from < to && from & 7) out[row + (from >> 3)]! |= 128 >> (from++ & 7);
  while (to > from && to & 7) out[row + (--to >> 3)]! |= 128 >> (to & 7);
  if (from < to) out.fill(255, row + (from >> 3), row + (to >> 3));
}
