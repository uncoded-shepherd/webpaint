import type { Bitmap, PaintColour, Palette, TextObject } from '@app/engine';
import { notBuilt } from './notBuilt.ts';

export const DOCUMENT_FORMAT_VERSION = 2;

/** The files in the archive. Plain names, so any unzip tool can recover the artwork. */
export const DOCUMENT_ENTRIES = {
  /** The finished artwork, text drawn on. Always there. */
  canvas: 'canvas.png',
  /** The paint without the retained text. Only when there is text. */
  base: 'base.png',
  metadata: 'document.json',
} as const;

/** `document.json`, field for field. */
export interface DocumentMetadata {
  readonly formatVersion: number;
  readonly width: number;
  readonly height: number;
  readonly foreground: PaintColour;
  readonly background: PaintColour;
  readonly palette: Palette;
  readonly textObjects?: readonly TextObject[];
}

export interface DocumentContents {
  /** `engine.canvas`: the paint without its text. */
  readonly base: Bitmap;
  /** `engine.renderedCanvas()`. */
  readonly rendered: Bitmap;
  readonly foreground: PaintColour;
  readonly background: PaintColour;
  readonly palette: Palette;
  readonly textObjects: readonly TextObject[];
}

export interface OpenedDocument {
  readonly canvas: Bitmap;
  readonly textObjects: readonly TextObject[];
  /** `null` when `document.json` was missing or damaged: the artwork still opens. */
  readonly metadata: DocumentMetadata | null;
}

export function writeDocument(_contents: DocumentContents): Promise<Uint8Array> {
  return notBuilt('writeDocument');
}

/**
 * Read a document. The file is not trusted: entry sizes are capped before they
 * are inflated and every text object is checked. If the text cannot be trusted
 * the finished picture opens instead, never text on top of its own copy.
 */
export function readDocument(_data: Uint8Array): Promise<OpenedDocument> {
  return notBuilt('readDocument');
}
