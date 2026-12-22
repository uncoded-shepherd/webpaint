import type { BuildFile, BuildList, Request as Ask, WorkerState } from './protocol.ts';
import { cachePrefix, headersOf, pageLock } from './protocol.ts';

// The service worker. It keeps this build's own files and answers for those and
// nothing else: every file is named in the list below, and is only kept if its
// bytes have the hash written there.

/** Put in by the build (build/plugin.ts). */
declare const __BUILD_LIST__: BuildList;

// The page's type library has no worker scope, and the two cannot be loaded together.
interface Lasting extends Event {
  waitUntil(work: Promise<unknown>): void;
}
interface Fetching extends Lasting {
  readonly request: Request;
  respondWith(response: Promise<Response>): void;
}
interface Asking extends Lasting {
  readonly data: unknown;
  readonly ports: readonly MessagePort[];
}
interface WorkerScope {
  oninstall: (event: Lasting) => void;
  onactivate: (event: Lasting) => void;
  onfetch: (event: Fetching) => void;
  onmessage: (event: Asking) => void;
  readonly registration: ServiceWorkerRegistration;
  readonly clients: {
    claim(): Promise<void>;
    matchAll(options: { includeUncontrolled: true }): Promise<readonly { readonly url: string }[]>;
  };
  skipWaiting(): Promise<void>;
}
const scope = self as unknown as WorkerScope;

const { id, prefix, core, rest } = __BUILD_LIST__;
const home = new URL(scope.registration.scope);
const ours = cachePrefix(prefix, home.href);
const cacheName = ours + id;
const urlOf = ([path]: BuildFile): string => new URL(path, home).href;
const everything = [...core, ...rest];
const known = new Set(everything.map(urlOf));
const assets = new URL('assets/', home).href;

/**
 * Files fetched at the same time when installing. After that it is one at a time:
 * the big ones share the line with whatever else the user does.
 */
const AT_ONCE = 6;
/** How much one `fill` takes on. */
const FILL_BYTES = 1_000_000;

const open = (): Promise<Cache> => caches.open(cacheName);
const lookUp = (cache: Cache, url: string): Promise<Response | undefined> =>
  cache.match(url, { ignoreVary: true });

async function missing(files: readonly BuildFile[]): Promise<BuildFile[]> {
  const kept = new Set((await (await open()).keys()).map(({ url }) => url));
  return files.filter((file) => !kept.has(urlOf(file)));
}

async function otherCaches(): Promise<string[]> {
  return (await caches.keys()).filter((name) => name.startsWith(ours) && name !== cacheName);
}

/**
 * An unchanged file is taken from the build before, not from the network. It comes
 * with the headers it was sent with then, so those must not have changed either.
 */
async function copyFromOlder(file: BuildFile): Promise<boolean> {
  for (const name of await otherCaches()) {
    if (headersOf(name) !== headersOf(id)) continue;
    const found = await lookUp(await caches.open(name), urlOf(file));
    if (!found) continue;
    const digest = await crypto.subtle.digest('SHA-256', await found.clone().arrayBuffer());
    if (btoa(String.fromCharCode(...new Uint8Array(digest))) !== file[1]) continue;
    await (await open()).put(urlOf(file), found);
    return true;
  }
  return false;
}

async function keep(file: BuildFile): Promise<void> {
  if (await copyFromOlder(file)) return;
  const store = await open();
  const get = (): Promise<void> =>
    store.add(
      new Request(urlOf(file), {
        integrity: `sha256-${file[1]}`,
        // A redirect could lead to a sign-in page, and could not be shown offline.
        redirect: 'error',
        // Never from the browser's own cache: a copy there has the headers of its day,
        // and asking the server whether it changed does not bring all of the new ones.
        cache: 'reload',
      }),
    );
  await get().catch(get);
}

async function forEach(
  files: readonly BuildFile[],
  job: (file: BuildFile) => Promise<unknown>,
  atOnce = AT_ONCE,
): Promise<void> {
  const queue = [...files];
  const next = async (): Promise<void> => {
    try {
      for (let file = queue.shift(); file; file = queue.shift()) await job(file);
    } catch (error) {
      queue.length = 0;
      throw error;
    }
  };
  // All of them have stopped when this ends, or one could write after a clean-up.
  const ends = await Promise.allSettled(Array.from({ length: atOnce }, next));
  for (const end of ends) if (end.status === 'rejected') throw end.reason;
}

