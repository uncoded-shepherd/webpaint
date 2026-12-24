import type { DocumentContents, PdfPaper, PdfPlan, PdfSource } from '@app/codecs';
import { CodecError, resampledPdf } from '@app/codecs';
import type { PaintColour } from '@app/engine';
import {
  Bitmap,
  CLEAR,
  WHITE,
  coloursEqual,
  fromImageData,
  scaled,
  toImageData,
} from '@app/engine';
import { APP_NAME, DOCUMENT_EXTENSION } from '../brand.ts';
import type { Dialogs } from '../chrome/dialogs.ts';
import type { FileActions, PageActions, SaveRequest } from '../commands/actions.ts';
import type { Page, PageSizeName } from '../pages/pages.ts';
import { Pages } from '../pages/pages.ts';
import type { EditorStore } from '../state/store.ts';
import { codecs } from './codecs.ts';
import { download, safeFileName } from './download.ts';
import type { Opened } from './open.ts';
import { baseName, missingPicturesNote, openingProblem, pickFile, readFile } from './open.ts';
import type { NewPicture } from './newPicture.ts';
import { NOT_KEPT, goOnWithoutCopy } from './recovery.ts';
import type { SaveKind } from './saveKinds.ts';
import { KIND_INFO, keepsEveryPixel, savedName } from './saveKinds.ts';

const UNTITLED = 'Untitled';
/** What can be added as pages: pictures and PDFs, not projects. */
const PAGES_ACCEPT = 'image/*,.heic,.heif,.avif,.tif,.tiff,.ico,.pdf,application/pdf';
/** How long a captured screen gets to show its first frame. */
const FIRST_FRAME_WITHIN = 5000;
/** For a document whose text boxes were not let in. */
export const FLATTENED_TEXT: [message: string, recovery: string] = [
  'The text in this file is part of the picture now.',
  'Its text boxes were too large or damaged to open safely, so they can no longer be edited.',
];
const ONLY_PROJECT = `Only the project (${DOCUMENT_EXTENSION}) keeps the text editable.`;

export interface FilesOptions {
  readonly store: EditorStore;
  readonly dialogs: Dialogs;
  /** Finish text, shapes and floating content. False when that is not possible. */
  land(): boolean;
  /** A stroke is being drawn. */
  isBusy(): boolean;
  /** A new picture is in: forget the old view of it. */
  onReplaced(): void;
  /** Write the copy of unsaved work now, and come back when it is written. */
  keepWork(): Promise<boolean>;
  /** Another document is in, and not another page of the same one. */
  onNewDocument(): void;
}

/** Opening, saving and everything else that carries the document in or out. */
export class Files implements FileActions, PageActions {
  /** The pages of the document. */
  readonly pages: Pages;
  /** How many have been shown. */
  private documents = 0;
  private lastKind: SaveKind = 'png';
  /** Said once for each document. */
  private hasToldOfText = false;
  /** Color 2 as it was before a picture with a clear background made it clear. */
  private solidColour: PaintColour | null = null;

  constructor(private readonly options: FilesOptions) {
    const { store, dialogs } = options;
    this.pages = new Pages({
      engine: store.engine,
      load: async (source, { index, quarterTurns }) => {
        const opened = await codecs.openPdf([source.data, index, { quarterTurns }]);
        if (opened.missingPictures > 0)
          dialogs.report(...missingPicturesNote(opened.missingPictures));
        return { bitmap: opened.bitmap, renderScale: opened.source.renderScale };
      },
      settle: async () => {
        // A stroke that was begun is not cut short.
        await this.untilIdle();
        return this.options.land();
      },
      onTurned: (dirty) => {
        store.noteVisualChange(dirty);
        store.followPicture();
        this.options.onReplaced();
      },
      onEdited: (dirty) => {
        store.noteChange(dirty);
      },
    });
    const { pages } = this;
    const names = () => ({ undoName: pages.undoName(), redoName: pages.redoName() });
    store.setHistory(names);
    store.onDirty(() => {
      pages.noteEdit();
    });
    pages.subscribe(() => {
      this.notePage();
      // A step of the list is in the history now: Undo is offered at once, not after
      // the next change of something else.
      store.setHistory(names);
    });
  }

