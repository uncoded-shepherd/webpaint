import type {
  DocumentPage,
  DocumentPageOrigin,
  OpenedDocument,
  PdfPaper,
  PdfPlan,
  PdfPlanSource,
  PlannedPage,
} from '@app/codecs';
import { MAXIMUM_DOCUMENT_PAGES, MAXIMUM_DOCUMENT_SOURCES, PDF_RENDER_SCALE } from '@app/codecs';
import type { DirtyRect, EnginePage, PaintEngine, PixelSize, TextObject } from '@app/engine';
import { Bitmap, WHITE, nextUndoSerial, turned, undoClock } from '@app/engine';

// A document is a list of pages. The engine holds one of them at a time, with its own
// history, text and selection; the others wait here. Steps that change the list are
// kept here too, in one history with the steps of the pages: every step has a serial
// from one clock, and Undo takes back the newest of this page's and the list's.

/** Where a page came from. */
export interface PageOrigin {
  /** Of `Pages.sources`. */
  readonly source: number;
  readonly index: number;
  /** Turned right this many times more than its PDF has it. */
  readonly quarterTurns: number;
  /** Points, as shown: with its own turn, and these. */
  readonly pageSize: PixelSize;
}

/** Named sizes a new page can have, in points, upright. */
export const PAGE_SIZES = {
  letter: { width: 612, height: 792 },
  a4: { width: 595.28, height: 841.89 },
} as const;
export type PageSizeName = keyof typeof PAGE_SIZES;

/** Pages drawn from their PDF and not drawn on that are kept drawn, besides the one shown. */
export const KEPT_DRAWN_PAGES = 4;
/** The history of all pages together. Each page's own is bounded by the engine. */
export const HISTORY_BYTES = 256 * 1024 * 1024;
const MAXIMUM_LIST_STEPS = 100;

let pageIds = 0;

export class Page {
  readonly id = ++pageIds;
  /** For its picture in the list: one more each time its pixels change. */
  version = 0;
  lastShown = 0;
  /** Its size in points, for as long as it has the pixels it had then. */
  points: { readonly size: PixelSize; readonly at: PixelSize } | null = null;

  constructor(
    readonly origin: PageOrigin | null,
    /** Pixels, its own while it is not drawn: near enough, from its size in points. */
    public size: PixelSize,
    /** Pixels a point: for a page of a PDF, what it was drawn at. */
    public pixelsPerPoint: number,
    /** Its pixels, text and history; `null` while it is only in its PDF. */
    public state: EnginePage | null,
    /** Drawn on before it was opened this time: it goes out as a picture. */
    readonly wasEdited = false,
  ) {}
}

export interface PagesOptions {
  readonly engine: PaintEngine;
  /** Draw a page of a PDF. */
  load(
    source: PdfPlanSource,
    origin: PageOrigin,
  ): Promise<{ readonly bitmap: Bitmap; readonly renderScale: number }>;
  /** Just before another page goes in: wait for the stroke being drawn. False to stop. */
  settle(): Promise<boolean>;
  /** Another page is in. */
  onTurned(dirty: DirtyRect): void;
  /** The document changed: a page was drawn on, or the list was. */
  onEdited(dirty: DirtyRect): void;
}

interface ListStep {
  readonly name: string;
  readonly serial: number;
  readonly before: readonly Page[];
  readonly after: readonly Page[];
  readonly shownBefore: Page;
  readonly shownAfter: Page;
  /** Pages it brought in or took out. */
  readonly touches: readonly Page[];
}

