import type { Editor } from '../editor.ts';
import { openLaunchedFiles } from './launch.ts';
import { offline } from './offline.ts';

export function startOffline(editor: Editor): void {
  openLaunchedFiles(editor);
  void offline.start();
}