  newDocument({ width, height, isClear }: NewPicture): void {
    void this.replace(() => {
      const canvas = new Bitmap(width, height, isClear ? CLEAR : WHITE);
      return Promise.resolve({ opened: { kind: 'image', canvas }, name: UNTITLED, isClear });
    });
  }

  open(): void {
    pickFile((file) => {
      void this.openFile(file);
    });
  }

  /** Open a file as the document, in place of the one that is open. */
  async openFile(file: File): Promise<void> {
    if (!this.options.land()) return;
    // The file may be the one that is too much for the browser.
    const isKept = await this.options.keepWork();
    await this.replace(
      async () => ({ opened: await readFile(file), name: baseName(file.name) }),
      openingProblem,
      isKept,
    );
  }

  /** The page shown, as a page of its PDF. `null` for a page that is not from one. */
  get source(): PdfSource | null {
    const { pages } = this;
    const { origin, pixelsPerPoint } = pages.current;
    const pdf = origin && pages.sources[origin.source];
    if (!origin || !pdf) return null;
    return {
      data: pdf.data,
      pageIndex: origin.index,
      pageCount: pdf.pageCount,
      pageSize: pages.pointsOf(pages.current),
      renderScale: pixelsPerPoint,
    };
  }

  /** A document of pages, or a page of a PDF: the file is written from every page. */
  private get hasPages(): boolean {
    return this.pages.isPaged;
  }

  /**
   * Put what was read in place of the document. `pdf` is the file a copy kept in this
   * browser by an older version was a page of.
   */
  show(opened: Opened, name: string, pdf: PdfSource | null = null): void {
    const { store } = this.options;
    const { pages } = this;
    this.bringColourBack();
    if (opened.kind === 'document') {
      const { document } = opened;
      const { canvas, textObjects, metadata } = document;
      if (document.pages && document.pages[0]?.canvas) {
        store.noteChange(pages.resetToDocument(document));
      } else if (pdf) {
        const { data, pageCount, pageSize, pageIndex, renderScale } = pdf;
        const sizes = Array.from({ length: pageCount }, () => pageSize);
        store.noteChange(
          pages.resetToPdf(data, sizes, pageIndex, canvas, renderScale, textObjects, true),
        );
      } else {
        store.noteChange(pages.resetTo(canvas, textObjects));
      }
      if (metadata) {
        const { foreground, background, palette } = metadata;
        store.setColours({ foreground, background });
        if (palette.swatches.length > 0) store.setPalette(palette);
      }
    } else if (opened.kind === 'pdf') {
      const { source, canvas, pageSizes } = opened;
      const { data, pageCount, pageSize, pageIndex, renderScale } = source;
      const sizes =
        pageSizes?.length === pageCount
          ? pageSizes
          : Array.from({ length: pageCount }, () => pageSize);
      store.noteChange(pages.resetToPdf(data, sizes, pageIndex, canvas, renderScale));
    } else {
      store.noteChange(pages.resetTo(opened.canvas));
    }
    const isPdf = pages.pages.some(({ origin }) => origin !== null);
    this.lastKind = isPdf ? 'pdf' : store.getState().hasText ? 'project' : 'png';
    this.hasToldOfText = false;
    this.documents += 1;
    // What was said about the old document.
    this.options.dialogs.dismissMessage();
    store.followPicture();
    this.notePage();
    store.setDocumentName(name);
    store.markSaved();
    this.options.onNewDocument();
    this.options.onReplaced();
  }

