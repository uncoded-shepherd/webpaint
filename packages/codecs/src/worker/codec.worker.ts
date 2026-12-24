import { probeCapabilities } from '../capabilities.ts';
import { readDocument, writeDocument } from '../document.ts';
import type { PdfPaper } from '../paper.ts';
import type { PdfOpenOptions, PdfSource } from '../pdf.ts';
import type { PdfPlan } from '../pdfPlanTypes.ts';
import { measurePdf, openPdf, writePdf } from '../pdf.ts';
import type { PdfCompression } from '../pdfCompression.ts';
import type { Bitmap } from '@app/engine';
import { decodeImage, encodeImage } from '../raster.ts';
import type { Reply, Request } from './wire.ts';
import { pack, packError, unpack } from './wire.ts';

/** Everything the page can ask for, by name. `client.ts` takes its types from here. */
const calls = {
  decodeImage,
  encodeImage,
  openPdf: (data: Uint8Array, pageIndex?: number, options?: PdfOpenOptions) =>
    openPdf(
      data,
      pageIndex,
      (within, message) => scope.postMessage({ id: current, within, message }, []),
      options,
    ),
  /** `openPdf` for a picture of a page in the list of pages: small, and named apart. */
  pdfThumbnail: (data: Uint8Array, pageIndex: number, options: PdfOpenOptions) =>
    openPdf(
      data,
      pageIndex,
      (within, message) => scope.postMessage({ id: current, within, message }, []),
      options,
    ),
  writePdf: (
    bitmap: Bitmap,
    source?: PdfSource | PdfPlan,
    paper?: PdfPaper,
    compression?: PdfCompression,
  ) => writePdf(bitmap, source, paper, compression, progress()),
  measurePdf: (
    bitmap: Bitmap,
    source: PdfSource | PdfPlan | undefined,
    paper: PdfPaper | undefined,
    compression: PdfCompression | undefined,
    wantsPreview?: boolean,
  ) => measurePdf(bitmap, source, paper, compression, wantsPreview, progress()),
  readDocument,
  writeDocument,
  probeCapabilities,
};
export type CodecCalls = typeof calls;

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage(message: Reply, transfer: Transferable[]): void;
};

/** The page sends one call at a time. */
let current = 0;

/** Tells the page how far the call has come, which also keeps it from being given up. */
const progress = () => {
  const id = current;
  return (done: number, total: number) => {
    scope.postMessage({ id, progress: [done, total] }, []);
  };
};

scope.onmessage = async ({ data: { id, call, args } }) => {
  current = id;
  try {
    const run = calls[call as keyof CodecCalls] as (...args: unknown[]) => Promise<unknown>;
    const transfer: Transferable[] = [];
    const value = pack(await run(...args.map(unpack)), transfer);
    scope.postMessage({ id, value }, transfer);
  } catch (error) {
    scope.postMessage({ id, error: packError(error) }, []);
  }
};
