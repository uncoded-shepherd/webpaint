import { Bitmap, CLEAR, rgba8 } from '@app/engine';
import { decodeDib } from './bmp.ts';
import type { Bytes } from './bytes.ts';
import { ByteReader, concatBytes } from './bytes.ts';
import { ICON_SIZES } from './formats.ts';
import { unreadable } from './limits.ts';
import { decodePng, encodePng } from './png.ts';

/** The largest picture in the file; between equal sizes, the one with the most colors. */
export function decodeIco(bytes: Uint8Array): Bitmap {
  const file = new ByteReader(bytes, true);
  const count = file.u16(4);
  if (file.u32(0) !== 0x10000 || count === 0) throw unreadable('This is not an ICO image.');
  const entries = Array.from({ length: Math.min(count, 256) }, (_, i) => {
    const at = 6 + i * 16;
    // 256 does not fit in a byte and is written as 0.
    const area = (file.u8(at) || 256) * (file.u8(at + 1) || 256);
    return { area, bits: file.u16(at + 6), size: file.u32(at + 8), offset: file.u32(at + 12) };
  });
  entries.sort((a, b) => b.area - a.area || b.bits - a.bits);
  const { size, offset } = entries[0]!;
  const body = file.slice(offset, size);
  if (body[0] === 0x89) return decodePng(body);
  return decodeDib(new ByteReader(body, true), 0, { icon: true });
}

/**
 * Scale the artwork into the nearest legal icon square, centered, with clear
 * margins. Fitting rather than stretching: squashing a wide canvas into a square
 * is not what anyone means by exporting an icon.
 */
export function fittedToIconSize(bitmap: Bitmap): Bitmap {
  const longest = Math.max(bitmap.width, bitmap.height);
  const side = ICON_SIZES.findLast((size) => size <= longest) ?? ICON_SIZES[0];
  const width = Math.max(1, Math.round((bitmap.width * side) / longest));
  const height = Math.max(1, Math.round((bitmap.height * side) / longest));
  const square = new Bitmap(side, side, CLEAR);
  square.composite(averaged(bitmap, width, height), {
    x: (side - width) >> 1,
    y: (side - height) >> 1,
  });
  return square;
}

/** Each new pixel is the average of the area it covers, so a big picture shrinks without dropping lines. */
function averaged(source: Bitmap, width: number, height: number): Bitmap {
  if (source.width === width && source.height === height) return source;
  const out = new Bitmap(width, height, CLEAR);
  const [scaleX, scaleY] = [source.width / width, source.height / height];
  for (let y = 0; y < height; y++) {
    const [top, bottom] = [y * scaleY, (y + 1) * scaleY];
    for (let x = 0; x < width; x++) {
      const [left, right] = [x * scaleX, (x + 1) * scaleX];
      const sum = [0, 0, 0, 0];
      for (let sy = Math.floor(top); sy < Math.min(source.height, bottom); sy++) {
        const rowShare = Math.min(bottom, sy + 1) - Math.max(top, sy);
        for (let sx = Math.floor(left); sx < Math.min(source.width, right); sx++) {
          const share = rowShare * (Math.min(right, sx + 1) - Math.max(left, sx));
          const from = (sy * source.width + sx) * 4;
          for (let c = 0; c < 4; c++) sum[c]! += source.data[from + c]! * share;
        }
      }
      const area = scaleX * scaleY;
      const [r, g, b, a] = sum.map((v) => Math.min(255, Math.round(v / area))) as [
        number,
        number,
        number,
        number,
      ];
      out.setPixel(x, y, rgba8(r, g, b, a));
    }
  }
  return out;
}

/** One square, stored as a PNG. */
export async function encodeIco(bitmap: Bitmap): Promise<Bytes> {
  const square = fittedToIconSize(bitmap);
  const png = concatBytes(await encodePng(square));
  const head = new Uint8Array(22);
  const view = new DataView(head.buffer);
  view.setUint16(2, 1, true);
  view.setUint16(4, 1, true);
  head[6] = head[7] = square.width & 255;
  view.setUint16(10, 1, true);
  view.setUint16(12, 32, true);
  view.setUint32(14, png.length, true);
  view.setUint32(18, head.length, true);
  return concatBytes([head, png]);
}