  /** The eraser paints Color 2, and must not leave white marks where there is no paper. */
  private clearColour2(): void {
    const { store } = this.options;
    const { background } = store.engine.colours;
    this.solidColour = background;
    store.setColours({ ...store.engine.colours, background: { ...background, alpha: 0 } });
  }
  /** Nobody chose it, so it does not go on to the next picture. */
  private bringColourBack(): void {
    const { solidColour } = this;
    if (!solidColour) return;
    this.solidColour = null;
    const { store } = this.options;
    const back = (colour: PaintColour): PaintColour =>
      coloursEqual(colour, { ...solidColour, alpha: 0 }) ? solidColour : colour;
    const { foreground, background } = store.engine.colours;
    // They may have been swapped.
    store.setColours({ foreground: back(foreground), background: back(background) });
  }

  /** The kind of file this document went out as last, or what suits it. */
  get kind(): SaveKind {
    return this.lastKind;
  }

  /** Downloads the document, as the kind of file that was chosen. */
  async save({ kind, name, scale, quality, paper, compression }: SaveRequest): Promise<void> {
    const { store, dialogs } = this.options;
    if (!this.options.land()) return;
    const { engine } = store;
    const { documents, hasPages, pages } = this;
    const before = store.revision;
    const fileName = savedName(name, kind);
    const { label, mimeType } = KIND_INFO[kind];
    await this.attempt('Saving', 'The file could not be saved.', async () => {
      // Copies: the encoder runs on while the next stroke is drawn.
      const picture = engine.renderedCanvas();
      const { textObjects } = engine;
      const isOpaque = picture.isOpaque(picture.bounds);
      let blob: Blob;
      if (kind === 'project') {
        blob = blobOf(await codecs.writeDocument([this.contents()]), mimeType);
      } else {
        const image = scaledPicture(picture, scale);
        if (!image) {
          dialogs.report('The picture would be too large.', 'Choose a smaller scale.');
          return;
        }
        if (kind === 'pdf') {
          const page = this.pdfInput(image, paper, scale);
          blob = blobOf(
            await codecs.writePdf([image, page.source, page.sheet, compression]),
            mimeType,
          );
        } else {
          const matte = engine.colours.background;
          blob = await codecs.encodeImage([image, kind, { quality, matte }]);
        }
      }
      download(blob, fileName);
      const hasLostText = kind !== 'project' && textObjects.length > 0;
      const count = pages.pages.length;
      const onePage =
        kind !== 'project' && kind !== 'pdf' && count > 1
          ? ` Only page ${pages.index + 1} of ${count}.`
          : '';
      dialogs.report(
        `Saved ${fileName}`,
        hasLostText && !this.hasToldOfText
          ? `${label}.${onePage} ${ONLY_PROJECT}`
          : `${label}.${onePage}`,
      );
      // Another document may have come in meanwhile.
      if (this.documents !== documents) return;
      this.hasToldOfText ||= hasLostText;
      this.lastKind = kind;
      store.setDocumentName(baseName(fileName));
      if (store.revision !== before) return;
      // Any other file may have lost the text boxes, the clear parts, exact colors, the
      // full size or the other pages.
      const isWhole = scale === 1 && (paper?.fits ?? true);
      const keepsAll = hasPages
        ? kind === 'pdf' || kind === 'project'
        : kind === 'project' || (textObjects.length === 0 && keepsEveryPixel(kind, isOpaque));
      if (isWhole && keepsAll) store.markSaved();
      else if (store.getState().isUnsaved) store.markExported();
    });
  }

  /** What the project file keeps: every page, and the PDFs they came from. */
  contents(): DocumentContents {
    const { engine } = this.options.store;
    const { foreground, background } = engine.colours;
    const { palette } = this.options.store.getState();
    const colours = { foreground, background, palette };
    if (!this.hasPages) {
      const { textObjects } = engine;
      const rendered = engine.renderedCanvas();
      return { ...colours, base: engine.canvas.clone(), rendered, textObjects };
    }
    const pages = this.pages.documentPages();
    const first = pages[0]!;
    // A first page that is as its PDF has it is drawn from there again.
    const dot = new Bitmap(1, 1, CLEAR);
    return {
      ...colours,
      base: first.base ?? dot,
      rendered: first.rendered ?? dot,
      textObjects: first.rendered ? first.textObjects : [],
      pages,
      sources: this.pages.sources,
      shownIndex: this.pages.index,
    };
  }

