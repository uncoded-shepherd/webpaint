import { crc32, inflateSync } from 'node:zlib';
import type { Page } from '@playwright/test';

export interface PictureOf {
  readonly width: number;
  readonly height: number;
  /** CSS color. White when left out; `null` for nothing at all. */
  readonly paper?: string | null;
  readonly blocks: readonly {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly colour: string;
  }[];
}

/** A PNG made by the browser and not by the app, so the two check each other. */
export async function picture(page: Page, what: PictureOf): Promise<Buffer> {
  const base64 = await page.evaluate(({ width, height, paper = '#fff', blocks }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    if (paper) {
      ctx.fillStyle = paper;
      ctx.fillRect(0, 0, width, height);
    }
    for (const block of blocks) {
      ctx.fillStyle = block.colour;
      ctx.fillRect(block.x, block.y, block.width, block.height);
    }
    return canvas.toDataURL('image/png').split(',')[1]!;
  }, what);
  return Buffer.from(base64, 'base64');
}

export interface Decoded {
  readonly width: number;
  readonly height: number;
  readonly pixels: readonly (readonly number[])[];
}

/** What the browser itself makes of a file the app gave out. */
export function decoded(
  page: Page,
  bytes: Buffer,
  type: string,
  points: readonly (readonly [number, number])[],
): Promise<Decoded> {
  return page.evaluate(
    async ({ base64, mime, at }) => {
      const raw = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([raw], { type: mime }));
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(image, 0, 0);
      return {
        width: image.width,
        height: image.height,
        pixels: at.map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]),
      };
    },
    { base64: bytes.toString('base64'), mime: type, at: points },
  );
}

/** The width and height of every page of a PDF, in points, read out of the file itself. */
export function pageSizes(bytes: Buffer): number[][] {
  // The app packs the pages into streams.
  const start = /stream\r?\n/g;
  let text = bytes.toString('latin1');
  const all = [text];
  while (start.exec(text)) {
    if (text.slice(start.lastIndex - 12, start.lastIndex).includes('endstream')) continue;
    try {
      const packed = bytes.subarray(start.lastIndex, text.indexOf('endstream', start.lastIndex));
      all.push(inflateSync(packed).toString('latin1'));
    } catch {
      // Not packed.
    }
  }
  text = all.join('\n');
  const box = /\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/g;
  return [...text.matchAll(box)].map(([, width, height]) => [Number(width), Number(height)]);
}

/** Three pages of 200 by 100 points, each with one block: red, green, blue. */
export function pdfOfThree(): { bytes: Buffer; streams: readonly string[] } {
  const streams = ['1 0 0', '0 1 0', '0 0 1'].map((rgb) => `q ${rgb} rg 20 20 40 60 re f Q`);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>',
    ...[6, 7, 8].map(
      (n) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents ${n} 0 R >>`,
    ),
    ...streams.map((s) => `<< /Length ${s.length} >>\nstream\n${s}\nendstream`),
  ];
  let text = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = text.length;
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const start = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) text += `${String(at).padStart(10, '0')} 00000 n \n`;
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return { bytes: Buffer.from(text, 'latin1'), streams };
}

/**
 * A document file with its `document.json` changed. Written here and not with
 * the app's own code: the parts of a document are stored, not packed.
 */
export function withMetadata(
  file: Buffer,
  change: (metadata: Record<string, unknown>) => void,
): Buffer {
  const parts: { name: string; data: Buffer }[] = [];
  let at = 0;
  while (file.readUInt32LE(at) === LOCAL) {
    const size = file.readUInt32LE(at + 18);
    const start = at + 30 + file.readUInt16LE(at + 26) + file.readUInt16LE(at + 28);
    const name = file.toString('utf8', at + 30, at + 30 + file.readUInt16LE(at + 26));
    parts.push({ name, data: file.subarray(start, start + size) });
    at = start + size;
  }
  const part = parts.find(({ name }) => name === 'document.json')!;
  const metadata = JSON.parse(part.data.toString('utf8')) as Record<string, unknown>;
  change(metadata);
  part.data = Buffer.from(JSON.stringify(metadata), 'utf8');

  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of parts) {
    const title = Buffer.from(name, 'utf8');
    // Version 2.0, no flags, stored, no time, 1980-01-01, then sum and sizes.
    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0);
    fields.writeUInt16LE(0x21, 8);
    fields.writeUInt32LE(crc32(data), 10);
    fields.writeUInt32LE(data.length, 14);
    fields.writeUInt32LE(data.length, 18);
    fields.writeUInt16LE(title.length, 22);
    const local = Buffer.concat([word(LOCAL), fields, title, data]);
    // No comment, disk 0, no attributes, and where the part starts.
    const entry = Buffer.alloc(14);
    entry.writeUInt32LE(offset, 10);
    central.push(Buffer.concat([word(CENTRAL), Buffer.from([20, 0]), fields, entry, title]));
    locals.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(parts.length, 4);
  end.writeUInt16LE(parts.length, 6);
  end.writeUInt32LE(directory.length, 8);
  end.writeUInt32LE(offset, 12);
  return Buffer.concat([...locals, directory, word(END), end]);
}

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
function word(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}
