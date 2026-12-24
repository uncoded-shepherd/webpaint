import type * as PdfJs from 'pdfjs-dist';
import type { Bitmap, PixelSize } from '@app/engine';
import { Bitmap as EngineBitmap, fromImageData } from '@app/engine';
import { CodecError } from './errors.ts';
import { asCodecError, requireFileSize } from './limits.ts';
import { createCanvas } from './native.ts';
import type { PdfPaper } from './paper.ts';
import type { PdfCompression } from './pdfCompression.ts';
import type { BuildOptions, PdfWritten } from './pdfWrite.ts';
import { PdfAssets } from './pdfAssets.ts';
import { MAXIMUM_STEPS, isWebKit } from './pdfBudget.ts';
import { DrawnSteps, heldBytes } from './pdfSteps.ts';
import { MAXIMUM_STEP_MS, StepBudget, countPaths, watchCanvas } from './pdfDrawing.ts';
import type { PdfPageNote, PdfWorkerNote } from './pdfWorker.ts';
import type { PdfPlan } from './pdfPlanTypes.ts';
import { isPdfPlan } from './pdfPlanTypes.ts';
import {
  MAXIMUM_PDF_PAGES,
  MAXIMUM_PICTURE_PIXELS,
  checkPdfStreams,
  lockedPdf,
} from './pdfGuard.ts';

/** 144 dpi: text stays legible and a letter page is under two megapixels. */
export const PDF_RENDER_SCALE = 2;
/** Below this a page is a drawing the size of a wall, and its text would be gone. */
const MINIMUM_RENDER_SCALE = 0.125;

/** A page that takes longer than this is broken, or made to never finish. */
const DEADLINE_MS = 30_000;
/**
 * For the page of the app, which ends this worker then: a single step of the drawing can
 * take as long as it likes, and no timer in here gets a turn before it is over.
 * Later than the end from inside, because ending a worker that draws can crash WebKit:
 * long enough for any step pdfDrawing.ts lets through, on a machine three times slower.
 */
const DRAWING_DEADLINE_MS = DEADLINE_MS + 3 * MAXIMUM_STEP_MS;
const TOO_LONG = 'This PDF page takes too long to draw.';
/** Steps, with those of a pattern or a glyph counted again each time it is drawn, and letters. */
const MAXIMUM_DRAWN_STEPS = 5_000_000;

/** pdf.js draws until it is done, and nothing can stop it then, so this is said before. */
const tooMuchMemory = (): CodecError =>
  new CodecError(
    'tooLarge',
    'This PDF page needs too much memory to open. Save it with smaller pictures, then open that.',
  );
const tooManyParts = (): CodecError =>
  new CodecError(
    'tooLarge',
    'This PDF page has too many parts to open. Save it as a picture, then open that.',
  );

/** What a document opened from a PDF keeps, so it can be written back as one. */
export interface PdfSource {
  /** The working copy: turning a page folds the edited one back in first. */
  readonly data: Uint8Array;
  readonly pageIndex: number;
  readonly pageCount: number;
  /** In points, as displayed: a page with /Rotate 90 is already landscape here. */
  readonly pageSize: PixelSize;
  /** Pixels per point the page was drawn at. */
  readonly renderScale: number;
}

export interface OpenedPdf {
  readonly bitmap: Bitmap;
  readonly source: PdfSource;
  /** Pictures that could not be drawn and left a gap. The user has to be told. */
  readonly missingPictures: number;
  /** Of every page, in points as shown, when asked for. */
  readonly pageSizes?: readonly PixelSize[];
}

/** How a page is to be drawn. */
export interface PdfOpenOptions {
  /** At most this many pixels a point: a small picture of the page. */
  readonly maximumScale?: number;
  /** Turned right this many times more than the file says. */
  readonly quarterTurns?: number;
  /** Also the size of every page, for a document that shows them all. */
  readonly withSizes?: boolean;
}

/**
 * The same page, about to be written from artwork scaled by `factor`. The extra
 * pixels become a sharper page, not a larger one.
 */
export const resampledPdf = (source: PdfSource, factor: number): PdfSource =>
  factor > 0 ? { ...source, renderScale: source.renderScale * factor } : source;

