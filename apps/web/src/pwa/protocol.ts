/** What a page and the worker say to each other. */

/** One file of the build: where it is, relative to the app, its SHA-256 in base64, its size. */
export type BuildFile = readonly [path: string, hash: string, bytes: number];

export interface BuildList {
  /** A hash of all the files, a "-", and one of the headers they are sent with. */
  readonly id: string;
  /** Start of the names of everything this app keeps in the browser's cache. */
  readonly prefix: string;
  /** Needed to start and to draw. The worker is not installed without them. */
  readonly core: readonly BuildFile[];
  /** Big, and needed by some files and exports only. Fetched once the app runs. */
  readonly rest: readonly BuildFile[];
}

/**
 * - `state`: how much is still missing?
 * - `fill`: fetch the next few missing files, then answer.
 * - `activate`: take over from the older worker.
 * - `tidy`: delete what no open page needs any more.
 */
export type Request = 'state' | 'fill' | 'activate' | 'tidy';

export interface WorkerState {
  readonly build: string;
  readonly missingFiles: number;
  readonly missingBytes: number;
  /** The last `fill` got nowhere: no network, or no room. */
  readonly isStuck: boolean;
}

/** The app's caches, apart from those of another copy of it in another folder. */
export const cachePrefix = (prefix: string, scope: string): string =>
  `${prefix}${new URL(scope).pathname}:`;

/** Which headers a build, or the cache of one, has. Older builds did not say. */
export const headersOf = (idOrCacheName: string): string | undefined =>
  /-(\w+)$/.exec(idOrCacheName)?.[1];

/** Held by every open page of a build for as long as it lives. */
export const pageLock = (cacheName: string): string => `${cacheName}:page`;
