import { paintColour } from '@app/engine';
import { beforeEach, describe, expect, it } from 'vitest';
import { storageKey } from '../src/brand.ts';
import { DEFAULT_PREFERENCES } from '../src/state/editorStore.ts';
import { keepPreferences, loadPreferences } from '../src/state/preferences.ts';
import { newStore } from './context.ts';

const RED = paintColour(1, 0, 0);

beforeEach(() => {
  localStorage.clear();
});

describe('Preferences', () => {
  it('Come back on the next visit', () => {
    const store = newStore();
    keepPreferences(store);
    store.setRailEdge('bottom');
    store.setShowsPixelGrid(false);
    store.setShowsCanvasHandles(false);
    store.setColours({ ...store.engine.colours, foreground: RED });
    store.rememberColour('primary');
    expect(loadPreferences()).toEqual({
      railEdge: 'bottom',
      showsPixelGrid: false,
      showsCanvasHandles: false,
      recentColours: [RED],
    });
  });

  it('Survive whatever is found in their place', () => {
    for (const junk of [
      '',
      '{',
      'null',
      '7',
      '[]',
      '{"recentColours":[1,{"hex":"zz","alpha":1}]}',
    ]) {
      localStorage.setItem(storageKey('preferences'), junk);
      expect(loadPreferences(), junk).toEqual(DEFAULT_PREFERENCES);
    }
  });

  it('Do without a storage that refuses', () => {
    expect(loadPreferences(null)).toEqual(DEFAULT_PREFERENCES);
  });
});