/** The largest scale the canvas can hold, halving from 144 dpi, or `null`. */
export function pdfRenderScale({ width, height }: PixelSize): number | null {
  for (let scale = PDF_RENDER_SCALE; scale >= MINIMUM_RENDER_SCALE; scale /= 2) {
    if (EngineBitmap.isSizeSupported(pixels(width * scale), pixels(height * scale))) return scale;
  }
  return null;
}

const pixels = (length: number): number => Math.max(1, Math.round(length));

/**
 * The most points a picture of a page is read with. Four times the page: a smaller copy
 * is at least half as wide and high, so one drawn over all of the page still has a point
 * for each of it. Safari makes no canvas over 16 megapixels, and pdf.js makes one the
 * size of the picture.
 */
export const pdfPictureArea = (pagePixels: number, agent = navigator.userAgent): number =>
  Math.min(4 * pagePixels, isWebKit(agent) ? SAFARI_CANVAS_PIXELS : EngineBitmap.maximumPixelCount);
const SAFARI_CANVAS_PIXELS = 4096 * 4096;

/** Asks whoever waits for a call to end it after that time, and to say this. */
export type EndAfter = (ms: number, message: string) => void;

/** Draw one page onto white. Throws CodecError `locked`, `empty`, `tooLarge` or `unreadable`. */
export async function openPdf(
  data: Uint8Array,
  pageIndex = 0,
  endAfter?: EndAfter,
  options: PdfOpenOptions = {},
): Promise<OpenedPdf> {
  requireFileSize(data.length);
  checkPdfStreams(data);

  const pdfjs = await import('pdfjs-dist');
  endAfter?.(DRAWING_DEADLINE_MS, TOO_LONG);
  const end = Date.now() + DEADLINE_MS;
  // pdf.js itself, behind a count of the memory it asks for.
  const port = new Worker(new URL('./pdfWorker.ts', import.meta.url), { type: 'module' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ready: () => void = () => undefined;
  const started = new Promise<void>((resolve) => (ready = resolve));
  const stopped = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CodecError('unreadable', TOO_LONG)), DEADLINE_MS);
    let [steps, drawnSteps, pictureBytes, listBytes] = [0, 0, 0, 0];
    const mostPictureBytes = maximumPagePictureBytes();
    const drawn = new DrawnSteps(pdfjs.OPS);
    let isRefused = false;
    port.addEventListener('message', (event: MessageEvent<FromWorker>) => {
      const { data } = event;
      const refuse = (error: CodecError): void => {
        isRefused = true;
        reject(error);
      };
      if (data.webpaint === 'ready') ready();
      if (data.webpaint === 'tooLarge') refuse(tooMuchMemory());
      if (data.webpaint === 'tooManySteps') refuse(tooManyParts());
      if (data.action === 'commonobj' && Array.isArray(data.data)) {
        drawn.noteFont(data.data[0], data.data[2]);
      }
      const { fnArray, argsArray } = data.chunk ?? {};
      if (fnArray && argsArray) {
        steps += fnArray.length;
        drawnSteps += drawn.count({ fnArray, argsArray });
        if (steps > MAXIMUM_STEPS || drawnSteps > MAXIMUM_DRAWN_STEPS) refuse(tooManyParts());
        listBytes += heldBytes(argsArray, MAXIMUM_PAGE_LIST_BYTES);
      }
      // Fonts, patterns, pictures and the outlines of letters: each comes on its own.
      if (data.action === 'obj' || data.action === 'commonobj') {
        listBytes += OBJECT_BYTES + heldBytes(data.data, MAXIMUM_PAGE_LIST_BYTES);
      }
      // Every picture and every list of the page stays here until the page is drawn.
      pictureBytes += receivedPictureBytes(data);
      if (pictureBytes > mostPictureBytes || listBytes > MAXIMUM_PAGE_LIST_BYTES) {
        refuse(tooMuchMemory());
      }
      // This listener is the first. pdf.js, which would start to draw what came and keep
      // this worker busy with it, does not get to see it.
      if (isRefused) event.stopImmediatePropagation();
    });
    port.addEventListener('error', () => reject(new Error('The PDF reader did not start.')));
  });

  try {
    await Promise.race([stopped, started]);
    return await Promise.race([stopped, draw(pdfjs, port, data, pageIndex, end, options)]);
  } catch (error) {
    if (error instanceof pdfjs.PasswordException) throw lockedPdf(error);
    throw asCodecError(error, 'This PDF is damaged, or it is not a PDF.');
  } finally {
    clearTimeout(timer);
    // pdf.js would first wait for the work in hand, which may never end.
    port.terminate();
  }
}

