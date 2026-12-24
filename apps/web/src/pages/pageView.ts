import type { PixelPoint, PixelSize } from '@app/engine';
import type { Pages } from './pages.ts';

/**
 * A trial, behind a flag: every page one under another, like a document. Set
 * localStorage "webpaint:all-pages" to "on" and the status bar offers "All pages".
 */
export const ALL_PAGES_FLAG = 'webpaint:all-pages';

export function isAllPagesOffered(): boolean {
  try {
    return localStorage.getItem(ALL_PAGES_FLAG) === 'on';
  } catch {
    return false;
  }
}

export type PageViewMode = 'one' | 'all';

/** Between two pages of the column, in pixels of the pages. */
export const COLUMN_GAP = 32;

export interface ColumnSlot {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Column {
  readonly slots: readonly ColumnSlot[];
  readonly width: number;
  readonly height: number;
}

/** The pages one under another, each in the middle of the widest. */
export function columnOf(sizes: readonly PixelSize[], gap = COLUMN_GAP): Column {
  const width = Math.max(0, ...sizes.map((size) => size.width));
  let y = 0;
  const slots = sizes.map((size) => {
    const slot = {
      x: Math.round((width - size.width) / 2),
      y,
      width: size.width,
      height: size.height,
    };
    y += size.height + gap;
    return slot;
  });
  return { slots, width, height: Math.max(0, y - gap) };
}

/** The rest of the column round one of its pages: room the view may scroll into. */
export function roomAround(
  column: Column,
  index: number,
): { left: number; top: number; right: number; bottom: number } {
  const slot = column.slots[index];
  if (!slot) return { left: 0, top: 0, right: 0, bottom: 0 };
  return {
    left: slot.x,
    top: slot.y,
    right: column.width - slot.x - slot.width,
    bottom: column.height - slot.y - slot.height,
  };
}

/** The page of the column at a place given in pixels of the page `from`, or -1. */
export function slotAt(column: Column, from: number, at: PixelPoint): number {
  const origin = column.slots[from];
  if (!origin) return -1;
  const x = at.x + origin.x;
  const y = at.y + origin.y;
  return column.slots.findIndex(
    (slot) => x >= slot.x && x < slot.x + slot.width && y >= slot.y && y < slot.y + slot.height,
  );
}

/** What the column needs of the view. */
export interface ColumnView {
  readonly origin: { readonly x: number; readonly y: number };
  readonly scale: number;
  readonly height: number;
  setAround(room: { left: number; top: number; right: number; bottom: number }): void;
  /** Device pixels. */
  placeAt(x: number, y: number): void;
  keepZoom(): void;
}

/** One page, or all of them: which, and where the column is. */
export class PageView {
  private current: PageViewMode = 'one';
  private readonly listeners = new Set<() => void>();
  /** Where the top left of the column is, device pixels, as of the page `anchored`. */
  private columnAt = { x: 0, y: 0 };
  private anchored: unknown = null;

  constructor(
    private readonly pages: Pages,
    private readonly view: ColumnView,
  ) {
    pages.subscribe(() => {
      if (this.current === 'all') this.follow();
    });
  }

  get mode(): PageViewMode {
    return this.current;
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  column(): Column {
    const { pages } = this;
    return columnOf(pages.pages.map((page) => pages.sizeIn(page)));
  }

  setMode(mode: PageViewMode): void {
    if (mode === this.current) return;
    this.current = mode;
    const { view } = this;
    if (mode === 'all') {
      view.keepZoom();
      const slot = this.column().slots[this.pages.index]!;
      this.anchor(view.origin.x - slot.x * view.scale, view.origin.y - slot.y * view.scale);
    } else {
      this.anchored = null;
      view.setAround({ left: 0, top: 0, right: 0, bottom: 0 });
      view.placeAt(view.origin.x, view.origin.y);
    }
    for (const listener of [...this.listeners]) listener();
  }

  /** Once a frame: the column goes where the view has scrolled the page shown. */
  noteView(): void {
    if (this.current !== 'all' || this.anchored !== this.pages.current) return;
    const slot = this.column().slots[this.pages.index];
    if (!slot) return;
    const { view } = this;
    this.columnAt = {
      x: view.origin.x - slot.x * view.scale,
      y: view.origin.y - slot.y * view.scale,
    };
  }
  get columnOrigin(): { readonly x: number; readonly y: number } {
    return this.columnAt;
  }

  /** A press beside the page shown: on another page, that page is the one worked on. */
  pressBeside(at: PixelPoint): number {
    if (this.current !== 'all') return -1;
    const index = slotAt(this.column(), this.pages.index, at);
    return index === this.pages.index ? -1 : index;
  }

  /** Another page is shown: the column stays put, unless that page is out of sight. */
  private follow(): void {
    if (this.anchored === this.pages.current) {
      this.view.setAround(roomAround(this.column(), this.pages.index));
      return;
    }
    const { view } = this;
    const slot = this.column().slots[this.pages.index]!;
    const { x } = this.columnAt;
    let { y } = this.columnAt;
    const top = y + slot.y * view.scale;
    const bottom = top + slot.height * view.scale;
    if (bottom <= 0 || top >= view.height) y = 24 - slot.y * view.scale;
    this.anchor(x, y);
  }

  private anchor(x: number, y: number): void {
    const { view, pages } = this;
    this.anchored = pages.current;
    this.columnAt = { x, y };
    const column = this.column();
    const slot = column.slots[pages.index]!;
    view.setAround(roomAround(column, pages.index));
    view.placeAt(x + slot.x * view.scale, y + slot.y * view.scale);
  }
}
