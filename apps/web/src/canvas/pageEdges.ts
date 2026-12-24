import type { PageInfo } from '../state/store.ts';

/** What a press on an edge of the canvas area does. */
export type PageEdge = 'previous' | 'next' | 'add';

export const PAGE_EDGE_NAMES: Readonly<Record<PageEdge, string>> = {
  previous: 'Previous page',
  next: 'Next page',
  add: 'New page',
};

/** The attribute that marks an edge button, for the pointer code to find it under a press. */
export const PAGE_EDGE_ATTRIBUTE = 'data-page-edge';

export function pageEdgeUnder(target: EventTarget | null): PageEdge | null {
  if (!(target instanceof Element)) return null;
  const found = target.closest(`[${PAGE_EDGE_ATTRIBUTE}]`)?.getAttribute(PAGE_EDGE_ATTRIBUTE);
  return found === 'previous' || found === 'next' || found === 'add' ? found : null;
}

/** CSS pixels. A finger needs 44; wider than this is no easier to hit. */
export const EDGE_MIN = 44;
export const EDGE_MAX = 72;
/** Between the button and the side of the window, and between it and the page. */
const EDGE_GAP = 4;

export interface EdgeBox {
  /** Left side, CSS pixels from the left of the canvas area. */
  readonly x: number;
  readonly width: number;
  /** Over the picture: then it is a slim strip that can be seen through. */
  readonly isOverPage: boolean;
}

export interface EdgeLayout {
  readonly left: EdgeBox | null;
  readonly right: EdgeBox | null;
  /** What the right one does: the next page, or a new one after the last. */
  readonly rightEdge: 'next' | 'add';
}

/**
 * Where the two buttons go. In the space beside the page when there is room for a
 * whole button there; else at the very edge, over the page, as narrow as a finger.
 * Nothing on the left of the first page: there is nowhere to go, and a button that
 * does nothing would still take the taps meant for the picture.
 */
export function edgeLayout(
  page: PageInfo | null,
  area: { readonly width: number; readonly rightInset: number },
  picture: { readonly left: number; readonly right: number },
): EdgeLayout | null {
  if (!page || page.count < 2) return null;
  const end = area.width - area.rightInset;
  const box = (gutter: number, isLeft: boolean): EdgeBox => {
    const room = gutter - 2 * EDGE_GAP;
    if (room >= EDGE_MIN) {
      const width = Math.min(EDGE_MAX, room);
      return { x: isLeft ? EDGE_GAP : end - EDGE_GAP - width, width, isOverPage: false };
    }
    return { x: isLeft ? 0 : end - EDGE_MIN, width: EDGE_MIN, isOverPage: true };
  };
  return {
    left: page.index > 0 ? box(Math.max(0, picture.left), true) : null,
    right: box(Math.max(0, end - picture.right), false),
    rightEdge: page.index < page.count - 1 ? 'next' : 'add',
  };
}

const ICONS: Readonly<Record<PageEdge, string>> = {
  previous: 'M12 5l-5 5 5 5',
  next: 'M8 5l5 5-5 5',
  add: 'M10 4v12M4 10h12',
};

const SVG = 'http://www.w3.org/2000/svg';
const SVG_LOOK: Readonly<Record<string, string>> = {
  viewBox: '0 0 20 20',
  width: '22',
  height: '22',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': '2',
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
};

/** What the edge buttons ask of the view. */
export interface EdgeHost {
  /** A press other than one on these buttons is going on. */
  readonly isAtWork: boolean;
  /** From the keyboard. The pointer's presses go through the pointer code. */
  turn(edge: PageEdge): void;
}

/**
 * Large buttons at the left and right of the canvas area that turn the page. A tap or
 * a click on one turns it; a drag that starts on one is a stroke like any other (the
 * pointer code decides which it is). While a stroke goes on they are out of sight.
 */
export class PageEdges {
  private readonly box: HTMLElement;
  private readonly left: HTMLButtonElement;
  private readonly right: HTMLButtonElement;
  private readonly stop = new AbortController();
  private shown = '';

  constructor(
    host: HTMLElement,
    private readonly view: EdgeHost,
  ) {
    this.box = document.createElement('div');
    this.box.className = 'page-edges';
    this.box.hidden = true;
    this.left = this.button('previous');
    this.right = this.button('next');
    this.box.append(this.left, this.right);
    host.append(this.box);
  }

  private button(edge: PageEdge): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'page-edge';
    const mark = document.createElement('span');
    mark.className = 'page-edge-mark';
    mark.setAttribute('aria-hidden', 'true');
    button.append(mark);
    this.label(button, edge);
    button.addEventListener(
      'click',
      (event) => {
        // Only the keyboard's: a press of the pointer is the pointer code's, which
        // knows a tap from a stroke.
        if (event.detail !== 0) return;
        const which = pageEdgeUnder(button);
        if (which) this.view.turn(which);
      },
      { signal: this.stop.signal },
    );
    return button;
  }

  private label(button: HTMLButtonElement, edge: PageEdge): void {
    if (button.getAttribute(PAGE_EDGE_ATTRIBUTE) === edge) return;
    button.setAttribute(PAGE_EDGE_ATTRIBUTE, edge);
    button.setAttribute('aria-label', PAGE_EDGE_NAMES[edge]);
    button.title = edge === 'add' ? 'New page after this one' : PAGE_EDGE_NAMES[edge];
    const svg = document.createElementNS(SVG, 'svg');
    for (const [name, value] of Object.entries(SVG_LOOK)) svg.setAttribute(name, value);
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', ICONS[edge]);
    svg.append(path);
    button.firstElementChild!.replaceChildren(svg);
  }

  dispose(): void {
    this.stop.abort();
    this.box.remove();
  }

  /** Once a frame. Only what changed is written. */
  place(layout: EdgeLayout | null): void {
    const atWork = this.view.isAtWork;
    const key = JSON.stringify([layout, atWork]);
    if (key === this.shown) return;
    this.shown = key;
    this.box.hidden = layout === null;
    if (!layout) return;
    this.box.toggleAttribute('data-at-work', atWork);
    const hadFocus = document.activeElement === this.left;
    this.put(this.left, layout.left);
    this.label(this.right, layout.rightEdge);
    this.put(this.right, layout.right);
    // On the first page there is no Previous: the keyboard goes on to Next.
    if (hadFocus && this.left.hidden) this.right.focus();
  }

  private put(button: HTMLButtonElement, at: EdgeBox | null): void {
    // Out of the Tab order too: the first page has no Previous.
    button.hidden = at === null;
    if (!at) return;
    button.style.left = `${at.x}px`;
    button.style.width = `${at.width}px`;
    button.toggleAttribute('data-over-page', at.isOverPage);
  }
}