/** What arrives from the worker: pdf.js's own messages, and the notes of pdfWorker.ts. */
interface FromWorker {
  readonly webpaint?: PdfWorkerNote['webpaint'];
  readonly action?: string;
  readonly data?: unknown;
  readonly chunk?: { fnArray?: number[]; argsArray?: unknown[] };
}

/**
 * All decoded pictures of one page together: the largest single one and a quarter more.
 * Less in Safari, which takes three times the memory for each: there it is a page of six
 * photos as they come out of a phone, four bytes a point, and nothing more.
 */
const maximumPagePictureBytes = (): number =>
  MAXIMUM_PICTURE_PIXELS * (isWebKit(navigator.userAgent) ? 4.5 : 5);
/** And all of what the drawing steps say, glyphs, dashes and names. */
const MAXIMUM_PAGE_LIST_BYTES = 256 * 1024 * 1024;

/** What anything that arrives on its own takes at least. */
const OBJECT_BYTES = 2048;

const pictureBytes = (value: unknown): number => {
  if (value === null || typeof value !== 'object') return 0;
  const { data, bitmap, width, height } = value as {
    data?: { byteLength?: unknown };
    bitmap?: unknown;
    width?: unknown;
    height?: unknown;
  };
  if (typeof data?.byteLength === 'number') return data.byteLength;
  return bitmap && typeof width === 'number' && typeof height === 'number' ? width * height * 4 : 0;
};

/**
 * The pixels pdf.js just handed over. A picture comes as an object of its own, or,
 * when it was written into the drawing commands, as an argument of a step.
 */
function receivedPictureBytes({ action, data, chunk }: FromWorker): number {
  let bytes = 0;
  if ((action === 'obj' || action === 'commonobj') && Array.isArray(data)) {
    bytes += pictureBytes(data.at(-1));
  }
  for (const args of chunk?.argsArray ?? []) {
    if (Array.isArray(args)) bytes += pictureBytes(args[0]);
  }
  return bytes;
}

