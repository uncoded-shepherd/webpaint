type ColourFormat = 'rgb565' | 'rgb444';
export function quantize(
  rgba: Uint8Array,
  maximumColours: number,
  options: { format: ColourFormat },
): number[][];
export function applyPalette(
  rgba: Uint8Array,
  palette: number[][],
  format: ColourFormat,
): Uint8Array;
export function GIFEncoder(options: { initialCapacity: number }): {
  writeFrame(
    index: Uint8Array,
    width: number,
    height: number,
    options: {
      palette: number[][];
      transparent: boolean;
      transparentIndex: number;
      repeat: number;
    },
  ): void;
  finish(): void;
  bytes(): Uint8Array<ArrayBuffer>;
};
