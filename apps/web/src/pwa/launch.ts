import type { Editor } from '../editor.ts';

interface LaunchQueue {
  setConsumer(consumer: (launch: { readonly files?: readonly Launched[] }) => void): void;
}
interface Launched {
  readonly kind: 'file' | 'directory';
  getFile?(): Promise<File>;
}

/**
 * Files the user opened with the installed app, from the system's file manager.
 * Only some browsers do this. The files are read, never written.
 */
export function openLaunchedFiles(editor: Pick<Editor, 'files'>): void {
  const { launchQueue } = window as Window & { launchQueue?: LaunchQueue };
  launchQueue?.setConsumer(({ files = [] }) => {
    // Each file comes in a window of its own (see the manifest).
    const file = files.find(({ kind }) => kind === 'file');
    void file?.getFile?.().then(
      (opened) => editor.files.openFile(opened),
      () => undefined,
    );
  });
}
