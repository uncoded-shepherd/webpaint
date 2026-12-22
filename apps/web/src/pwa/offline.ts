import { storageKey } from '../brand.ts';
import type { Request as Ask, WorkerState } from './protocol.ts';
import { cachePrefix, pageLock } from './protocol.ts';

/** What a reload would cost the person. */
export interface OpenWork {
  isUnsaved(): boolean;
  /** Nothing drawn, opened or asked yet: the page after a reload is the same page. */
  isUntouched(): boolean;
  subscribe(listener: () => void): unknown;
}

export interface OfflineState {
  /**
   * - `none`: nothing to say. No offline use here, or not yet.
   * - `ask`: the rest is still to come, and the connection may cost money.
   * - `ready`: everything works without a network.
   */
  readonly status: 'none' | 'ask' | 'ready';
  readonly missingBytes: number;
  /** A newer version waits for a reload. */
  readonly hasUpdate: boolean;
  /** There is one, and putting it in place failed more than once: a full disk, a broken file. */
  readonly isUpdateStuck: boolean;
}

/** One step of `fill` may bring a few megabytes over a slow line. */
const FILL_PATIENCE = 5 * 60_000;
const PATIENCE = 10_000;
/**
 * Not under the caches' own names: the worker counts the locks there to know which
 * pages are open.
 */
const UNSAVED = storageKey('unsaved-work');
/** When to try again after a cut connection. After the last one, on the next visit. */
const RETRIES = [15_000, 60_000, 5 * 60_000, 15 * 60_000];
/** From this many failed installs of an update on, the person hears of it. */
const STUCK_AFTER = 2;
/** A tab can stay open for weeks, and the browser itself only looks on a visit. */
const LOOK_EVERY = 60 * 60_000;
/** Going back and forth between two tabs is not a reason to ask again. */
const LOOK_AT_MOST_EVERY = 60_000;

function ask(worker: ServiceWorker, request: Ask, patience = PATIENCE): Promise<unknown> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const done = (answer: unknown): void => {
      clearTimeout(timer);
      port1.close();
      resolve(answer);
    };
    // A worker that is broken, or the one that only removes itself, never answers.
    const timer = setTimeout(done, patience, null);
    port1.onmessage = ({ data }) => {
      done(data);
    };
    worker.postMessage(request, [port2]);
  });
}

const stateOf = async (worker: ServiceWorker | null): Promise<WorkerState | null> =>
  worker && ((await ask(worker, 'state')) as WorkerState | null);

/** Only some browsers tell. The others count as free of charge. */
function mayCostMoney(): boolean {
  const { connection } = navigator as Navigator & {
    connection?: { readonly saveData?: boolean; readonly type?: string };
  };
  return connection?.saveData === true || connection?.type === 'cellular';
}

/**
 * The page's half of offline use: puts the worker in place once the app has
 * started, has it fetch the rest, and knows about newer versions. It has the browser
 * look for one every hour and when the person comes back to the tab. A new version
 * takes over by itself once no open page has unsaved work, so that new headers and
 * fixes reach a tab that is never closed. The page is only reloaded unasked while
 * nobody sees it and there is nothing on it.
 */
export class Offline {
  private state: OfflineState = {
    status: 'none',
    missingBytes: 0,
    hasUpdate: false,
    isUpdateStuck: false,
  };
  private readonly listeners = new Set<() => void>();
  private registration: ServiceWorkerRegistration | null = null;
  /** The worker in charge once was the one this page came with. */
  private wasCurrent = false;
  private hasConsent = false;
  private isFilling = false;
  private failedUpdates = 0;
  private work: OpenWork = {
    isUnsaved: () => false,
    isUntouched: () => false,
    subscribe: () => undefined,
  };
  private lastLook = 0;

  constructor(private readonly build: string | null) {}

