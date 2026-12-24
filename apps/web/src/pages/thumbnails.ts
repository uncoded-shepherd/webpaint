import type { CodecClient } from '@app/codecs';
import { createCodecClient } from '@app/codecs';
import type { Bitmap } from '@app/engine';
import { scaled } from '@app/engine';
import type { Page, Pages } from './pages.ts';

/** The longest side of a page's picture in the list, in pixels. */
export const THUMBNAIL_SIDE = 160;
/**
 * Pictures kept at most, those last made: about 0.1 MB each, 12 MB in all. Pages out
 * of view go first, and are drawn again when they come back.
 */
export const KEPT_THUMBNAILS = 120;
/** The page being drawn on gets a new picture once the drawing rests this long. */
const AFTER_EDIT_MS = 700;

/**
 * Small pictures of the pages, for the list. Only of the pages in view, one at a time:
 * a page that is only in its PDF is drawn small, by a worker of its own, so that it
 * never waits on a file that is being read or written.
 */
export class Thumbnails {
  private readonly made = new Map<Page, { readonly version: number; readonly bitmap: Bitmap }>();
  private readonly inView = new Set<Page>();
  private readonly listeners = new Set<() => void>();
  private client: CodecClient | null = null;
  private isDrawing = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private changes = 0;

  constructor(
    private readonly pages: Pages,
    private readonly newClient: () => CodecClient = () => createCodecClient(),
  ) {
    pages.subscribe(() => {
      this.forgetGone();
      this.draw();
    });
  }

  /** One more each time a picture is made, for `useSyncExternalStore`. */
  get revision(): number {
    return this.changes;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  of(page: Page): Bitmap | null {
    return this.made.get(page)?.bitmap ?? null;
  }

  /** Whether the page is where it can be seen. */
  setInView(page: Page, isInView: boolean): void {
    if (isInView) this.inView.add(page);
    else this.inView.delete(page);
    this.trim();
    this.draw();
  }

  /** The page shown was drawn on. */
  noteEdit(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.draw();
    }, AFTER_EDIT_MS);
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.client?.dispose();
  }

  private forgetGone(): void {
    const { pages } = this.pages;
    for (const page of this.made.keys()) {
      // Pages taken out may come back with Undo; their picture is small.
      if (!pages.includes(page) && this.made.size > pages.length * 2) this.made.delete(page);
    }
  }

  /** The oldest pictures of pages out of view go, down to the number kept. */
  private trim(): void {
    for (const old of this.made.keys()) {
      if (this.made.size <= KEPT_THUMBNAILS) break;
      if (!this.inView.has(old)) this.made.delete(old);
    }
  }

  private isStale(page: Page): boolean {
    const made = this.made.get(page);
    if (!made) return true;
    // A page only in its PDF does not change.
    return (page.state !== null || page === this.pages.current) && made.version !== page.version;
  }

  private draw(): void {
    if (this.isDrawing) return;
    const next = this.pages.pages.find((page) => this.inView.has(page) && this.isStale(page));
    if (!next) return;
    this.isDrawing = true;
    void this.make(next)
      .catch(() => undefined)
      .finally(() => {
        this.isDrawing = false;
        this.draw();
      });
  }

  private async make(page: Page): Promise<void> {
    const { version } = page;
    const picture = this.pages.rendered(page);
    let bitmap: Bitmap | null;
    if (picture) {
      bitmap = scaled(picture, fit(picture), 'smooth');
    } else {
      const { origin } = page;
      const source = origin && this.pages.sources[origin.source];
      if (!origin || !source) return;
      const longest = Math.max(origin.pageSize.width, origin.pageSize.height);
      this.client ??= this.newClient();
      const opened = await this.client.pdfThumbnail([
        source.data,
        origin.index,
        { maximumScale: THUMBNAIL_SIDE / longest, quarterTurns: origin.quarterTurns },
      ]);
      bitmap = opened.bitmap;
    }
    if (!bitmap) return;
    // Last in the map: the newest.
    this.made.delete(page);
    this.made.set(page, { version, bitmap });
    this.trim();
    this.changes += 1;
    for (const listener of [...this.listeners]) listener();
  }
}

function fit({ width, height }: { width: number; height: number }) {
  const scale = Math.min(1, THUMBNAIL_SIDE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
