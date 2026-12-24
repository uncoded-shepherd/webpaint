import type {
  CodecClient,
  ExportFormat,
  PdfCompression,
  PdfPaper,
  PdfPlan,
  PdfSource,
} from '@app/codecs';
import { choiceKey, createCodecClient, isStraight, normalised } from '@app/codecs';
import type { Bitmap, PaintColour } from '@app/engine';

// Real sizes for the Save dialog: each choice is written in a worker of its own, one at a
// time, and only its size is kept. A choice that is no longer wanted is stopped at once.

export interface Measured {
  readonly size: number;
  readonly preview?: Bitmap | undefined;
  /** Whatever else the writer said, for the words under the choices. */
  readonly highestDpi?: number;
  readonly leftAsIs?: number;
}

export type Measure<C> = (
  choice: C,
  wantsPreview: boolean,
  options: { signal: AbortSignal; onProgress: (done: number, total: number) => void },
) => Promise<Measured>;

export type SizeOf =
  | { readonly state: 'working' }
  | { readonly state: 'done'; readonly size: number }
  | { readonly state: 'failed'; readonly message: string };

interface Job<C> {
  readonly key: string;
  readonly choice: C;
  wantsPreview: boolean;
  /** Who waits for this one: "Fit under a size" does. */
  readonly waiters: { resolve(size: number): void; reject(error: unknown): void }[];
}

const WORKING: SizeOf = { state: 'working' };

export class Sizer<C> {
  private readonly sizes = new Map<string, SizeOf>();
  private readonly extra = new Map<string, Measured>();
  private pending: Job<C>[] = [];
  private running: { job: Job<C>; controller: AbortController } | null = null;
  private previewed: { key: string; bitmap: Bitmap } | null = null;
  private previewKey: string | null = null;
  private progressOf: { key: string; done: number; total: number } | null = null;
  private readonly listeners = new Set<() => void>();
  private version = 0;

  constructor(
    private readonly measure: Measure<C>,
    private readonly keyOf: (choice: C) => string,
    private readonly onEnd: () => void = () => undefined,
  ) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly getVersion = (): number => this.version;

  private changed(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }

  sizeOf(choice: C): SizeOf | null {
    return this.sizes.get(this.keyOf(choice)) ?? null;
  }
  detailsOf(choice: C): Measured | null {
    return this.extra.get(this.keyOf(choice)) ?? null;
  }
  previewOf(choice: C): Bitmap | null {
    const { previewed } = this;
    return previewed && previewed.key === this.keyOf(choice) ? previewed.bitmap : null;
  }
  /** How far the choice that is being written has come, if it says. */
  progress(): { done: number; total: number } | null {
    const { progressOf, running } = this;
    return progressOf && running && progressOf.key === running.job.key ? progressOf : null;
  }

  /**
   * These choices, in this order, and the picture of the first when `withPreview`. All
   * else that was asked for and not yet begun is dropped; what is running and no longer
   * wanted is stopped.
   */
  want(choices: readonly C[], withPreview = false): void {
    const waited = this.pending.filter((job) => job.waiters.length > 0);
    const keys = new Set<string>();
    const wanted: Job<C>[] = [];
    choices.forEach((choice, index) => {
      const key = this.keyOf(choice);
      if (keys.has(key)) return;
      keys.add(key);
      const wantsPreview = withPreview && index === 0;
      if (wantsPreview) this.previewKey = key;
      const known = this.sizes.get(key);
      const needsPicture = wantsPreview && this.previewed?.key !== key;
      if (known && known.state !== 'working' && !needsPicture) return;
      if (this.running?.job.key === key && (!needsPicture || this.running.job.wantsPreview)) return;
      const old = waited.find((job) => job.key === key);
      if (old) old.wantsPreview ||= wantsPreview;
      else wanted.push({ key, choice, wantsPreview, waiters: [] });
    });
    if (withPreview && choices.length === 0) this.previewKey = null;
    this.pending = [...waited, ...wanted];
    const { running } = this;
    if (running && !keys.has(running.job.key) && running.job.waiters.length === 0) {
      running.controller.abort();
    }
    this.changed();
    void this.pump();
  }