  /**
   * What a PDF is written from at this scale. The Save dialog's sizes are measured with
   * the same arguments the save writes with, so that the number it shows is the file's.
   */
  pdfInput(
    image: Bitmap,
    paper: PdfPaper | undefined,
    scale: number,
  ): { image: Bitmap; source: PdfSource | PdfPlan | undefined; sheet: PdfPaper | undefined } {
    const { sheet } = pdfPage(null, paper, scale);
    if (!this.hasPages) return { image, source: undefined, sheet };
    const plan = this.pages.plan(scale, paper, (picture) => scaledPicture(picture, scale));
    return { image, source: plan, sheet };
  }

  /** What the copy that was just saved does not keep. */
  whySave(): string {
    if (this.hasPages) return 'Only saving as PDF or as the project keeps every page.';
    return this.options.store.getState().hasText
      ? ONLY_PROJECT
      : `Only a PNG at full size or the project (${DOCUMENT_EXTENSION}) keeps everything.`;
  }

  /** Puts the picture alone on the page the browser prints. */
  print(): void {
    if (!this.options.land()) return;
    const sheet = pictureCanvas(this.options.store.engine.renderedCanvas());
    sheet.className = 'print-sheet';
    document.body.append(sheet);
    const tidy = (): void => {
      sheet.remove();
    };
    // Some browsers return from print() before the pages are made.
    window.addEventListener('afterprint', tidy, { once: true });
    window.print();
  }

  async share(): Promise<void> {
    if (!this.options.land()) return;
    const { store, dialogs } = this.options;
    await this.attempt('Sharing', 'The picture could not be shared.', async () => {
      const blob = await codecs.encodeImage([
        store.engine.renderedCanvas(),
        'png',
        { matte: store.engine.colours.background },
      ]);
      const name = `${safeFileName(store.getState().documentName)}.png`;
      const files = [new File([blob], name, { type: blob.type })];
      if (!navigator.canShare({ files })) {
        dialogs.report('This browser cannot share pictures.', 'Save the picture instead.');
        return;
      }
      await navigator.share({ files, title: APP_NAME });
    });
  }

  /** One frame of a screen, window or tab the user picks. */
  async captureScreen(): Promise<void> {
    const problem = (): [string, string] => ['The screen could not be captured.', 'Try again.'];
    await this.replace(async () => {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const video = document.createElement('video');
      let timer = 0;
      try {
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        // A stream that never plays would leave the capture on for good.
        await Promise.race([
          video.play(),
          new Promise((_, reject) => {
            timer = window.setTimeout(() => {
              reject(new Error('The captured screen did not start to play.'));
            }, FIRST_FRAME_WITHIN);
          }),
        ]);
        // The first frame can still show the browser's own picker.
        await new Promise((resolve) => setTimeout(resolve, 300));
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(video, 0, 0);
        const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
        return { opened: { kind: 'image', canvas: fromImageData(frame) }, name: 'Screenshot' };
      } finally {
        clearTimeout(timer);
        for (const track of stream.getTracks()) track.stop();
        video.srcObject = null;
      }
    }, problem);
  }

  /**
   * Turn to another page. While one is being drawn the buttons still work: the last
   * press counts, and two of them do not turn the same page twice.
   */
  async goToPage(index: number): Promise<void> {
    const { pages } = this;
    const page = pages.pages[index];
    if (!page) return;
    if (pages.pending === null) {
      if (page === pages.current || !this.options.land()) return;
      // The next page may be the one that is too much for the browser.
      if (!page.state && !(await this.keepOrGoOn())) return;
    }
    await this.attempt('Turning the page', 'That page could not be opened.', () =>
      pages.goTo(page),
    );
  }

