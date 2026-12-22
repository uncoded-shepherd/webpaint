import type { Bitmap, PixelPoint } from '@app/engine';
import type { CanvasView } from '../canvas/canvasView.ts';
import type { Dialogs } from '../chrome/dialogs.ts';
import type { ClipboardActions } from '../commands/actions.ts';
import type { EditorStore } from '../state/store.ts';
import { codecs } from './codecs.ts';
import type { Opened } from './open.ts';
import { openingProblem, readFile } from './open.ts';
import { goOnWithoutCopy } from './recovery.ts';

export interface ClipboardOptions {
  readonly store: EditorStore;
  readonly dialogs: Dialogs;
  readonly view: CanvasView;
  land(): boolean;
  /** Write the copy of unsaved work now. False when this browser would not have it. */
  keepWork(): Promise<boolean>;
}

/** Copy, cut and paste, and pictures dropped on the canvas. */
export class Clipboard implements ClipboardActions {
  constructor(private readonly options: ClipboardOptions) {}

  async copy(): Promise<void> {
    const picture = this.options.store.engine.copySelection();
    if (picture) await this.write(picture);
  }

  async cut(): Promise<void> {
    const { store } = this.options;
    const picture = store.engine.selectedContent();
    // Only once the copy is safe.
    if (picture && (await this.write(picture))) store.noteChange(store.engine.deleteSelection());
  }

  async copyWholeImage(): Promise<void> {
    if (this.options.land()) await this.write(this.options.store.engine.renderedCanvas());
  }

  /** From the menu: ask the browser for the clipboard. It may ask the user in turn. */
  async paste({ growToFit }: { readonly growToFit: boolean }): Promise<void> {
    const { dialogs } = this.options;
    if (!hasClipboard()) {
      dialogs.report(
        'Pasting from the menu needs HTTPS.',
        'Click the canvas and press the paste keys instead.',
      );
      return;
    }
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (!type) continue;
        await this.placeFile(await item.getType(type), { growToFit });
        return;
      }
      this.reportEmpty();
    } catch {
      dialogs.report(
        'The browser did not let the page read the clipboard.',
        'Click the canvas and press the paste keys instead.',
      );
    }
  }

  /** From the keyboard: the event carries the files, and no permission is needed. */
  async pasteFrom(data: DataTransfer, growToFit: boolean): Promise<void> {
    const file = imageIn(data);
    if (file) await this.placeFile(file, { growToFit });
    else this.reportEmpty();
  }

  /** Decode a picture and float it over the canvas. */
  async placeFile(file: Blob, options: PlaceOptions): Promise<void> {
    const { dialogs } = this.options;
    // The file may be the one that is too much for the browser.
    if (!(await this.options.keepWork()) && !(await goOnWithoutCopy(dialogs))) return;
    let opened: Opened;
    try {
      dialogs.setBusy('Opening');
      opened = await readFile(file);
    } catch (error) {
      dialogs.report(...openingProblem(error));
      return;
    } finally {
      dialogs.setBusy(null);
    }
    this.place(opened.kind === 'document' ? opened.document.canvas : opened.canvas, options);
  }

  place(picture: Bitmap, { growToFit, centredOn }: PlaceOptions): void {
    const { store, view } = this.options;
    if (!this.options.land()) return;
    const { engine } = store;
    // Handles and arrow keys belong to Select.
    if (engine.settings.tool !== 'select') store.selectTool('select');
    store.tuckOptions();
    // Also for when it lands: what hangs over the edge then is cut off, or makes room.
    engine.growsToFitFloating = growToFit;
    store.noteChange(engine.paste(picture, centredOn && { centredOn }));
    if (engine.floating) view.reveal(engine.floating.frame);
    view.focus();
  }

  /** Float a signature. It belongs on the page, and never makes the page larger. */
  stamp(picture: Bitmap): void {
    const { store, view } = this.options;
    if (!this.options.land()) return;
    const { engine } = store;
    if (engine.settings.tool !== 'select') store.selectTool('select');
    store.tuckOptions();
    engine.growsToFitFloating = false;
    store.noteChange(engine.stamp(picture));
    if (engine.floating) view.reveal(engine.floating.frame);
  }

  private async write(picture: Bitmap): Promise<boolean> {
    const { store, dialogs } = this.options;
    if (!hasClipboard()) {
      dialogs.report('Copying pictures needs HTTPS.', 'Save the picture as a file instead.');
      return false;
    }
    try {
      // The promise goes in unresolved: Safari only allows a copy inside the key press.
      const png = codecs.encodeImage([picture, 'png', { matte: store.engine.colours.background }]);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      return true;
    } catch {
      dialogs.report('The picture could not be copied.', 'Save it as a file instead.');
      return false;
    }
  }

  private reportEmpty(): void {
    this.options.dialogs.report(
      'There is no picture on the clipboard.',
      'Copy a picture or a screenshot first.',
    );
  }
}

/** Missing on a page that came over plain HTTP, whatever the types say. */
const hasClipboard = (): boolean => 'clipboard' in navigator && 'ClipboardItem' in window;

export interface PlaceOptions {
  readonly growToFit: boolean;
  readonly centredOn?: PixelPoint;
}

/** The picture in a paste or a drop, PNG first since it loses nothing. */
export function imageIn(data: DataTransfer): File | null {
  const files = [...data.files];
  return (
    files.find((file) => file.type === 'image/png') ??
    files.find((file) => file.type.startsWith('image/')) ??
    files[0] ??
    null
  );
}
