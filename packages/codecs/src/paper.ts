import type { PixelRect, PixelSize } from '@app/engine';

/** A sheet of paper with the picture in its middle. In points, 72 to an inch. */
export interface PdfPaper {
  readonly width: number;
  readonly height: number;
  readonly margin: number;
  /** As large as there is room for. Otherwise at its own size, less the edges that do not fit. */
  readonly fits: boolean;
  /** What "its own size" is. */
  readonly pixelsPerPoint: number;
}

export interface PaperLayout {
  /** The part of the picture that is on the paper. */
  readonly part: PixelRect;
  /** Where that part goes, in points. It is in the middle, so from the top or the bottom. */
  readonly box: { readonly x: number; readonly y: number } & PixelSize;
}

export function layOnPaper(picture: PixelSize, paper: PdfPaper): PaperLayout {
  const { width, height, margin, fits, pixelsPerPoint } = paper;
  const [across, down] = [width - 2 * margin, height - 2 * margin];
  // Whole pixels, and a hair more than the room for a picture that is exactly as large.
  const most = (room: number, side: number): number =>
    fits ? side : Math.min(side, Math.max(1, Math.floor(room * pixelsPerPoint + 0.01)));
  const part = {
    width: most(across, picture.width),
    height: most(down, picture.height),
  };
  const points = fits ? Math.min(across / part.width, down / part.height) : 1 / pixelsPerPoint;
  const box = { width: tidy(part.width * points), height: tidy(part.height * points) };
  return {
    part: {
      ...part,
      x: Math.floor((picture.width - part.width) / 2),
      y: Math.floor((picture.height - part.height) / 2),
    },
    box: {
      ...box,
      x: Math.max(0, tidy((width - box.width) / 2)),
      y: Math.max(0, tidy((height - box.height) / 2)),
    },
  };
}
/** A PDF knows no "1e-7", which is how a tiny number would be written. */
const tidy = (value: number): number => Number(value.toFixed(4));
