import type { Bitmap, PaintColour } from '@app/engine';

export const EXPORT_FORMATS = [
  'png',
  'jpeg',
  'webp',
  'avif',
  'gif',
  'tiff',
  'bmp',
  'ico',
  'pdf',
] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export interface FormatInfo {
  readonly displayName: string;
  readonly extension: string;
  readonly mimeType: string;
  /** Without alpha, the encoder flattens onto the matte first. */
  readonly supportsAlpha: boolean;
  readonly supportsQuality: boolean;
}

const info = (
  displayName: string,
  extension: string,
  mimeType: string,
  supportsAlpha: boolean,
  supportsQuality: boolean,
): FormatInfo => ({ displayName, extension, mimeType, supportsAlpha, supportsQuality });

export const FORMAT_INFO: Readonly<Record<ExportFormat, FormatInfo>> = {
  png: info('PNG', 'png', 'image/png', true, false),
  jpeg: info('JPEG', 'jpg', 'image/jpeg', false, true),
  webp: info('WebP', 'webp', 'image/webp', true, true),
  avif: info('AVIF', 'avif', 'image/avif', true, true),
  gif: info('GIF', 'gif', 'image/gif', true, false),
  tiff: info('TIFF', 'tiff', 'image/tiff', true, false),
  bmp: info('BMP', 'bmp', 'image/bmp', false, false),
  ico: info('ICO', 'ico', 'image/x-icon', true, false),
  pdf: info('PDF', 'pdf', 'application/pdf', true, false),
};

/** Legal sides for an ICO. */
export const ICON_SIZES = [16, 32, 48, 64, 128, 256] as const;
/** The side of the icon that a picture of this size becomes. */
export function iconSide({ width, height }: { width: number; height: number }): number {
  const longest = Math.max(width, height);
  return ICON_SIZES.findLast((size) => size <= longest) ?? ICON_SIZES[0];
}

export interface EncodeOptions {
  /** 0-1, for the formats with a quality. */
  readonly quality?: number;
  /** What transparent pixels are flattened onto when the format has no alpha. */
  readonly matte: PaintColour;
}

/** One encoder. `bitmap` is the finished artwork, already scaled and with its text drawn. */
export type Encoder = (bitmap: Bitmap, options: EncodeOptions) => Promise<Blob>;

export const DEFAULT_QUALITY = 0.9;

/** The format a file name asks for, or `null`. */
export function formatFromFilename(name: string): ExportFormat | null {
  const extension = /\.([^./\\]+)$/.exec(name)?.[1]?.toLowerCase();
  if (extension === 'jpeg') return 'jpeg';
  if (extension === 'tif') return 'tiff';
  return EXPORT_FORMATS.find((format) => FORMAT_INFO[format].extension === extension) ?? null;
}
