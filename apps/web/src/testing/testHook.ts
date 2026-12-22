import type { Rgba8 } from '@app/engine';
import type { EditorStore } from '../state/store.ts';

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
}

declare global {
  interface Window {
    __webpaintTest?: TestHook;
  }
}

export function installTestHook(store: EditorStore, straight: (pixel: Rgba8) => Rgba8): void {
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
  });
}
