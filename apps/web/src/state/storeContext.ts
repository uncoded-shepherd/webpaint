import { createContext, useContext, useSyncExternalStore } from 'react';
import type { AppState, EditorStore } from './store.ts';

/** Made once in main.tsx, so it outlives every render. */
export const StoreContext = createContext<EditorStore | null>(null);

export function useStore(): EditorStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error('No editor store above this component.');
  return store;
}

/** Re-renders only when the picked field changes, so pick one field at a time. */
export function useAppState<T>(pick: (state: AppState) => T): T {
  const store = useStore();
  return useSyncExternalStore(store.subscribe, () => pick(store.getState()));
}
