import { Bitmap, PaintEngine, WHITE, unpremultiply } from '@app/engine';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { createEditorStore } from './state/editorStore.ts';
import { StoreContext } from './state/storeContext.ts';
import { installTestHook } from './testing/testHook.ts';

const root = document.getElementById('root');
if (!root) throw new Error('The page has no root element.');

const store = createEditorStore(new PaintEngine(new Bitmap(1280, 800, WHITE)));
// A constant after the build, so the hook is dropped from every other mode.
if (import.meta.env.MODE === 'test') installTestHook(store, unpremultiply);

createRoot(root).render(
  <StrictMode>
    <StoreContext value={store}>
      <App />
    </StoreContext>
  </StrictMode>,
);