async function install(): Promise<void> {
  try {
    await forEach(await missing(core), keep);
  } catch (error) {
    // Half a build is no build. The worker before this one, if any, stays.
    await caches.delete(cacheName);
    throw error;
  }
  // What the older build has already need not be fetched later. If there is no
  // room for two copies, it is.
  await forEach(await missing(rest), copyFromOlder).catch(() => undefined);
}

async function state(isStuck = false): Promise<WorkerState> {
  const files = await missing(everything);
  return {
    build: id,
    missingFiles: files.length,
    missingBytes: files.reduce((sum, [, , bytes]) => sum + bytes, 0),
    isStuck,
  };
}

/** In small steps, because a browser stops a worker that is busy for too long. */
async function fill(): Promise<WorkerState> {
  const batch: BuildFile[] = [];
  let bytes = 0;
  for (const file of await missing(everything)) {
    if (batch.length > 0 && bytes + file[2] > FILL_BYTES) break;
    batch.push(file);
    bytes += file[2];
  }
  try {
    await forEach(batch, keep, 1);
    return await state();
  } catch {
    return state(true);
  }
}

/**
 * A page of an older build may be open in another tab, and still needs that
 * build's files. Such a page holds a lock.
 */
async function tidy(): Promise<void> {
  const names = await otherCaches();
  const { installing, waiting } = scope.registration;
  // One of the caches is theirs. The next page tidies up.
  if (installing || waiting) return;
  const pages = (await scope.clients.matchAll({ includeUncontrolled: true })).filter(
    ({ url }) => new URL(url).pathname === home.pathname,
  );
  const { held = [] } = await navigator.locks.query();
  const inUse = held.map(({ name }) => name).filter((name) => name?.startsWith(ours));
  // A page that has no lock yet is still loading, and may be an old one.
  if (inUse.length < pages.length) return;
  for (const name of names) if (!inUse.includes(pageLock(name))) await caches.delete(name);
}

/** The app's page, unless parts of the build are gone: then the server's own page has to do. */
async function page(request: Request): Promise<Response> {
  const cache = await open();
  const kept = await lookUp(cache, home.href);
  if (kept && (await missing(core)).length === 0) return kept;
  try {
    return await fetch(request);
  } catch (error) {
    if (kept) return kept;
    throw error;
  }
}

async function asset(request: Request): Promise<Response> {
  const kept = await lookUp(await open(), request.url);
  if (kept) return kept;
  if (!known.has(request.url)) {
    for (const name of await otherCaches()) {
      const older = await lookUp(await caches.open(name), request.url);
      if (older) return older;
    }
  }
  return fetch(request);
}

scope.oninstall = (event) => {
  event.waitUntil(install());
};

scope.onactivate = (event) => {
  // Also the page that installed it, or going offline would need a second visit.
  // Nothing is deleted here: a page may be on its way with the older build's address
  // of its script in it. Pages ask for that once they run.
  event.waitUntil(scope.clients.claim());
};

scope.onfetch = (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== home.origin) return;
  // Whatever is not answered here goes to the network as if there were no worker.
  if (url.pathname === home.pathname) event.respondWith(page(request));
  else if (known.has(request.url) || request.url.startsWith(assets)) {
    event.respondWith(asset(request));
  }
};

scope.onmessage = (event) => {
  const [port] = event.ports;
  const answer = async (work: Promise<unknown>): Promise<void> => {
    port?.postMessage(await work.catch(() => null));
  };
  switch (event.data as Ask) {
    case 'state':
      event.waitUntil(answer(state()));
      break;
    case 'fill':
      event.waitUntil(answer(fill()));
      break;
    case 'activate':
      event.waitUntil(answer(scope.skipWaiting()));
      break;
    case 'tidy':
      event.waitUntil(answer(tidy()));
      break;
  }
};