  private async keepOrGoOn(): Promise<boolean> {
    return (await this.options.keepWork()) || goOnWithoutCopy(this.options.dialogs);
  }

  // Pages.

  /** From the page shown: two taps while a page is drawn turn one page, as before. */
  nextPage(): Promise<void> {
    return this.goToPage(this.pages.index + 1);
  }
  previousPage(): Promise<void> {
    return this.goToPage(this.pages.index - 1);
  }
  undo(): Promise<void> {
    return this.listStep(() => this.pages.undo());
  }
  redo(): Promise<void> {
    return this.listStep(() => this.pages.redo());
  }
  addPage(size: PageSizeName | 'same' = 'same'): Promise<void> {
    return this.listStep(() => this.pages.addPage(size));
  }
  duplicatePage(): Promise<void> {
    return this.listStep(() => this.pages.duplicate());
  }
  deletePage(): Promise<void> {
    return this.listStep(() => this.pages.delete());
  }
  movePage(page: Page, to: number): Promise<void> {
    return this.listStep(() => this.pages.move(page, to));
  }
  movePageBy(steps: number): Promise<void> {
    const { pages } = this;
    return this.movePage(pages.current, pages.index + steps);
  }
  rotatePage(): Promise<void> {
    return this.listStep(() => this.pages.rotate());
  }

  /** Pages from a PDF or a picture, after this page. */
  addPagesFromFile(): void {
    pickFile((file) => {
      void this.addPagesFrom(file);
    }, PAGES_ACCEPT);
  }

  async addPagesFrom(file: Blob): Promise<void> {
    const { dialogs } = this.options;
    if (!this.options.land()) return;
    await this.attempt('Opening', 'The pages could not be added.', async () => {
      let opened: Opened;
      try {
        opened = await readFile(file);
      } catch (error) {
        if (!isRefusal(error)) dialogs.report(...openingProblem(error));
        return;
      }
      if (opened.kind === 'document') {
        dialogs.report('A project cannot be added as pages.', 'Open it with Open instead.');
        return;
      }
      const count = opened.kind === 'pdf' ? opened.source.pageCount : 1;
      const room = this.pages.room(count, opened.kind === 'pdf');
      if (room) {
        dialogs.report('The pages could not be added.', room);
        return;
      }
      await this.untilIdle();
      if (!this.options.land()) return;
      if (opened.kind === 'image') {
        await this.pages.addPicture(opened.canvas);
        return;
      }
      const { source, canvas, pageSizes, missingPictures } = opened;
      const sizes =
        pageSizes?.length === source.pageCount
          ? pageSizes
          : Array.from({ length: source.pageCount }, () => source.pageSize);
      await this.pages.addPdf(source.data, sizes, {
        bitmap: canvas,
        renderScale: source.renderScale,
      });
      if (missingPictures > 0) dialogs.report(...missingPicturesNote(missingPictures));
    });
  }

  /** A step of the list of pages, or of the page: what is half done is finished first. */
  private async listStep(job: () => Promise<void>): Promise<void> {
    if (!this.options.land()) return;
    await this.attempt('Turning the page', 'That page could not be opened.', job);
  }

  /** Asks, if there is unsaved work. `isKept` is whether this browser has a copy of it. */
  private async mayDiscard(isKept = true): Promise<boolean> {
    const { store, dialogs } = this.options;
    const { isUnsaved, isExported, documentName } = store.getState();
    if (!isUnsaved) return true;
    const what = isExported
      ? `A copy of "${documentName}" was saved. ${this.whySave()}`
      : `"${documentName}" has changes that were not saved.`;
    return dialogs.confirm({
      title: 'Discard your changes?',
      text: isKept ? what : `${what} ${NOT_KEPT}`,
      yes: 'Discard',
      no: 'Keep editing',
      danger: 'yes',
    });
  }

  private async untilIdle(): Promise<void> {
    while (this.options.isBusy()) await new Promise((resolve) => setTimeout(resolve, 50));
  }

