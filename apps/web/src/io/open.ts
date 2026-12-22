import type { OpenedDocument, PdfSource } from '@app/codecs';
import { CodecError } from '@app/codecs';
import type { Bitmap } from '@app/engine';
import { DOCUMENT_EXTENSION } from '../brand.ts';
import { codecs } from './codecs.ts';

/** What the picker offers. The bytes decide what a file is; the name does not. */
const ACCEPT = `image/*,.heic,.heif,.avif,.tif,.tiff,.ico,.pdf,application/pdf,${DOCUMENT_EXTENSION}`;

export type Opened =
  | { readonly kind: 'image'; readonly canvas: Bitmap }
  | { readonly kind: 'document'; readonly document: OpenedDocument }
  | {
      readonly kind: 'pdf';
      readonly canvas: Bitmap;
      readonly source: PdfSource;
      /** Left out of the page, because this app cannot draw them. */
      readonly missingPictures: number;
    };

/** Read a file the user handed over. Throws CodecError. */
export async function readFile(file: Blob): Promise<Opened> {
  switch (await kindOf(file)) {
    case 'document':
      return { kind: 'document', document: await codecs.readDocument([await bytesOf(file)]) };
    case 'pdf': {
      const { bitmap, source, missingPictures } = await codecs.openPdf([await bytesOf(file)]);
      return { kind: 'pdf', canvas: bitmap, source, missingPictures };
    }
    default:
      return { kind: 'image', canvas: await codecs.decodeImage([file]) };
  }
}

/**
 * Only which call to make. What the bytes really are is for the codecs to say,
 * and they check it again.
 */
async function kindOf(file: Blob): Promise<'document' | 'pdf' | 'image'> {
  const head = String.fromCharCode(...(await bytesOf(file.slice(0, 1024))));
  if (head.startsWith('PK\u0003\u0004')) return 'document';
  // Some PDFs carry a little junk in front of their header.
  return head.includes('%PDF-') ? 'pdf' : 'image';
}

export async function bytesOf(file: Blob): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

/** Opens the browser's file picker. Must be called from a click or a key press. */
export function pickFile(onPick: (file: File) => void, accept = ACCEPT): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = accept;
  input.hidden = true;
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    input.remove();
    if (file) onPick(file);
  });
  input.addEventListener('cancel', () => {
    input.remove();
  });
  document.body.append(input);
  input.click();
}

/** The file name without its extension, for the title and the next download. */
export const baseName = (fileName: string): string =>
  fileName.replace(/^.*[\\/]/, '').replace(/(?<=.)\.[^.]{1,10}$/, '') || 'Untitled';

/** Words for a page that came out with gaps. */
export const missingPicturesNote = (count: number): [message: string, recovery: string] => [
  count === 1
    ? 'One picture on this page could not be drawn.'
    : `${count} pictures on this page could not be drawn.`,
  'Saving puts the page back with the gaps in it.',
];

/** Words for whatever went wrong while reading. */
export function openingProblem(error: unknown): [message: string, recovery: string] {
  if (error instanceof CodecError) {
    switch (error.code) {
      case 'unsupported':
        return [
          'This browser cannot open that kind of file.',
          'Save it as PNG or JPEG and open that.',
        ];
      case 'tooLarge':
        return ['That picture is too large.', 'It can have about 33 million pixels at most.'];
      case 'locked':
        return [
          'This PDF is locked or protected.',
          'Save a copy without the protection, then open that.',
        ];
      case 'empty':
        return ['That PDF has no pages.', 'Try another file.'];
      default:
        return ['That file could not be read.', 'It may be damaged, or not a picture.'];
    }
  }
  return ['That file could not be read.', 'Try again, or try another file.'];
}