async function draw(
  pdfjs: typeof PdfJs,
  port: Worker,
  data: Uint8Array,
  pageIndex: number,
  end: number,
  { maximumScale, quarterTurns = 0, withSizes = false }: PdfOpenOptions,
): Promise<OpenedPdf> {
  const budget = new StepBudget(end, (why) =>
    why === 'tooLarge' ? tooManyParts() : new CodecError('unreadable', TOO_LONG),
  );
  const scope = globalThis as unknown as Record<string, unknown>;
  countPaths(scope);
  // For the line our patch adds to this half of pdf.js.
  scope['pdfDrawing'] = budget;
  const document = await pdfjs.getDocument({
    // pdf.js hands its copy to the worker, which leaves the original empty.
    data: data.slice(),
    worker: new pdfjs.PDFWorker({ port: port as unknown as null, verbosity: 0 }),
    verbosity: 0,
    // Everything a file could use to reach out of its own page is off.
    enableXfa: false,
    useSystemFonts: false,
    // No generated font faces: glyphs are drawn as outlines, as they must be in a worker.
    disableFontFace: true,
    disableWorkerRendering: true,
    // The bundled files come through PdfAssets, never from an address.
    useWorkerFetch: false,
    BinaryDataFactory: PdfAssets,
    CanvasFactory: class extends CanvasFactory {
      protected override readonly budget = budget;
    },
    FilterFactory,
    // One decoder for every browser.
    isImageDecoderSupported: false,
    maxImageSize: MAXIMUM_PICTURE_PIXELS,
    canvasMaxAreaInBytes: EngineBitmap.maximumPixelCount * 4,
  }).promise;

  // The check before this one reads the file its own way. This is pdf.js's word on it.
  const { info } = await document.getMetadata();
  if ((info as { EncryptFilterName?: unknown }).EncryptFilterName) throw lockedPdf();

  const pageCount = document.numPages;
  if (pageCount < 1) throw new CodecError('empty', 'This PDF has no pages.');
  if (pageCount > MAXIMUM_PDF_PAGES) {
    throw new CodecError('tooLarge', 'This PDF has too many pages to open.');
  }
  // A page that is no longer there lands on the last one, not on an error.
  const index = Math.min(Math.max(Math.trunc(pageIndex) || 0, 0), pageCount - 1);
  const turns = ((Math.trunc(quarterTurns) % 4) + 4) % 4;
  const turned = (page: PdfJs.PDFPageProxy, scale: number) =>
    page.getViewport({ scale, rotation: (page.rotate + 90 * turns) % 360 });
  const pageSizes: PixelSize[] = [];
  // Only the page tree is read for these, nothing is drawn.
  for (let i = 1; withSizes && i <= pageCount; i++) {
    const { width, height } = (await document.getPage(i)).getViewport({ scale: 1 });
    pageSizes.push({ width, height });
    if (Date.now() > end) throw new CodecError('unreadable', TOO_LONG);
  }
  const page = await document.getPage(index + 1);
  const { width, height } = turned(page, 1);
  if (!(width >= 1 && height >= 1)) throw new CodecError('empty', 'This PDF page has no size.');
  const fullScale = pdfRenderScale({ width, height });
  const renderScale =
    fullScale !== null && maximumScale !== undefined && maximumScale > 0
      ? Math.min(fullScale, maximumScale)
      : fullScale;
  if (renderScale === null) {
    throw new CodecError(
      'tooLarge',
      `This PDF page is ${Math.round(width)} x ${Math.round(height)} points, which is too large to open.`,
    );
  }

  const { canvas, context } = createCanvas(
    pixels(width * renderScale),
    pixels(height * renderScale),
  );
  watchCanvas(context, budget);
  const note: PdfPageNote = {
    webpaint: 'pictureArea',
    area: pdfPictureArea(canvas.width * canvas.height),
  };
  port.postMessage(note);
  // Paper is white. A page has no background of its own.
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  const task = page.render({
    canvas: null,
    canvasContext: context as unknown as CanvasRenderingContext2D,
    viewport: turned(page, renderScale),
    background: '#ffffff',
  });
  // Between two steps pdf.js asks every few milliseconds, and leaves the timer no turn.
  // Without an answer it draws nothing more, and the timer ends the call.
  task.onContinue = (goOn: () => void) => {
    if (Date.now() < end) goOn();
  };
  await task.promise;
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  return {
    bitmap: fromImageData(image),
    source: { data, pageIndex: index, pageCount, pageSize: { width, height }, renderScale },
    missingPictures: countMissing(page.objs) + countMissing(page.commonObjs),
    ...(withSizes ? { pageSizes } : {}),
  };
}

/** pdf.js draws nothing for a picture it cannot decode, and keeps a null in its place. */
const countMissing = (objects: Iterable<unknown>): number =>
  [...(objects as Iterable<[string, unknown]>)].filter(
    ([id, data]) => id.includes('img_') && data === null,
  ).length;

interface CanvasAndContext {
  canvas: OffscreenCanvas | null;
  context: OffscreenCanvasRenderingContext2D | null;
}

/** What all helper canvases of a page may hold at one time: four of the largest canvas. */
const MAXIMUM_LIVE_PIXELS = EngineBitmap.maximumPixelCount * 4;
/** What a canvas counts for at least: a page can also ask for any number of tiny ones. */
const MINIMUM_PIXELS = 4096;

/** pdf.js makes its helper canvases through this. Its own version needs a page to live in. */
abstract class CanvasFactory {
  protected abstract readonly budget: StepBudget;
  // pdf.js makes one factory for a document, so this is the count for all of it.
  private live = 0;
  private readonly sizes = new WeakMap<OffscreenCanvas, number>();

