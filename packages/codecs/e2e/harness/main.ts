import * as engine from '@app/engine';
import * as codecs from '../../src/index.ts';
import { countPaths } from '../../src/pdfDrawing.ts';

// Everything the tests use, on the window. Files travel as base64.

const bytes = (base64: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

function base64(data: Uint8Array): string {
  let text = '';
  for (let i = 0; i < data.length; i += 32768) {
    text += String.fromCharCode(...data.subarray(i, i + 32768));
  }
  return btoa(text);
}

const picture = (bitmap: engine.Bitmap) => ({
  width: bitmap.width,
  height: bitmap.height,
  data: base64(new Uint8Array(bitmap.words.buffer)),
});

const client = codecs.createCodecClient();

const failure = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
    return 'no failure';
  } catch (error) {
    return error instanceof codecs.CodecError ? error.code : `not a CodecError: ${String(error)}`;
  }
};

/** The outlines the PDF worker draws with, here on the page, beside the browser's own. */
const countedPath = (): typeof Path2D => {
  const scope: Record<string, unknown> = {
    Path2D,
    OffscreenCanvasRenderingContext2D,
  };
  countPaths(scope);
  return scope['Path2D'] as typeof Path2D;
};

const harness = {
  engine,
  codecs,
  client,
  bytes,
  base64,
  picture,
  failure,
  countedPath,
  realWorker: () =>
    new Worker(new URL('../../src/worker/codec.worker.ts', import.meta.url), { type: 'module' }),
  hangingWorker: () => new Worker(new URL('./hang.worker.ts', import.meta.url), { type: 'module' }),
};
export type Harness = typeof harness;

Object.assign(window, { harness });
document.title = 'Ready';
