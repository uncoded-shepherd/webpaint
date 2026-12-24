// The worker pdf.js runs in. pdf.js is loaded after everything it takes memory with has
// been replaced by counted versions (pdfBudget.ts).
import type { Refusal } from './pdfBudget.ts';
import {
  ArrayBudget,
  PDF_ARRAY_LIMITS,
  WEBKIT_ARRAY_LIMITS,
  isWebKit,
  limitArrays,
  limitCollections,
  limitLists,
} from './pdfBudget.ts';

const scope = globalThis as unknown as Record<string, unknown> & {
  postMessage: (message: PdfWorkerNote) => void;
};

/** What this file tells pdf.ts. pdf.js ignores messages that are not its own. */
export interface PdfWorkerNote {
  readonly webpaint: 'ready' | Refusal;
}

/** What pdf.ts tells this file: the points of the page it is about to draw, four times over. */
export interface PdfPageNote {
  readonly webpaint: 'pictureArea';
  readonly area: number;
}

const limits = isWebKit(navigator.userAgent) ? WEBKIT_ARRAY_LIMITS : PDF_ARRAY_LIMITS;
const budget = new ArrayBudget(limits, (webpaint) => scope.postMessage({ webpaint }));
// How large the page is drawn: pdf.ts says so before pdf.js reads the first picture.
addEventListener('message', ({ data }: MessageEvent<PdfPageNote | null>) => {
  if (data?.webpaint === 'pictureArea' && data.area > 0) budget.pictureArea = data.area;
});
limitArrays(scope, budget);
limitCollections(scope, budget);
limitLists(Array.prototype, budget);
// For the lines our patch adds to pdf.js.
scope['pdfBudget'] = budget;
// What is handed over is no longer here. The page counts it on its side (pdf.ts).
const post = globalThis.postMessage as (message: unknown, handedOver: Transferable[]) => void;
scope.postMessage = (message: unknown, handedOver?: Transferable[] | null) => {
  for (const one of handedOver ?? []) budget.release(one);
  post.call(globalThis, message, handedOver ?? []);
};

// pdf.js starts listening as it loads. Nothing is sent to it before "ready".
// This is the readable build of the library, the one the patch is for.
// @ts-expect-error The library has types for its other half only.
await import('pdfjs-dist/build/pdf.worker.mjs');
scope.postMessage({ webpaint: 'ready' });
