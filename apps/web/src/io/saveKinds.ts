import type { ExportFormat } from '@app/codecs';
import { EXPORT_FORMATS, FORMAT_INFO, formatFromFilename } from '@app/codecs';
import { APP_NAME, DOCUMENT_EXTENSION, DOCUMENT_MIME_TYPE } from '../brand.ts';
import { safeFileName } from './download.ts';

/** A kind of file a person can save: a picture format, or the project itself. */
export type SaveKind = ExportFormat | 'project';

export interface KindInfo {
  readonly label: string;
  /** What it is good for, and what it loses. */
  readonly line: string;
  /** The same for a picture with clear parts. */
  readonly clearLine: string;
  /** With the dot. */
  readonly ending: string;
  readonly mimeType: string;
}

const STAY = 'Clear parts stay clear';
const FILLED = 'Clear parts are filled with Color 2';

const picture = (
  format: ExportFormat,
  label: string,
  line: string,
  clearLine = `${line}. ${STAY}`,
): KindInfo => ({
  label,
  line,
  clearLine,
  ending: `.${FORMAT_INFO[format].extension}`,
  mimeType: FORMAT_INFO[format].mimeType,
});

export const KIND_INFO: Readonly<Record<SaveKind, KindInfo>> = {
  png: picture('png', 'Picture (PNG)', 'Opens anywhere'),
  jpeg: picture('jpeg', 'Photo (JPEG)', 'Smaller, no transparency', `Smaller. ${FILLED}`),
  pdf: picture(
    'pdf',
    'PDF',
    'One page, to send or print',
    `One page, to send or print. ${STAY}, and show white in most readers`,
  ),
  project: {
    label: `${APP_NAME} project`,
    line: 'Keeps text editable, opens only here',
    clearLine: `Keeps text editable, opens only here. ${STAY}`,
    ending: DOCUMENT_EXTENSION,
    mimeType: DOCUMENT_MIME_TYPE,
  },
  webp: picture('webp', 'WebP', 'Small, for the web'),
  avif: picture('avif', 'AVIF', 'Smallest, but older apps may not open it'),
  gif: picture('gif', 'GIF', '256 colors', `256 colors. ${STAY}, with hard edges`),
  tiff: picture('tiff', 'TIFF', 'Exact, for print and layout apps'),
  bmp: picture('bmp', 'BMP', 'Exact and large, no transparency', `Exact and large. ${FILLED}`),
  ico: picture('ico', 'ICO', 'A square icon, 256 px at most'),
};

/** Whether such a file, at full size, gives back the very same pixels. */
export const keepsEveryPixel = (kind: SaveKind, isOpaque: boolean): boolean =>
  kind === 'png' || kind === 'tiff' || (kind === 'bmp' && isOpaque);

/** The ones most people need, always in sight. */
export const MAIN_KINDS: readonly SaveKind[] = ['png', 'jpeg', 'pdf', 'project'];
export const MORE_KINDS: readonly SaveKind[] = EXPORT_FORMATS.filter(
  (format) => !MAIN_KINDS.includes(format),
);

/** A name as it was typed, and the kind that its ending stands for. */
export function splitName(typed: string): { stem: string; ending: string; kind: SaveKind | null } {
  const name = typed.trimEnd();
  const at = name.lastIndexOf('.');
  const ending = name.slice(at);
  const kind = ending.toLowerCase() === DOCUMENT_EXTENSION ? 'project' : formatFromFilename(ending);
  // A dot in front starts a name.
  return at > 0 && kind
    ? { stem: name.slice(0, at), ending, kind }
    : { stem: name, ending: '', kind: null };
}

/** What the file is called: always with an ending of its kind, and never with two. */
export function savedName(typed: string, kind: SaveKind): string {
  const { stem, ending, kind: typedKind } = splitName(typed);
  return typedKind === kind
    ? safeFileName(stem) + ending
    : safeFileName(typed) + KIND_INFO[kind].ending;
}
