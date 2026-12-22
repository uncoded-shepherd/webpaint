import type { Editor } from '../editor.ts';
import { openLaunchedFiles } from './launch.ts';
import { offline } from './offline.ts';

export function startOffline(editor: Editor): void {
  openLaunchedFiles(editor);
  const { store, dialogs } = editor;
  void offline.start({
    isUnsaved: () => store.getState().isUnsaved,
    isUntouched: () => {
      const { open, question, message, busy } = dialogs.getState();
      return store.revision === 0 && !open && !question && !message && !busy;
    },
    subscribe: (listener) => store.subscribe(listener),
  });
}
