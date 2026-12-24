import type { PaintColour } from '@app/engine';
import { colourFromHex, colourToHex, paintColour } from '@app/engine';
import { storageKey } from '../brand.ts';
import { DEFAULT_PREFERENCES } from './editorStore.ts';
import type { EditorStore, Preferences } from './store.ts';

const KEY = storageKey('preferences');

/** Nothing stored is trusted: another version may have written it, or a person. */
export function loadPreferences(storage: Storage | null = browserStorage()): Preferences {
  let found: unknown;
  try {
    found = JSON.parse(storage?.getItem(KEY) ?? 'null');
  } catch {
    return DEFAULT_PREFERENCES;
  }
  if (typeof found !== 'object' || found === null) return DEFAULT_PREFERENCES;
  const { showsPixelGrid, showsCanvasHandles, railEdge, recentColours } = found as Record<
    string,
    unknown
  >;
  return {
    showsPixelGrid: showsPixelGrid !== false,
    showsCanvasHandles: showsCanvasHandles !== false,
    railEdge: railEdge === 'bottom' ? 'bottom' : 'left',
    recentColours: Array.isArray(recentColours)
      ? recentColours
          .map(readColour)
          .filter((c) => c !== null)
          .slice(0, 14)
      : [],
  };
}

/** Writes what changed. Returns the way to stop. */
export function keepPreferences(
  store: EditorStore,
  storage: Storage | null = browserStorage(),
): () => void {
  let last = store.getState();
  return store.subscribe(() => {
    const { showsPixelGrid, showsCanvasHandles, railEdge, recentColours } = store.getState();
    if (
      showsPixelGrid === last.showsPixelGrid &&
      showsCanvasHandles === last.showsCanvasHandles &&
      railEdge === last.railEdge &&
      recentColours === last.recentColours
    ) {
      return;
    }
    last = store.getState();
    try {
      storage?.setItem(
        KEY,
        JSON.stringify({
          showsPixelGrid,
          showsCanvasHandles,
          railEdge,
          recentColours: recentColours.map((c) => ({ hex: colourToHex(c), alpha: c.alpha })),
        }),
      );
    } catch {
      // Private windows and full disks refuse. The choice still holds for this visit.
    }
  });
}

function readColour(value: unknown): PaintColour | null {
  if (typeof value !== 'object' || value === null) return null;
  const { hex, alpha } = value as Record<string, unknown>;
  if (typeof hex !== 'string' || typeof alpha !== 'number') return null;
  const colour = colourFromHex(hex);
  return colour && paintColour(colour.red, colour.green, colour.blue, alpha);
}

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
