import { CodecError } from '../errors.ts';
import type { CodecCalls } from './codec.worker.ts';
import type { Reply, Request } from './wire.ts';
import { pack, unpack } from './wire.ts';

export interface CallOptions {
  /** Aborting ends the work at once, not at the next pause. */
  readonly signal?: AbortSignal;
  /** Called as a long call goes on, for the calls that say how far they are. */
  readonly onProgress?: (done: number, total: number) => void;
}

type Call<F> = F extends (...args: infer A) => infer R
  ? (args: A, options?: CallOptions) => R
  : never;

/** The package's functions, run in a worker: `client.decodeImage([file])`. */
export type CodecClient = { readonly [K in keyof CodecCalls]: Call<CodecCalls[K]> } & {
  /** Stop everything and give the worker's memory back. */
  dispose(): void;
};

export interface ClientOptions {
  /** How long one call may take. */
  readonly deadlineMs?: number;
  /** For tests. */
  readonly startWorker?: () => Worker;
}

interface Job {
  readonly call: string;
  readonly args: readonly unknown[];
  readonly signal: AbortSignal | undefined;
  readonly onProgress: ((done: number, total: number) => void) | undefined;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

const CALLS = [
  'decodeImage',
  'encodeImage',
  'openPdf',
  'pdfThumbnail',
  'writePdf',
  'measurePdf',
  'readDocument',
  'writeDocument',
  'probeCapabilities',
] as const satisfies readonly (keyof CodecCalls)[];

/** Long enough for the largest AVIF on a slow phone. */
const DEFAULT_DEADLINE_MS = 120_000;

/**
 * Run the codecs in a worker, one call at a time. A file made to never finish
 * decoding cannot freeze the page: the worker is killed at the deadline or when the
 * caller gives up, and the next call starts a new one.
 */
export function createCodecClient(options: ClientOptions = {}): CodecClient {
  const deadline = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const startWorker =
    options.startWorker ??
    (() => new Worker(new URL('./codec.worker.ts', import.meta.url), { type: 'module' }));

  let worker: Worker | null = null;
  let waiting: Job[] = [];
  let current: Job | null = null;
  let stopCurrent: ((error: unknown) => void) | null = null;
  let nextId = 0;

  const kill = (): void => {
    worker?.terminate();
    worker = null;
  };

  const runNext = (): void => {
    const job = current ? undefined : waiting.shift();
    if (!job) return;
    if (job.signal?.aborted) {
      job.reject(job.signal.reason);
      return runNext();
    }
    current = job;
    const id = nextId++;

    const finish = (): void => {
      clearTimeout(timer);
      job.signal?.removeEventListener('abort', abort);
      current = null;
      stopCurrent = null;
    };
    const stop = (error: unknown): void => {
      kill();
      finish();
      job.reject(error);
      runNext();
    };
    const abort = (): void => stop(job.signal?.reason);
    const endAfter = (ms: number, message: string) =>
      setTimeout(() => stop(new CodecError('unreadable', message)), ms);
    let timer = endAfter(deadline, 'This is taking too long, so it was stopped.');
    stopCurrent = stop;
    job.signal?.addEventListener('abort', abort);

    try {
      worker ??= startWorker();
      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (data.id !== id) return;
        if ('progress' in data) {
          // Work that moves on has not hung: the time it may take starts again.
          clearTimeout(timer);
          timer = endAfter(deadline, 'This is taking too long, so it was stopped.');
          job.onProgress?.(...data.progress);
          return;
        }
        if ('within' in data) {
          clearTimeout(timer);
          timer = endAfter(Math.min(data.within, deadline), data.message);
          return;
        }
        finish();
        if ('error' in data) job.reject(new CodecError(data.error.code, data.error.message));
        else job.resolve(unpack(data.value));
        runNext();
      };
      // Out of memory, or the worker's file did not load.
      worker.onerror = () =>
        stop(new CodecError('unreadable', 'The file could not be processed on this device.'));
      worker.postMessage({
        id,
        call: job.call,
        args: job.args.map((a) => pack(a)),
      } satisfies Request);
    } catch (error) {
      stop(error);
    }
  };

  const invoke =
    (call: string) =>
    (args: readonly unknown[], { signal, onProgress }: CallOptions = {}): Promise<unknown> =>
      new Promise((resolve, reject) => {
        waiting.push({ call, args, signal, onProgress, resolve, reject });
        runNext();
      });

  return {
    ...(Object.fromEntries(CALLS.map((call) => [call, invoke(call)])) as unknown as Omit<
      CodecClient,
      'dispose'
    >),
    dispose() {
      const gone = new CodecError('unreadable', 'The work was stopped.');
      const jobs = waiting;
      waiting = [];
      for (const job of jobs) job.reject(gone);
      stopCurrent?.(gone);
      kill();
    },
  };
}
