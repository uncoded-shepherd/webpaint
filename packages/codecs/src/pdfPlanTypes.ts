import type { Bitmap, PixelSize } from '@app/engine';

// Kept apart from the writer, which brings pdf-lib with it: the page only needs the types.

/** A PDF that pages are copied out of, with the number of pages pdf.js found in it. */
export interface PdfPlanSource {
  readonly data: Uint8Array;
  readonly pageCount: number;
}

/** One page of the file to be written, in order. */
export type PlannedPage =
  | {
      /** As it is in a source, its own objects byte for byte. */
      readonly kind: 'copy';
      readonly source: number;
      readonly index: number;
      /** Turned right this many times more than it was. */
      readonly quarterTurns: number;
    }
  | {
      /** One picture over the whole page. */
      readonly kind: 'picture';
      /** Left out: the picture the call was made with, the page that is shown. */
      readonly bitmap?: Bitmap;
      /** In points. */
      readonly size: PixelSize;
      /** The page of a source it takes the place of, whose number it keeps. */
      readonly replaces?: { readonly source: number; readonly index: number };
    };

/**
 * A whole document of pages: copied ones, edited ones, added ones, in any order. The
 * first source, if there is one, is the file that is written again; the others only
 * lend pages.
 */
export interface PdfPlan {
  readonly isPlan: true;
  readonly sources: readonly PdfPlanSource[];
  readonly pages: readonly PlannedPage[];
}

export const isPdfPlan = (value: unknown): value is PdfPlan =>
  typeof value === 'object' && value !== null && (value as { isPlan?: unknown }).isPlan === true;

/** Which pages go out as they came in, and which as pictures. For tests and the dialog. */
export function planSummary(plan: PdfPlan): { readonly copied: number; readonly pictures: number } {
  const copied = plan.pages.filter((page) => page.kind === 'copy').length;
  return { copied, pictures: plan.pages.length - copied };
}
