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
