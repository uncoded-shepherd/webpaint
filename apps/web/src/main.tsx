import { Bitmap, PaintEngine, WHITE, unpremultiply } from '@app/engine';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { Editor, EditorContext } from './editor.ts';
import { NEW_CANVAS } from './io/newPicture.ts';
import { startOffline } from './pwa/index.ts';
import { keepPreferences, loadPreferences } from './state/preferences.ts';
import { createEditorStore } from './state/editorStore.ts';
import { StoreContext } from './state/storeContext.ts';
import './styles.css';
import { installTestHook } from './testing/testHook.ts';

const root = document.getElementById('root');
if (!root) throw new Error('The page has no root element.');

const store = createEditorStore(
  new PaintEngine(new Bitmap(NEW_CANVAS.width, NEW_CANVAS.height, WHITE)),
  loadPreferences(),
);
keepPreferences(store);
const editor = new Editor(store);
startOffline(editor);
// A constant after the build, so the hook is dropped from every other mode.
if (import.meta.env.MODE === 'test') installTestHook(store, unpremultiply, editor.files.pages);

createRoot(root).render(
  <StrictMode>
    <StoreContext value={store}>
      <EditorContext value={editor}>
        <App />
      </EditorContext>
    </StoreContext>
  </StrictMode>,
);
