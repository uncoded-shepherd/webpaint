import { ByteReader } from './bytes.ts';
import { requireSize, unreadable } from './limits.ts';

// The browser decodes these formats, but only after the size in the header has
// been read here and found to be one the canvas can hold.

export function checkJpegSize(bytes: Uint8Array): void {
  const file = new ByteReader(bytes, false);
  for (let at = 2; ;) {
    if (file.u8(at) !== 0xff) throw unreadable('The JPEG image is damaged.');
    const marker = file.u8(at + 1);
    if (marker === 0xff) {
      at++;
      continue;
    }
    // Markers with no body.
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2;
      continue;
    }
    const frame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (frame) return requireSize(file.u16(at + 7), file.u16(at + 5));
    // Pixels or the end before any size.
    if (marker === 0xda || marker === 0xd9) throw unreadable('The JPEG image is damaged.');
    const length = file.u16(at + 2);
    if (length < 2) throw unreadable('The JPEG image is damaged.');
    at += 2 + length;
  }
}

/** The screen and the first frame are both checked: browsers grow one to hold the other. */
export function checkGifSize(bytes: Uint8Array): void {
  const file = new ByteReader(bytes, true);
  requireSize(file.u16(6), file.u16(8));
  const table = (flags: number): number => (flags & 128 ? 3 * (2 << (flags & 7)) : 0);
  let at = 13 + table(file.u8(10));
  for (;;) {
    const kind = file.u8(at);
    if (kind === 0x2c) {
      const [x, y, width, height] = [1, 3, 5, 7].map((i) => file.u16(at + i)) as [
        number,
        number,
        number,
        number,
      ];
      requireSize(x + width, y + height);
      return;
    }
    if (kind !== 0x21) throw unreadable('The GIF image is damaged.');
    at += 2;
    while (file.u8(at) !== 0) at += file.u8(at) + 1;
    at++;
  }
}

export function checkWebpSize(bytes: Uint8Array): void {
  const file = new ByteReader(bytes, true);
  let found = false;
  for (let at = 12; at + 8 <= bytes.length;) {
    const [kind, length] = [file.tag(at), file.u32(at + 4)];
    const body = at + 8;
    const u24 = (offset: number): number => file.u16(offset) | (file.u8(offset + 2) << 16);
    if (kind === 'VP8X') {
      requireSize(u24(body + 4) + 1, u24(body + 7) + 1);
      found = true;
    } else if (kind === 'ANMF') {
      requireSize(u24(body + 6) + 1, u24(body + 9) + 1);
      return;
    } else if (kind === 'VP8 ') {
      requireSize(file.u16(body + 6) & 0x3fff, file.u16(body + 8) & 0x3fff);
      return;
    } else if (kind === 'VP8L') {
      const packed = file.u32(body + 1);
      requireSize((packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1);
      return;
    }
    at = body + length + (length & 1);
  }
  if (!found) throw unreadable('The WebP image is damaged.');
}

/**
 * AVIF and HEIC share one container. Every picture in it, tiles and thumbnails
 * included, states its size in an `ispe` box, and all of them have to fit.
 *
 * The browser decodes by what the coded picture itself says, which this does not read.
 * A file that lies here is caught only after decoding (native.ts), so what it can cost
 * in between is up to the browser's own limit for a picture.
 */
export function checkHeifSize(bytes: Uint8Array): void {
  const file = new ByteReader(bytes, false);
  let [found, boxes] = [0, 0];

  const walk = (from: number, to: number, path: readonly string[]): void => {
    for (let at = from; at + 8 <= to;) {
      if (++boxes > 10_000) throw unreadable('The image is damaged.');
      let length = file.u32(at);
      const kind = file.tag(at + 4);
      let header = 8;
      if (length === 1) {
        length = file.u32(at + 8) * 2 ** 32 + file.u32(at + 12);
        header = 16;
      } else if (length === 0) length = to - at;
      if (length < header || at + length > to) throw unreadable('The image is damaged.');
      if (kind === path[0]) {
        const body = at + header + (kind === 'meta' ? 4 : 0);
        if (kind === 'ispe') {
          requireSize(file.u32(body + 4), file.u32(body + 8));
          found++;
        } else walk(body, at + length, path.slice(1));
      }
      at += length;
    }
  };
  walk(0, bytes.length, ['meta', 'iprp', 'ipco', 'ispe']);
  if (found === 0) throw unreadable('The image is damaged.');
}
