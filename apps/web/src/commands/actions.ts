import type { PdfCompression, PdfPaper } from '@app/codecs';
import type { NewPicture } from '../io/newPicture.ts';
import type { SaveKind } from '../io/saveKinds.ts';

// What a command may ask for beyond the engine and the store. Each interface is
// implemented by the folder that owns the job, and handed to the commands by
// App. A command never reaches into a component or a module directly.

/** io/ : opening and saving. */
export interface FileActions {
  newDocument(picture: NewPicture): void;
  open(): void;
  /** Downloads the document, as the kind of file that was chosen. */
  save(request: SaveRequest): Promise<void>;
  print(): void;
  share(): Promise<void>;
  captureScreen(): Promise<void>;
}

export interface SaveRequest {
  readonly kind: SaveKind;
  /** As it was typed, with or without its ending. */
  readonly name: string;
  /** 1 is the size it is. */
  readonly scale: number;
  /** 0-1, for the formats with a quality. */
  readonly quality: number;
  /** For a PDF whose page is not to be as large as the picture. */
  readonly paper?: PdfPaper | undefined;
  /** For a PDF to be written smaller than it is. */
  readonly compression?: PdfCompression | undefined;
}

/** io/files.ts and pages/ : the pages of the document, and the history of all of them. */
export interface PageActions {
  /** Takes back the newest step: of this page, or of the list of pages. */
  undo(): Promise<void>;
  redo(): Promise<void>;
  nextPage(): Promise<void>;
  previousPage(): Promise<void>;
  /** A blank page after this one, as large as it, or of a named size. */
  addPage(size?: 'same' | 'letter' | 'a4'): Promise<void>;
  duplicatePage(): Promise<void>;
  /** Not the last page. */
  deletePage(): Promise<void>;
  /** Up the list for less than 0. */
  movePageBy(steps: number): Promise<void>;
  /** A quarter turn right. */
  rotatePage(): Promise<void>;
  /** Pages from a PDF or a picture the user picks, after this one. */
  addPagesFromFile(): void;
}

/** io/clipboard.ts */
export interface ClipboardActions {
  copy(): Promise<void>;
  cut(): Promise<void>;
  copyWholeImage(): Promise<void>;
  /** From the menu; `Mod+V` arrives as a paste event instead. */
  paste(options: { readonly growToFit: boolean }): Promise<void>;
}

/** canvas/ : zoom, scroll and what is drawn over the picture. */
export interface ViewActions {
  zoomIn(): void;
  zoomOut(): void;
  zoomToActualSize(): void;
  zoomToFit(): void;
}

/** text/ : the live text session. */
export interface TextActions {
  /** Lands an open session. False when it could not, and the command must stop. */
  finishEditing(): boolean;
  /** Undo or redo the typing. False with no box open, and it is the picture's turn. */
  stepTyping(way: 'undo' | 'redo'): boolean;
}

export type DialogName =
  | 'newPicture'
  | 'imageSize'
  | 'rotate'
  | 'save'
  | 'saveOptions'
  | 'signature'
  | 'colorPicker'
  | 'shortcuts'
  | 'smallerPdf'
  | 'pagesHelp'
  | 'about';

/** chrome/ : dialogs and messages. */
export interface DialogActions {
  show(dialog: DialogName): void;
  /** Tell the user something did not work, and what to do about it. */
  report(message: string, recovery?: string): void;
}

/** What the app keeps in this browser between visits. */
export interface KeptActions {
  /** Asks first. Unsaved work of closed pages, signatures and recent colors. */
  remove(): Promise<void>;
}

export interface AppActions {
  readonly kept: KeptActions;
  readonly files: FileActions;
  readonly pages: PageActions;
  readonly clipboard: ClipboardActions;
  readonly view: ViewActions;
  readonly text: TextActions;
  readonly dialogs: DialogActions;
}