  /** The size, from what is known or by writing it now, before anything else. */
  sizeFor(choice: C): Promise<number> {
    const key = this.keyOf(choice);
    const known = this.sizes.get(key);
    if (known?.state === 'done') return Promise.resolve(known.size);
    if (known?.state === 'failed') return Promise.reject(new Error(known.message));
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject };
      if (this.running?.job.key === key) {
        this.running.job.waiters.push(waiter);
        return;
      }
      const queued = this.pending.find((job) => job.key === key);
      if (queued) {
        queued.waiters.push(waiter);
        this.pending = [queued, ...this.pending.filter((job) => job !== queued)];
      } else this.pending.unshift({ key, choice, wantsPreview: false, waiters: [waiter] });
      void this.pump();
    });
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    const job = this.pending.shift();
    if (!job) return;
    const controller = new AbortController();
    this.running = { job, controller };
    if (!this.sizes.has(job.key)) this.sizes.set(job.key, WORKING);
    this.changed();
    try {
      const measured = await this.measure(job.choice, job.wantsPreview, {
        signal: controller.signal,
        onProgress: (done, total) => {
          this.progressOf = { key: job.key, done, total };
          this.changed();
        },
      });
      const { preview, ...rest } = measured;
      this.sizes.set(job.key, { state: 'done', size: measured.size });
      this.extra.set(job.key, rest);
      // Only the picture of the choice that is shown is kept: never one for each.
      if (preview && job.key === this.previewKey)
        this.previewed = { key: job.key, bitmap: preview };
      for (const waiter of job.waiters) waiter.resolve(measured.size);
    } catch (error) {
      // Stopped, it is not known; it is not that it cannot be done.
      if (controller.signal.aborted) this.sizes.delete(job.key);
      else {
        const message = error instanceof Error ? error.message : 'This could not be worked out.';
        this.sizes.set(job.key, { state: 'failed', message });
      }
      for (const waiter of job.waiters) waiter.reject(error);
    } finally {
      // After a stop, another job may be running already.
      if (this.running?.job === job) {
        this.running = null;
        this.progressOf = null;
      }
      this.changed();
      void this.pump();
    }
  }

  /** Stop everything and give the memory back. What is known stays; asked again, it goes on. */
  stop(): void {
    const { running } = this;
    this.running = null;
    running?.controller.abort();
    for (const job of this.pending) {
      for (const waiter of job.waiters) waiter.reject(new Error('Stopped.'));
    }
    this.pending = [];
    this.previewed = null;
    this.onEnd();
  }
}

/** What a PDF is written from, as the save writes it. */
export interface PdfInput {
  readonly image: Bitmap;
  readonly source: PdfSource | PdfPlan | undefined;
  readonly sheet: PdfPaper | undefined;
}

/**
 * Sizes of a PDF, a choice at a time, in a worker of its own: the save and the page
 * turn keep theirs. Until the size as it is has come, the sharpest picture is not known,
 * and choices are told apart as they are.
 */
export function pdfSizer(input: PdfInput): Sizer<PdfCompression> & { highestDpi(): number } {
  const client = lazyClient();
  let highest = Infinity;
  const sizer = new Sizer<PdfCompression>(
    async (choice, wantsPreview, { signal, onProgress }) => {
      const { image, source, sheet } = input;
      const measured = await client.get().measurePdf([image, source, sheet, choice, wantsPreview], {
        signal,
        onProgress,
      });
      if (isStraight(choice)) highest = measured.highestDpi;
      return measured;
    },
    (choice) => choiceKey(normalised(choice, highest)),
    client.end,
  );
  return Object.assign(sizer, { highestDpi: () => highest });
}

/** Sizes of a picture file at a quality, 0-1. */
export function pictureSizer(
  image: Bitmap,
  kind: Exclude<ExportFormat, 'pdf'>,
  matte: PaintColour,
): Sizer<number> {
  const client = lazyClient();
  return new Sizer<number>(
    async (quality, _, { signal }) => ({
      size: (await client.get().encodeImage([image, kind, { quality, matte }], { signal })).size,
    }),
    (quality) => quality.toFixed(2),
    client.end,
  );
}

/** A worker that starts with the first call and is ended with the sizer's work. */
function lazyClient(): { get(): CodecClient; end(): void } {
  let client: CodecClient | null = null;
  return {
    get: () => (client ??= createCodecClient()),
    end: () => {
      client?.dispose();
      client = null;
    },
  };
}
