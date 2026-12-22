import type { CanvasView } from '../canvas/canvasView.ts';
import type { EditorStore } from '../state/store.ts';
import { FontLibrary } from './fonts.ts';
import { CanvasTextRasterizer } from './rasterizer.ts';
import { TextEditor } from './textEditor.ts';

/** Everything about text, joined up: the fonts, the drawing and the editing. */
export class Text {
  readonly fonts = new FontLibrary();
  readonly editor: TextEditor;

  constructor(
    private readonly store: EditorStore,
    isMac: boolean,
    report: (message: string, recovery?: string) => void,
    mention: (text: string) => void,
  ) {
    const rasterizer = new CanvasTextRasterizer((name) => void this.fonts.load(name));
    store.engine.textRasterizer = rasterizer;
    this.editor = new TextEditor({ store, measurer: rasterizer, isMac, report, mention });
    this.fonts.onLoad(() => {
      rasterizer.forget();
    });
    // The numerals of the badges are pixels at once, so theirs has to be there.
    void this.fonts.load('Inter');
  }

  attach(view: CanvasView): void {
    this.editor.attach(view);
    this.fonts.onLoad(() => {
      this.editor.relayout();
      if (this.store.engine.textObjects.length > 0) view.refreshPicture();
    });
  }
}