  /** Any other document in place of this one, after asking about unsaved work. */
  private async replace(
    read: () => Promise<{ opened: Opened; name: string; isClear?: boolean }>,
    problem: (error: unknown) => [message: string, recovery: string] = openingProblem,
    isKept = true,
  ): Promise<void> {
    const { store, dialogs } = this.options;
    if (!this.options.land() || !(await this.mayDiscard(isKept))) return;
    const { revision } = store;
    try {
      dialogs.setBusy('Opening');
      const { opened, name, isClear } = await read();
      // Something may have been drawn meanwhile, and that yes was not about it. A stroke
      // that was begun is not cut short.
      await this.untilIdle();
      if (!this.options.land()) return;
      dialogs.setBusy(null);
      if (store.revision !== revision && !(await this.mayDiscard())) return;
      this.show(opened, name);
      if (isClear) this.clearColour2();
      if (opened.kind === 'document') this.lastKind = 'project';
      if (opened.kind === 'pdf' && opened.missingPictures > 0) {
        dialogs.report(...missingPicturesNote(opened.missingPictures));
      }
      if (opened.kind === 'document' && opened.document.hasFlattenedText) {
        dialogs.report(...FLATTENED_TEXT);
      }
    } catch (error) {
      if (!isRefusal(error)) dialogs.report(...problem(error));
    } finally {
      dialogs.setBusy(null);
    }
  }

  private async attempt(busy: string, failure: string, job: () => Promise<void>): Promise<void> {
    const { dialogs } = this.options;
    try {
      dialogs.setBusy(busy);
      await job();
    } catch (error) {
      if (isRefusal(error)) return;
      const advice = error instanceof CodecError ? error.message : 'Try again.';
      dialogs.report(failure, `Your picture is still here. ${advice}`);
    } finally {
      dialogs.setBusy(null);
    }
  }

  private notePage(): void {
    const { pages } = this;
    const count = pages.pages.length;
    const page = count > 1 ? { index: pages.index, count } : null;
    const now = this.options.store.getState().page;
    if (page?.index === now?.index && page?.count === now?.count) return;
    this.options.store.setPage(page);
  }
}

/** The user closed the browser's own dialog. That is an answer, not a problem. */
const isRefusal = (error: unknown): boolean =>
  error instanceof DOMException &&
  (error.name === 'AbortError' || error.name === 'NotAllowedError');

const blobOf = (bytes: Uint8Array, type: string): Blob =>
  new Blob([bytes as Uint8Array<ArrayBuffer>], { type });

export function scaledSize(
  { width, height }: { width: number; height: number },
  scale: number,
): { width: number; height: number } {
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
const scaleBy = (picture: Bitmap, scale: number): Bitmap | null =>
  // Enlarging by whole steps keeps hard pixels hard.
  scaled(picture, scaledSize(picture, scale), Number.isInteger(scale) ? 'nearest' : 'smooth');

/** The picture as it goes into the file at this scale, or `null` when too large. */
export const scaledPicture = (picture: Bitmap, scale: number): Bitmap | null =>
  scale === 1 ? picture : scaleBy(picture, scale);

/**
 * The page a PDF is written on at this scale. The Save dialog's sizes are measured with
 * the same arguments the save writes with, so that the number it shows is the file's.
 */
export function pdfPage(
  pdf: PdfSource | null,
  paper: PdfPaper | undefined,
  scale: number,
): { source: PdfSource | undefined; sheet: PdfPaper | undefined } {
  return {
    source: pdf ? resampledPdf(pdf, scale) : undefined,
    sheet: paper && { ...paper, pixelsPerPoint: paper.pixelsPerPoint * scale },
  };
}

export function pictureCanvas(picture: Bitmap): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = picture.width;
  canvas.height = picture.height;
  const { data } = toImageData(picture);
  canvas.getContext('2d')!.putImageData(new ImageData(data, picture.width, picture.height), 0, 0);
  return canvas;
}