export class Pages {
  private list: readonly Page[];
  private shown: Page;
  private pdfs: PdfPlanSource[] = [];
  private done: ListStep[] = [];
  private undone: ListStep[] = [];
  private shownClock = 0;
  /** One more for each document, so that work for an old one is dropped. */
  private generation = 0;
  private target: Page | null = null;
  private turning: Promise<void> | null = null;
  private work: Promise<unknown> = Promise.resolve();
  private jobs = 0;
  private changes = 0;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly options: PagesOptions) {
    const { engine } = options;
    this.shown = new Page(null, sizeOf(engine.canvas), PDF_RENDER_SCALE, null);
    this.list = [this.shown];
  }

  get pages(): readonly Page[] {
    return this.list;
  }
  get current(): Page {
    return this.shown;
  }
  get index(): number {
    return this.list.indexOf(this.shown);
  }
  get sources(): readonly PdfPlanSource[] {
    return this.pdfs;
  }
  /** More than one page, or a page of a PDF: saved as a plan of pages. */
  get isPaged(): boolean {
    return this.list.length > 1 || this.list.some(({ origin }) => origin !== null);
  }
  /** The page being turned to, while it is drawn. */
  get pending(): Page | null {
    return this.target;
  }
  /** Pages whose pixels are held. */
  get drawnCount(): number {
    return this.list.filter((page) => page === this.shown || page.state !== null).length;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private notify(): void {
    this.changes += 1;
    for (const listener of [...this.listeners]) listener();
  }
  /** One more for each change of the list or the page shown, for `useSyncExternalStore`. */
  get revision(): number {
    return this.changes;
  }

  /** A new document. The page shown must be drawn. Its history starts empty. */
  reset(pages: readonly Page[], sources: readonly PdfPlanSource[], shown = pages[0]!): DirtyRect {
    const { engine } = this.options;
    this.generation += 1;
    this.target = null;
    this.list = pages;
    this.pdfs = [...sources];
    this.done = [];
    this.undone = [];
    const state = shown.state ?? engine.newPage(new Bitmap(shown.size.width, shown.size.height));
    shown.state = null;
    this.shown = shown;
    shown.lastShown = ++this.shownClock;
    const dirty = engine.attachPage(state);
    this.notify();
    return dirty;
  }

  /** A new document of one picture. */
  resetTo(canvas: Bitmap, textObjects: readonly TextObject[] = []): DirtyRect {
    const page = new Page(null, sizeOf(canvas), PDF_RENDER_SCALE, null);
    page.state = this.options.engine.newPage(canvas, textObjects);
    return this.reset([page], []);
  }

  /** Every page of a PDF: the first one drawn, the others when they are shown. */
  resetToPdf(
    data: Uint8Array,
    sizes: readonly PixelSize[],
    shownAt: number,
    bitmap: Bitmap,
    renderScale: number,
    textObjects: readonly TextObject[] = [],
    isEdited = false,
  ): DirtyRect {
    const pages = sizes.map((pageSize, index) => {
      const page = new Page(
        { source: 0, index, quarterTurns: 0, pageSize },
        estimate(pageSize, renderScale),
        renderScale,
        null,
        index === shownAt && isEdited,
      );
      page.points = { size: pageSize, at: page.size };
      return page;
    });
    const shown = pages[shownAt]!;
    this.drawn(shown, bitmap, renderScale);
    shown.state = this.options.engine.newPage(bitmap, textObjects);
    return this.reset(pages, [{ data, pageCount: sizes.length }], shown);
  }

  /**
   * A document of pages, as a project keeps it. The first page must be drawn. It opens at
   * the page it was saved on, when that one is drawn too.
   */
  resetToDocument(opened: OpenedDocument): DirtyRect {
    const { engine } = this.options;
    const pages = (opened.pages ?? []).map(
      ({ canvas, textObjects, origin, isEdited, width, height }) => {
        const scale = origin?.renderScale ?? PDF_RENDER_SCALE;
        const page = new Page(
          origin
            ? {
                source: origin.source,
                index: origin.index,
                quarterTurns: origin.quarterTurns,
                pageSize: origin.pageSize,
              }
            : null,
          { width, height },
          scale,
          canvas ? engine.newPage(canvas, textObjects) : null,
          isEdited,
        );
        if (origin) page.points = { size: origin.pageSize, at: { width, height } };
        return page;
      },
    );
    const shown = pages[opened.shownIndex ?? 0];
    return this.reset(pages, opened.sources ?? [], shown?.state ? shown : pages[0]);
  }

  /** The bitmap is the page as its PDF draws it. */
  private drawn(page: Page, bitmap: Bitmap, renderScale: number): void {
    page.size = sizeOf(bitmap);
    page.pixelsPerPoint = renderScale;
    if (page.origin) page.points = { size: page.origin.pageSize, at: page.size };
  }

  /** The history of a page, the one in the engine too. */
  private stackOf(page: Page) {
    return page === this.shown ? this.options.engine.undoStack : page.state?.undoStack;
  }

  /** As it came out of its PDF: it is copied, not written again as a picture. */
  isUntouched(page: Page): boolean {
    if (!page.origin || page.wasEdited) return false;
    const stack = this.stackOf(page);
    return !stack || (stack.undoSerial === 0 && !stack.hasDropped);
  }

  /** Its size in pixels: the page shown is as large as the canvas is now. */
  sizeIn(page: Page): PixelSize {
    return page === this.shown ? sizeOf(this.options.engine.canvas) : page.size;
  }

  /** Its size in points, as it is written. */
  pointsOf(page: Page): PixelSize {
    const size = page === this.shown ? sizeOf(this.options.engine.canvas) : page.size;
    const { points } = page;
    if (points && sameSize(size, points.at)) return points.size;
    if (points && sameSize(size, transposed(points.at))) return transposed(points.size);
    return {
      width: size.width / page.pixelsPerPoint,
      height: size.height / page.pixelsPerPoint,
    };
  }

  /** Turn to a page. Presses made while one is being drawn: the last one counts. */
  goTo(page: Page): Promise<void> {
    this.target = page;
    this.turning ??= this.turn().finally(() => {
      this.turning = null;
      this.target = null;
      this.notify();
    });
    this.notify();
    return this.turning;
  }

  private async turn(): Promise<void> {
    const { generation } = this;
    for (let page = this.target; page && page !== this.shown; page = this.target) {
      await this.load(page);
      if (generation !== this.generation) return;
      if (this.target !== page) continue;
      if (!(await this.options.settle()) || generation !== this.generation) return;
      if (this.target !== page) continue;
      if (!this.list.includes(page)) return;
      this.options.onTurned(this.swap(page));
    }
  }

  /** Draw a page that is only in its PDF. */
  async load(page: Page): Promise<void> {
    if (page.state || page === this.shown) return;
    const { origin } = page;
    if (!origin) throw new Error('A page with nothing to draw it from.');
    const { generation } = this;
    const { bitmap, renderScale } = await this.options.load(this.pdfs[origin.source]!, origin);
    if (generation !== this.generation || page.state) return;
    this.drawn(page, bitmap, renderScale);
    page.state = this.options.engine.newPage(bitmap);
    this.notify();
  }

  private swap(page: Page): DirtyRect {
    const { engine } = this.options;
    const { page: state } = engine.detachPage();
    const old = this.shown;
    old.state = state;
    old.size = sizeOf(state.canvas);
    const dirty = engine.attachPage(page.state!);
    page.state = null;
    this.shown = page;
    page.lastShown = ++this.shownClock;
    this.evict();
    return dirty;
  }

  /** Let go of pages that can be drawn again as they are, the longest unseen first. */
  private evict(): void {
    const spare = this.list
      .filter((page) => page !== this.shown && page.state && this.isUntouched(page))
      .filter((page) => page.state!.undoStack.redoCount === 0)
      .sort((a, b) => b.lastShown - a.lastShown);
    for (const page of spare.slice(KEPT_DRAWN_PAGES)) page.state = null;
  }

  /** After each edit: the history of the pages together stays in its budget. */
  noteEdit(): void {
    const { engine } = this.options;
    this.shown.version += 1;
    // A new step, and not one done again: what was taken back of the list is gone.
    const stack = engine.undoStack;
    if (this.undone.length > 0 && stack.redoCount === 0 && stack.undoSerial === undoClock()) {
      this.undone = [];
    }
    // Turned or resized: the list shows it at once.
    if (!sameSize(this.shown.size, engine.canvas)) {
      this.shown.size = sizeOf(engine.canvas);
      this.notify();
    }
    const others = this.list
      .filter((page) => page !== this.shown && page.state)
      .sort((a, b) => a.lastShown - b.lastShown);
    let total = others.reduce(
      (sum, page) => sum + page.state!.undoStack.byteCount,
      stack.byteCount,
    );
    for (const page of others) {
      while (total > HISTORY_BYTES && page.state!.undoStack.undoCount > 0) {
        total -= page.state!.undoStack.dropOldest();
      }
    }
  }

  // History.

  undoName(): string | null {
    const step = this.done.at(-1);
    const stack = this.options.engine.undoStack;
    if (!step || stack.undoSerial > step.serial) return stack.undoActionName;
    const later = this.laterThan(step);
    return later ? (this.stackOf(later)?.undoActionName ?? step.name) : step.name;
  }
  redoName(): string | null {
    const step = this.undone.at(-1);
    const stack = this.options.engine.undoStack;
    return step && !this.isPageRedo() ? step.name : stack.redoActionName;
  }

  /** A page the step brought in that has steps of its own done after it. */
  private laterThan(step: ListStep): Page | undefined {
    return step.touches.find(
      (page) => this.list.includes(page) && (this.stackOf(page)?.undoSerial ?? 0) > step.serial,
    );
  }

  /** Undo the newest step: of this page, or of the list. */
  undo(): Promise<void> {
    // A step of the page is done at once, as it always was.
    if (this.jobs === 0 && this.isPageUndo()) {
      this.pageUndo();
      return Promise.resolve();
    }
    return this.queue(async () => {
      if (this.isPageUndo()) {
        this.pageUndo();
        return;
      }
      const step = this.done.at(-1)!;
      const later = this.laterThan(step);
      if (later) {
        // Its own steps come first: they were done on it after it came in.
        await this.goTo(later);
        if (this.shown === later) this.pageUndo();
        return;
      }
      this.done.pop();
      if (await this.apply(step.before, step.shownBefore)) this.undone.push(step);
      else this.done.push(step);
      this.notify();
    });
  }

  /** Redo the oldest step taken back: of this page, or of the list. */
  redo(): Promise<void> {
    if (this.jobs === 0 && this.isPageRedo()) {
      this.pageRedo();
      return Promise.resolve();
    }
    return this.queue(async () => {
      if (this.isPageRedo()) {
        this.pageRedo();
        return;
      }
      const step = this.undone.pop()!;
      if (await this.apply(step.after, step.shownAfter)) this.done.push(step);
      else this.undone.push(step);
      this.notify();
    });
  }

  private isPageUndo(): boolean {
    const step = this.done.at(-1);
    return !step || this.options.engine.undoStack.undoSerial > step.serial;
  }
  private isPageRedo(): boolean {
    const step = this.undone.at(-1);
    const page = this.options.engine.undoStack.redoSerial;
    return !step || (page !== 0 && page < step.serial);
  }
  private pageUndo(): void {
    const { engine } = this.options;
    if (engine.canUndo) this.options.onEdited(engine.undo());
  }
  private pageRedo(): void {
    const { engine } = this.options;
    if (engine.canRedo) this.options.onEdited(engine.redo());
  }

  private queue(job: () => Promise<void>): Promise<void> {
    this.jobs += 1;
    const next = this.work.then(job).finally(() => {
      this.jobs -= 1;
    });
    this.work = next.catch(() => undefined);
    return next;
  }

  /** Put a list in, and a page of it in the engine. */
  private async apply(list: readonly Page[], shown: Page): Promise<boolean> {
    const { generation } = this;
    await this.turning;
    await this.load(shown);
    if (generation !== this.generation) return false;
    if (shown !== this.shown && !(await this.options.settle())) return false;
    if (generation !== this.generation) return false;
    this.list = list;
    const dirty = shown === this.shown ? null : this.swap(shown);
    if (dirty) this.options.onTurned(dirty);
    this.options.onEdited(dirty ?? this.options.engine.canvas.bounds);
    this.notify();
    return true;
  }

  /** One step of the list. */
  private change(name: string, list: readonly Page[], shown: Page, touches: readonly Page[]) {
    return this.queue(async () => {
      const before = this.list;
      const shownBefore = this.shown;
      if (!(await this.apply(list, shown))) return;
      this.done.push({
        name,
        serial: nextUndoSerial(),
        before,
        after: list,
        shownBefore,
        shownAfter: shown,
        touches,
      });
      if (this.done.length > MAXIMUM_LIST_STEPS) this.done.shift();
      this.undone = [];
      // The list was told before the step was in it: Undo would wait for the next change.
      this.notify();
    });
  }

  // What can be done to the list.

  private insert(pages: readonly Page[], at = this.index + 1): readonly Page[] {
    return [...this.list.slice(0, at), ...pages, ...this.list.slice(at)];
  }

  /** A blank page after this one: as large as this one, or of a named size. */
  addPage(size: PageSizeName | 'same' = 'same'): Promise<void> {
    const { engine } = this.options;
    let page: Page;
    if (size === 'same') {
      const pixels = sizeOf(engine.canvas);
      page = new Page(null, pixels, this.shown.pixelsPerPoint, null);
      page.points = { size: this.pointsOf(this.shown), at: pixels };
    } else {
      const points = PAGE_SIZES[size];
      const pixels = estimate(points, PDF_RENDER_SCALE);
      page = new Page(null, pixels, PDF_RENDER_SCALE, null);
      page.points = { size: points, at: pixels };
    }
    page.state = engine.newPage(new Bitmap(page.size.width, page.size.height, WHITE));
    return this.change('Add page', this.insert([page]), page, [page]);
  }

  /** A copy of this page after it, with its text, without its history. */
  duplicate(): Promise<void> {
    const { engine } = this.options;
    const from = this.shown;
    const copy = new Page(
      from.origin,
      sizeOf(engine.canvas),
      from.pixelsPerPoint,
      null,
      from.origin !== null && !this.isUntouched(from),
    );
    copy.points = from.points;
    copy.state = engine.newPage(engine.canvas.clone(), engine.textObjects);
    return this.change('Duplicate page', this.insert([copy]), copy, [copy]);
  }

  /** Not the last one. */
  delete(): Promise<void> {
    const at = this.index;
    if (this.list.length < 2) return Promise.resolve();
    const gone = this.shown;
    const next = this.list[at + 1] ?? this.list[at - 1]!;
    return this.change(
      'Delete page',
      this.list.filter((page) => page !== gone),
      next,
      [gone],
    );
  }

  /** Put a page at another place in the list. */
  move(page: Page, to: number): Promise<void> {
    const from = this.list.indexOf(page);
    const at = Math.max(0, Math.min(this.list.length - 1, to));
    if (from < 0 || at === from) return Promise.resolve();
    const rest = this.list.filter((each) => each !== page);
    const list = [...rest.slice(0, at), page, ...rest.slice(at)];
    return this.change('Move page', list, this.shown, [page]);
  }

  /**
   * A quarter turn right. A page as its PDF has it is turned in the file, and stays
   * itself; any other is turned as a picture, a step of its own history.
   */
  rotate(): Promise<void> {
    const { engine } = this.options;
    const from = this.shown;
    if (!from.origin || !this.isUntouched(from)) {
      this.options.onEdited(
        engine.replaceCanvas(turned(engine.renderedCanvas(), 90), 'Rotate page'),
      );
      return Promise.resolve();
    }
    const { origin } = from;
    const page = new Page(
      {
        ...origin,
        quarterTurns: (origin.quarterTurns + 1) % 4,
        pageSize: transposed(origin.pageSize),
      },
      transposed(sizeOf(engine.canvas)),
      from.pixelsPerPoint,
      null,
    );
    page.points = from.points && {
      size: transposed(from.points.size),
      at: transposed(from.points.at),
    };
    page.state = engine.newPage(turned(engine.canvas, 90));
    const list = this.list.map((each) => (each === from ? page : each));
    return this.change('Rotate page', list, page, [from, page]);
  }

  /** Room for this many more pages, and for another PDF. */
  room(pages: number, isPdf: boolean): string | null {
    if (this.list.length + pages > MAXIMUM_DOCUMENT_PAGES) {
      return `A document has ${MAXIMUM_DOCUMENT_PAGES} pages at most.`;
    }
    if (isPdf && this.pdfs.length >= MAXIMUM_DOCUMENT_SOURCES) {
      return `Pages can come from ${MAXIMUM_DOCUMENT_SOURCES} PDF files at most.`;
    }
    return null;
  }

  /** Every page of another PDF, after this one. The first of them is shown. */
  addPdf(
    data: Uint8Array,
    sizes: readonly PixelSize[],
    first?: { readonly bitmap: Bitmap; readonly renderScale: number },
  ): Promise<void> {
    const source = this.pdfs.length;
    this.pdfs.push({ data, pageCount: sizes.length });
    const pages = sizes.map((pageSize, index) => {
      const page = new Page(
        { source, index, quarterTurns: 0, pageSize },
        estimate(pageSize, PDF_RENDER_SCALE),
        PDF_RENDER_SCALE,
        null,
      );
      page.points = { size: pageSize, at: page.size };
      return page;
    });
    if (first) {
      this.drawn(pages[0]!, first.bitmap, first.renderScale);
      pages[0]!.state = this.options.engine.newPage(first.bitmap);
    }
    return this.change(
      sizes.length > 1 ? 'Add pages' : 'Add page',
      this.insert(pages),
      pages[0]!,
      pages,
    );
  }

  /** A picture as a page of its own, after this one. */
  addPicture(bitmap: Bitmap): Promise<void> {
    const page = new Page(null, sizeOf(bitmap), PDF_RENDER_SCALE, null);
    page.state = this.options.engine.newPage(bitmap);
    return this.change('Add page', this.insert([page]), page, [page]);
  }

  // Out.

  /** The picture of a page, its text on it. */
  rendered(page: Page): Bitmap | null {
    const { engine } = this.options;
    if (page === this.shown) return engine.renderedCanvas();
    return page.state ? engine.renderedPage(page.state) : null;
  }

  /**
   * The PDF to write: pages as they came copied, the others as pictures. `scale` and
   * `paper` are for each page written as a picture, and make the page shown one.
   * The page shown is the picture the call is made with.
   */
  plan(
    scale: number,
    paper: PdfPaper | undefined,
    scaled: (picture: Bitmap) => Bitmap | null,
  ): PdfPlan {
    const isRemade = scale !== 1 || paper !== undefined;
    const pages = this.list.map((page): PlannedPage => {
      const { origin } = page;
      if (origin && this.isUntouched(page) && !(page === this.shown && isRemade)) {
        return {
          kind: 'copy',
          source: origin.source,
          index: origin.index,
          quarterTurns: origin.quarterTurns,
        };
      }
      const size = this.pointsOf(page);
      const replaces = origin ? { replaces: { source: origin.source, index: origin.index } } : {};
      if (page === this.shown) return { kind: 'picture', size, ...replaces };
      const picture = this.rendered(page);
      const bitmap = picture && scaled(picture);
      if (!bitmap) throw new RangeError('A page would be too large.');
      return { kind: 'picture', bitmap, size, ...replaces };
    });
    return { isPlan: true, sources: this.pdfs, pages };
  }

  /** Every page, for the project file. Pages as their PDF has them go without pixels. */
  documentPages(): DocumentPage[] {
    return this.list.map((page): DocumentPage => {
      const { origin } = page;
      const isEdited = !this.isUntouched(page);
      const size = page === this.shown ? sizeOf(this.options.engine.canvas) : page.size;
      const kept: DocumentPageOrigin | undefined = origin
        ? { ...origin, renderScale: page.pixelsPerPoint }
        : undefined;
      const common = {
        isEdited,
        width: size.width,
        height: size.height,
        ...(kept && { origin: kept }),
      };
      const picture = origin && !isEdited ? null : this.rendered(page);
      if (!picture) return { ...common, textObjects: [] };
      const state = page === this.shown ? null : page.state;
      const { engine } = this.options;
      const textObjects = state ? state.textObjects : engine.textObjects;
      const base = (state ? state.canvas : engine.canvas).clone();
      return { ...common, rendered: picture, base, textObjects };
    });
  }
}

export const sizeOf = ({ width, height }: PixelSize): PixelSize => ({ width, height });
const transposed = ({ width, height }: PixelSize): PixelSize => ({ width: height, height: width });
const sameSize = (a: PixelSize, b: PixelSize): boolean =>
  a.width === b.width && a.height === b.height;
/** The pixels a page of this size in points is drawn with, near enough. */
const estimate = ({ width, height }: PixelSize, scale: number): PixelSize => ({
  width: Math.max(1, Math.round(width * scale)),
  height: Math.max(1, Math.round(height * scale)),
});
