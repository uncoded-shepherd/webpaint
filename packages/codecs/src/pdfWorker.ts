// The worker pdf.js runs in. pdf.js is loaded after everything it takes memory with has
// been replaced by counted versions (pdfBudget.ts).
import type { Refusal } from './pdfBudget.ts';
import {
  ArrayBudget,
  PDF_ARRAY_LIMITS,
  limitArrays,
  limitCollections,
  limitLists,
} from './pdfBudget.ts';

const scope = globalThis as unknown as Record<string, unknown> & {
  postMessage(message: PdfWorkerNote): void;
};

/** What this file tells pdf.ts. pdf.js ignores messages that are not its own. */
export interface PdfWorkerNote {
  readonly webpaint: 'ready' | Refusal;
}

const budget = new ArrayBudget(PDF_ARRAY_LIMITS, (webpaint) => scope.postMessage({ webpaint }));
limitArrays(scope, budget);
limitCollections(scope, budget);
limitLists(Array.prototype, budget);
// For the lines our patch adds to pdf.js.
scope['pdfBudget'] = budget;

// pdf.js starts listening as it loads. Nothing is sent to it before "ready".
// This is the readable build of the library, the one the patch is for.
// @ts-expect-error The library has types for its other half only.
await import('pdfjs-dist/build/pdf.worker.mjs');
scope.postMessage({ webpaint: 'ready' });