  readonly getState = (): OfflineState => this.state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Never throws: without a worker the app is the same, only not offline. */
  async start(work: OpenWork): Promise<void> {
    const { build } = this;
    this.work = work;
    // Over plain HTTP the browser has none of these.
    if (!build || !('serviceWorker' in navigator && 'caches' in window && 'locks' in navigator)) {
      return;
    }
    const { serviceWorker } = navigator;
    const scope = new URL('./', document.baseURI).href;
    const cacheName = cachePrefix(storageKey('offline:'), scope) + build;
    // Keeps this build's files for as long as this page is open.
    void navigator.locks
      .request(pageLock(cacheName), { mode: 'shared' }, () => new Promise(() => undefined))
      .catch(() => undefined);
    this.tellOthersOfUnsavedWork();
    await afterLoad();
    try {
      const registration = await serviceWorker.register('./sw.js', { updateViaCache: 'none' });
      this.registration = registration;
      const refresh = (): void => void this.refresh();
      serviceWorker.addEventListener('controllerchange', refresh);
      window.addEventListener('online', refresh);
      // The visit itself was a look.
      this.lastLook = Date.now();
      const look = (): void => {
        this.lastLook = Date.now();
        // Without a network there is nothing to find, and the next look comes.
        registration.update().catch(() => undefined);
      };
      const watch = (): void => {
        const { installing } = registration;
        let isInstalled = false;
        installing?.addEventListener('statechange', () => {
          if (installing.state === 'installed') {
            isInstalled = true;
            this.failedUpdates = 0;
          } else if (installing.state === 'redundant' && !isInstalled && registration.active) {
            this.failedUpdates += 1;
            // Once can be a server in the middle of a change.
            if (this.failedUpdates < STUCK_AFTER) setTimeout(look, RETRIES[0]);
          }
          refresh();
        });
      };
      watch();
      registration.addEventListener('updatefound', watch);
      setInterval(look, LOOK_EVERY);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') refresh();
        else if (Date.now() - this.lastLook >= LOOK_AT_MOST_EVERY) look();
      });
      await this.refresh();
      if (registration.active) await ask(registration.active, 'tidy');
    } catch {
      // Private windows and strict settings refuse. That is their right.
    }
  }

  /** The user said yes to the download. */
  agree(): void {
    this.hasConsent = true;
    void this.refresh();
  }

  /** On the user's click: once more for an update that did not get in place. */
  retryUpdate(): void {
    this.registration?.update().catch(() => undefined);
  }

  /** On the user's click only. Stays where it is when there is work to lose. */
  async update(isUnsaved: () => boolean): Promise<void> {
    if (isUnsaved()) return;
    const waiting = this.registration?.waiting;
    if (waiting) {
      const isInCharge = new Promise((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
        setTimeout(resolve, PATIENCE);
      });
      void ask(waiting, 'activate');
      await isInCharge;
    }
    // A stroke may have been drawn in the meantime.
    if (!isUnsaved()) location.reload();
  }

  /** A lock for as long as this page has unsaved work. A closed page lets go of it too. */
  private tellOthersOfUnsavedWork(): void {
    let letGo: (() => void) | null = null;
    const follow = (): void => {
      if (this.work.isUnsaved() === (letGo !== null)) return;
      if (letGo) {
        letGo();
        letGo = null;
        // The version that waited for this may come now.
        void this.refresh();
        return;
      }
      const held = new Promise<void>((resolve) => (letGo = resolve));
      void navigator.locks.request(UNSAVED, { mode: 'shared' }, () => held).catch(() => undefined);
    };
    this.work.subscribe(follow);
    follow();
  }

  private async isWorkOpen(): Promise<boolean> {
    if (this.work.isUnsaved()) return true;
    const { held = [] } = await navigator.locks.query();
    return held.some(({ name }) => name === UNSAVED);
  }

  private async refresh(): Promise<void> {
    const { registration, build } = this;
    if (!registration) return;
    // Which worker is which changes while they answer.
    const { active: current, waiting: next } = registration;
    const [active, waiting] = await Promise.all([stateOf(current), stateOf(next)]);
    if (active?.build === build) this.wasCurrent = true;
    if (waiting && waiting.build === build) {
      // This page came straight from the server and is the new version already.
      // Pages of the old one keep their files.
      void ask(next!, 'activate');
      return;
    }
    const isMissing = active !== null && active.missingFiles > 0;
    const mustAsk = isMissing && !this.hasConsent && mayCostMoney();
    this.set({
      status: !active ? 'none' : mustAsk ? 'ask' : isMissing ? 'none' : 'ready',
      missingBytes: active?.missingBytes ?? 0,
      hasUpdate: waiting !== null || (this.wasCurrent && active !== null && active.build !== build),
      isUpdateStuck: this.failedUpdates >= STUCK_AFTER,
    });
    // Whole only, or an app that worked without a network would stop doing so.
    if (waiting?.missingFiles === 0 && !(await this.isWorkOpen())) {
      // This page keeps its own files, and hears of it when the worker has changed.
      void ask(next!, 'activate');
      return;
    }
    if (
      this.state.hasUpdate &&
      !waiting &&
      document.visibilityState === 'hidden' &&
      this.work.isUntouched()
    ) {
      location.reload();
      return;
    }
    if (this.hasConsent || !mayCostMoney()) {
      if (isMissing) await this.fill(current!);
      else if (waiting && waiting.missingFiles > 0) await this.fill(next!);
    }
  }

  private async fill(worker: ServiceWorker): Promise<void> {
    if (this.isFilling) return;
    this.isFilling = true;
    let isDone = false;
    try {
      for (const wait of [0, ...RETRIES]) {
        if (wait > 0) await sleepOrOnline(wait);
        isDone = await this.fillUntilStuck(worker);
        if (isDone) break;
      }
    } finally {
      this.isFilling = false;
    }
    if (isDone) await this.refresh();
  }

  /** Files that are in stay in, so a line that is often cut still gets there. */
  private async fillUntilStuck(worker: ServiceWorker): Promise<boolean> {
    let left = Infinity;
    // One tab at a time. The next one finds the work done.
    await navigator.locks.request(storageKey('offline:fill'), async () => {
      while (left > 0) {
        const state = (await ask(worker, 'fill', FILL_PATIENCE)) as WorkerState | null;
        if (!state || state.missingFiles >= left) return;
        left = state.missingFiles;
      }
    });
    return left === 0;
  }

  private set(state: OfflineState): void {
    this.state = state;
    for (const listener of [...this.listeners]) listener();
  }
}

function sleepOrOnline(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const wake = (): void => {
      clearTimeout(timer);
      window.removeEventListener('online', wake);
      resolve();
    };
    const timer = setTimeout(wake, ms);
    window.addEventListener('online', wake);
  });
}

/** The first screen has the network to itself. */
async function afterLoad(): Promise<void> {
  if (document.readyState !== 'complete') {
    await new Promise((resolve) => {
      window.addEventListener('load', resolve, { once: true });
    });
  }
  await new Promise((resolve) => setTimeout(resolve, 1000));
}

const buildOfPage = (): string | null =>
  document.querySelector<HTMLMetaElement>('meta[name=build]')?.content ?? null;

export const offline = new Offline(import.meta.env.MODE === 'production' ? buildOfPage() : null);
