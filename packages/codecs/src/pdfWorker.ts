// The worker pdf.js runs in. pdf.js is loaded as its own untouched file, after the
// array constructors it will find have been replaced by counted ones (pdfBudget.ts).
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ArrayBudget, PDF_ARRAY_LIMITS, limitArrays } from './pdfBudget.ts';

const scope = globalThis as unknown as Record<string, unknown> & {
  postMessage(message: PdfWorkerNote): void;
};

/** What this file tells pdf.ts. pdf.js ignores messages that are not its own. */
export interface PdfWorkerNote {
  readonly webpaint: 'ready' | 'tooLarge';
}

limitArrays(
  scope,
  new ArrayBudget(PDF_ARRAY_LIMITS, () => scope.postMessage({ webpaint: 'tooLarge' })),
);

// pdf.js starts listening as it loads. Nothing is sent to it before "ready".
await import(/* @vite-ignore */ workerUrl);
scope.postMessage({ webpaint: 'ready' });
