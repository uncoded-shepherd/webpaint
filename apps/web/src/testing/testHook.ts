import type { PixelSize, Rgba8, TextObject, TextRun } from '@app/engine';
import type { Pages } from '../pages/pages.ts';
import type { EditorStore } from '../state/store.ts';

/** The pixels a text box put down, and where. Edges are -1 when there are none. */
export interface DrawnText {
  readonly pixels: number;
  /** How many of them each row has. */
  readonly rows: readonly number[];
  readonly left: number;
  readonly right: number;
  readonly cutPixels: number;
}

/**
 * Read-only eyes on the engine for the end-to-end tests: they assert pixels, not
 * pictures. Only in a build made with `--mode test`; `pnpm test` builds the real
 * app and checks that no trace of this is in it.
 */
export interface TestHook {
  /** Straight-alpha [r, g, b, a] of the visible artwork, or null off the canvas. */
  pixelAt(x: number, y: number): readonly [number, number, number, number] | null;
  size(): { readonly width: number; readonly height: number };
  undoDepth(): number;
  revision(): number;
  /** The editable text, as the document would hold it. */
  textObjects(): readonly TextObject[];
  /** The whole visible artwork as a number: equal for equal pixels. */
  fingerprint(): string;
  /** What one box draws, for the tests of the font drawing. */
  drawRuns(runs: readonly TextRun[], width: number, height: number): DrawnText;
  measureRuns(runs: readonly TextRun[], maxWidth: number): PixelSize;
  /** How many pages, which is shown, and how many of them have their pixels held. */
  pages(): { readonly count: number; readonly index: number; readonly drawn: number };
}

declare global {
  interface Window {
    __webpaintTest?: TestHook;
  }
}

export function installTestHook(
  store: EditorStore,
  straight: (pixel: Rgba8) => Rgba8,
  pages: Pages,
): void {
  window.__webpaintTest = Object.freeze({
    pixelAt(x: number, y: number) {
      const pixel = store.engine.renderedCanvas().pixelAt(x, y);
      if (pixel === undefined) return null;
      const s = straight(pixel);
      return [s & 255, (s >>> 8) & 255, (s >>> 16) & 255, s >>> 24] as const;
    },
    size: () => ({ width: store.engine.canvas.width, height: store.engine.canvas.height }),
    undoDepth: () => store.engine.undoStack.undoCount,
    revision: () => store.revision,
    textObjects: () => store.engine.textObjects,
    fingerprint() {
      const { width, height, words } = store.engine.renderedCanvas();
      let hash = 2166136261;
      for (const word of words) hash = Math.imul(hash ^ word, 16777619);
      return `${width}x${height}:${hash >>> 0}`;
    },
    drawRuns(runs: readonly TextRun[], width: number, height: number) {
      const { ink, cut } = store.engine.textRasterizer!.rasterize(runs, width, height);
      const rows = Array.from({ length: height }, () => 0);
      let left = -1;
      let right = -1;
      ink.words.forEach((pixel, i) => {
        if (pixel >>> 24 < 128) return;
        const x = i % width;
        rows[(i - x) / width]! += 1;
        left = left < 0 ? x : Math.min(left, x);
        right = Math.max(right, x);
      });
      const pixels = rows.reduce((sum, count) => sum + count, 0);
      const cutPixels = cut?.reduce((sum, share) => sum + (share >= 128 ? 1 : 0), 0) ?? 0;
      return { pixels, rows, left, right, cutPixels };
    },
    measureRuns: (runs: readonly TextRun[], maxWidth: number) =>
      store.engine.textRasterizer!.measure(runs, maxWidth),
    pages: () => ({ count: pages.pages.length, index: pages.index, drawn: pages.drawnCount }),
  });
}
