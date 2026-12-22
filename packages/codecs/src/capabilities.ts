import { Bitmap, rgba8 } from '@app/engine';
import type { ExportFormat } from './formats.ts';
import { EXPORT_FORMATS } from './formats.ts';
import { decodeNative, encodeNative, hasNativeCodecs } from './native.ts';
import { AVIF_SAMPLE, HEIC_SAMPLE } from './samples.ts';
import { sniff } from './sniff.ts';

export interface Capabilities {
  /** Formats that really encode here, in menu order. Never one that only claims to. */
  readonly encode: readonly ExportFormat[];
  readonly decodesHeic: boolean;
  readonly decodesAvif: boolean;
}

let probed: Promise<Capabilities> | undefined;

/** Encodes a tiny image in each format and looks at the bytes. Runs once; the result is cached. */
export function probeCapabilities(): Promise<Capabilities> {
  return (probed ??= probe());
}

async function probe(): Promise<Capabilities> {
  const [jpeg, webp, decodesAvif, decodesHeic] = await Promise.all([
    encodes('image/jpeg', 'jpeg'),
    encodes('image/webp', 'webp'),
    decodes(AVIF_SAMPLE),
    decodes(HEIC_SAMPLE),
  ]);
  const deflates = typeof CompressionStream === 'function';
  // Our own encoders need only what they are built on.
  const works: Readonly<Record<ExportFormat, boolean>> = {
    png: deflates,
    jpeg,
    webp,
    avif: compilesWebAssembly(),
    gif: true,
    tiff: deflates,
    bmp: true,
    ico: deflates,
    pdf: deflates,
  };
  return { encode: EXPORT_FORMATS.filter((format) => works[format]), decodesAvif, decodesHeic };
}

async function encodes(type: 'image/jpeg' | 'image/webp', kind: 'jpeg' | 'webp'): Promise<boolean> {
  if (!hasNativeCodecs()) return false;
  try {
    const blob = await encodeNative(new Bitmap(2, 2, rgba8(200, 30, 30)), type, 0.9);
    // The bytes, not the label: a browser may answer with PNG under any name.
    return sniff(new Uint8Array(await blob.arrayBuffer())) === kind;
  } catch {
    return false;
  }
}

async function decodes(base64: string): Promise<boolean> {
  if (!hasNativeCodecs()) return false;
  try {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    await decodeNative(new Blob([bytes]));
    return true;
  } catch {
    return false;
  }
}

/** The smallest module there is. The encoder itself is megabytes and waits for its first use. */
function compilesWebAssembly(): boolean {
  try {
    return WebAssembly.validate(Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0));
  } catch {
    return false;
  }
}
