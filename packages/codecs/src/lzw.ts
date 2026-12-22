import { unreadable } from './limits.ts';

/**
 * TIFF's LZW: codes packed from the top bit, one code earlier to widen than GIF.
 * Stops when `out` is full, so the result is never larger than the caller chose.
 */
export function decodeLzw(input: Uint8Array, out: Uint8Array): number {
  const prefix = new Uint16Array(4097);
  const suffix = new Uint8Array(4097);
  const lengths = new Uint16Array(4097);
  for (let i = 0; i < 256; i++) {
    suffix[i] = i;
    lengths[i] = 1;
  }
  let next = 258;
  let width = 9;
  let previous = -1;
  let [buffer, held, at, to] = [0, 0, 0, 0];

  while (to < out.length) {
    while (held < width) {
      if (at >= input.length) return to;
      buffer = ((buffer << 8) | input[at++]!) & 0xffffff;
      held += 8;
    }
    const code = (buffer >> (held - width)) & ((1 << width) - 1);
    held -= width;
    if (code === 257) return to;
    if (code === 256) {
      next = 258;
      width = 9;
      previous = -1;
      continue;
    }
    if (previous < 0) {
      if (code > 255) throw unreadable('The compressed image data is damaged.');
      out[to++] = code;
      previous = code;
      continue;
    }
    if (code > next || (code >= 256 && code < 258)) {
      throw unreadable('The compressed image data is damaged.');
    }
    // A code can name the entry it is about to create: the last string plus its own first byte.
    const source = code < next ? code : previous;
    const length = lengths[source]!;
    let walk = source;
    for (let i = to + length - 1; i >= to; i--) {
      if (i < out.length) out[i] = suffix[walk]!;
      walk = prefix[walk]!;
    }
    const first = out[to]!;
    to += length;
    if (code === next && to < out.length) out[to++] = first;
    else if (code === next) to++;
    if (next < 4096) {
      prefix[next] = previous;
      suffix[next] = first;
      lengths[next] = lengths[previous]! + 1;
      next++;
    }
    if (next + 1 >= 1 << width && width < 12) width++;
    previous = code;
  }
  return Math.min(to, out.length);
}

export function decodePackBits(input: Uint8Array, out: Uint8Array): number {
  let [at, to] = [0, 0];
  while (at < input.length && to < out.length) {
    const control = input[at++]!;
    if (control < 128) {
      const run = input.subarray(at, at + Math.min(control + 1, out.length - to));
      out.set(run, to);
      at += control + 1;
      to += run.length;
    } else if (control > 128) {
      if (at >= input.length) break;
      const end = Math.min(out.length, to + 257 - control);
      out.fill(input[at++]!, to, end);
      to = end;
    }
  }
  return to;
}
