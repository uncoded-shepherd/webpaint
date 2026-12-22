import { probeCapabilities } from '../capabilities.ts';
import { readDocument, writeDocument } from '../document.ts';
import { openPdf, writePdf } from '../pdf.ts';
import { decodeImage, encodeImage } from '../raster.ts';
import type { Reply, Request } from './wire.ts';
import { pack, packError, unpack } from './wire.ts';

/** Everything the page can ask for, by name. `client.ts` takes its types from here. */
const calls = {
  decodeImage,
  encodeImage,
  openPdf,
  writePdf,
  readDocument,
  writeDocument,
  probeCapabilities,
};
export type CodecCalls = typeof calls;

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage(message: Reply, transfer: Transferable[]): void;
};

scope.onmessage = async ({ data: { id, call, args } }) => {
  try {
    const run = calls[call as keyof CodecCalls] as (...args: unknown[]) => Promise<unknown>;
    const transfer: Transferable[] = [];
    const value = pack(await run(...args.map(unpack)), transfer);
    scope.postMessage({ id, value }, transfer);
  } catch (error) {
    scope.postMessage({ id, error: packError(error) }, []);
  }
};
