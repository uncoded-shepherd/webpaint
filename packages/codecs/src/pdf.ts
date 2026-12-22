import type { Bitmap, PixelSize } from '@app/engine';
import { notBuilt } from './notBuilt.ts';

/** 144 dpi: text stays legible and a letter page is under two megapixels. */
export const PDF_RENDER_SCALE = 2;

/** What a document opened from a PDF keeps, so it can be written back as one. */
export interface PdfSource {
  /** The working copy: turning a page folds the edited one back in first. */
  readonly data: Uint8Array;
  readonly pageIndex: number;
  readonly pageCount: number;
  /** In points, as displayed: a page with /Rotate 90 is already landscape here. */
  readonly pageSize: PixelSize;
  /** Pixels per point the page was drawn at. */
  readonly renderScale: number;
}

export interface OpenedPdf {
  readonly bitmap: Bitmap;
  readonly source: PdfSource;
}

/** Draw one page onto white. Throws CodecError `locked`, `empty`, `tooLarge` or `unreadable`. */
export function openPdf(_data: Uint8Array, _pageIndex = 0): Promise<OpenedPdf> {
  return notBuilt('openPdf');
}

/**
 * Write the artwork as a PDF. With a source, that page is replaced at its original
 * size and every other page is copied through unchanged; without one the result is
 * a single page at one point per pixel.
 */
export function writePdf(_bitmap: Bitmap, _source?: PdfSource): Promise<Uint8Array> {
  return notBuilt('writePdf');
}