  /**
   * Each see-through group inside another keeps a canvas of its own while it is drawn,
   * so a page can ask for any number of large ones. They are counted together.
   */
  private claim(canvas: OffscreenCanvas | null, width: number, height: number): void {
    if (!(width > 0 && height > 0 && width * height <= MAXIMUM_PICTURE_PIXELS)) {
      throw tooMuchMemory();
    }
    const held = canvas ? (this.sizes.get(canvas) ?? 0) : 0;
    const taken = Math.max(width * height, MINIMUM_PIXELS);
    if (this.live - held + taken > MAXIMUM_LIVE_PIXELS) throw tooMuchMemory();
    this.live += taken - held;
    if (canvas) this.sizes.set(canvas, taken);
  }

  create(width: number, height: number): CanvasAndContext {
    this.claim(null, width, height);
    const made = createCanvas(width, height);
    this.sizes.set(made.canvas, Math.max(width * height, MINIMUM_PIXELS));
    watchCanvas(made.context, this.budget);
    return made;
  }

  reset({ canvas }: CanvasAndContext, width: number, height: number): void {
    this.claim(canvas, width, height);
    if (!canvas) return;
    Object.assign(canvas, { width, height });
  }

  destroy(entry: CanvasAndContext): void {
    if (entry.canvas) {
      this.live -= this.sizes.get(entry.canvas) ?? 0;
      this.sizes.delete(entry.canvas);
      // Gives the memory back now instead of whenever it is collected.
      Object.assign(entry.canvas, { width: 0, height: 0 });
    }
    entry.canvas = null;
    entry.context = null;
  }
}

/**
 * pdf.js builds SVG filters in the page for a few effects. There is no page here,
 * and it does the same sums itself when a filter is "none".
 */
class FilterFactory {
  addFilter = (): string => 'none';
  addHCMFilter = (): string => 'none';
  addAlphaFilter = (): string => 'none';
  addLuminosityFilter = (): string => 'none';
  addKnockoutFilter = (): string => 'none';
  addHighlightHCMFilter = (): string => 'none';
  addSelectionHCMFilter = (): string => 'none';
  addSelectionFilter = (): string => 'none';
  createSelectionStyle = (): null => null;
  destroy(): void {
    // Nothing was made.
  }
}

/**
 * Write the artwork as a PDF. With a source, that page is replaced at its original
 * size and every other page is copied through unchanged; without one the result is
 * a single page at half a point per pixel, so that it opens again at its own size.
 * With paper, the page is that sheet instead, and the picture keeps all its pixels.
 */
export async function writePdf(
  bitmap: Bitmap,
  source?: PdfSource | PdfPlan,
  paper?: PdfPaper,
  compression?: PdfCompression,
  report?: (done: number, total: number) => void,
): Promise<Uint8Array> {
  return (await written(bitmap, source, paper, compression, { ...(report ? { report } : {}) }))
    .bytes;
}

/** What a PDF written this way would be, without the file: its size, and how it looks. */
export interface PdfMeasure {
  /** Bytes, exactly as `writePdf` with the same arguments writes them. */
  readonly size: number;
  readonly highestDpi: number;
  readonly recoded: number;
  readonly leftAsIs: number;
  readonly preview?: Bitmap;
}

/** Write the PDF the way asked and say how large it is. The file itself stays in here. */
export async function measurePdf(
  bitmap: Bitmap,
  source: PdfSource | PdfPlan | undefined,
  paper: PdfPaper | undefined,
  compression: PdfCompression | undefined,
  wantsPreview = false,
  report?: (done: number, total: number) => void,
): Promise<PdfMeasure> {
  const { bytes, ...rest } = await written(bitmap, source, paper, compression, {
    wantsPreview,
    ...(report ? { report } : {}),
  });
  return { size: bytes.length, ...rest };
}

async function written(
  bitmap: Bitmap,
  source: PdfSource | PdfPlan | undefined,
  paper: PdfPaper | undefined,
  compression: PdfCompression | undefined,
  options: BuildOptions,
): Promise<PdfWritten> {
  for (const { data } of !source ? [] : isPdfPlan(source) ? source.sources : [source]) {
    requireFileSize(data.length);
    checkPdfStreams(data);
  }
  const { buildPdf } = await import('./pdfWrite.ts');
  try {
    return await buildPdf(bitmap, source, paper, compression, options);
  } catch (error) {
    if (error instanceof CodecError) throw error;
    throw new CodecError('encodeFailed', 'The page could not be written as PDF. Try PNG.', {
      cause: error,
    });
  }
}
