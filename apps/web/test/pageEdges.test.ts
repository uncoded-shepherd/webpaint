import { describe, expect, it, vi } from 'vitest';
import type { EdgeLayout } from '../src/canvas/pageEdges.ts';
import {
  EDGE_MAX,
  EDGE_MIN,
  PageEdges,
  edgeLayout,
  pageEdgeUnder,
} from '../src/canvas/pageEdges.ts';

const AREA = { width: 800, rightInset: 0 };

describe('Where the page buttons go', () => {
  it('Nowhere with one page, or none', () => {
    expect(edgeLayout(null, AREA, { left: 100, right: 700 })).toBeNull();
    expect(edgeLayout({ index: 0, count: 1 }, AREA, { left: 100, right: 700 })).toBeNull();
  });

  it('No Previous on the first page; the last page has New page on the right', () => {
    const first = edgeLayout({ index: 0, count: 3 }, AREA, { left: 100, right: 700 })!;
    expect(first.left).toBeNull();
    expect(first.right).not.toBeNull();
    expect(first.rightEdge).toBe('next');
    const middle = edgeLayout({ index: 1, count: 3 }, AREA, { left: 100, right: 700 })!;
    expect(middle.left).not.toBeNull();
    expect(middle.rightEdge).toBe('next');
    expect(edgeLayout({ index: 2, count: 3 }, AREA, { left: 100, right: 700 })!.rightEdge).toBe(
      'add',
    );
  });

  it('Beside the page when a whole button fits there, never wider than it needs', () => {
    const { left, right } = edgeLayout({ index: 1, count: 3 }, AREA, { left: 300, right: 500 })!;
    expect(left).toEqual({ x: 4, width: EDGE_MAX, isOverPage: false });
    expect(right).toEqual({ x: 800 - 4 - EDGE_MAX, width: EDGE_MAX, isOverPage: false });
    const narrow = edgeLayout({ index: 1, count: 3 }, AREA, { left: 52, right: 748 })!;
    expect(narrow.left).toEqual({ x: 4, width: EDGE_MIN, isOverPage: false });
    expect(narrow.left!.x + narrow.left!.width, 'clear of the page').toBeLessThanOrEqual(52);
    expect(narrow.right!.x, 'clear of the page').toBeGreaterThanOrEqual(748);
  });

  it('Over the edge of the page, as wide as a finger, when there is no room beside it', () => {
    const { left, right } = edgeLayout({ index: 1, count: 3 }, AREA, { left: 24, right: 776 })!;
    expect(left).toEqual({ x: 0, width: EDGE_MIN, isOverPage: true });
    expect(right).toEqual({ x: 800 - EDGE_MIN, width: EDGE_MIN, isOverPage: true });
    // A page larger than the view: its edges are outside it.
    const zoomed = edgeLayout({ index: 1, count: 3 }, AREA, { left: -900, right: 2400 })!;
    expect(zoomed.left).toEqual({ x: 0, width: EDGE_MIN, isOverPage: true });
  });

  it('Keeps clear of the scroll bar at the right', () => {
    const area = { width: 800, rightInset: 14 };
    const wide = edgeLayout({ index: 1, count: 3 }, area, { left: 300, right: 500 })!;
    expect(wide.right!.x + wide.right!.width).toBe(800 - 14 - 4);
    const over = edgeLayout({ index: 1, count: 3 }, area, { left: -10, right: 900 })!;
    expect(over.right!.x + over.right!.width).toBe(800 - 14);
  });
});

describe('The page buttons', () => {
  const make = () => {
    const host = document.createElement('div');
    document.body.append(host);
    const turn = vi.fn();
    const view = { isAtWork: false, turn };
    const edges = new PageEdges(host, view);
    const buttons = () => [...host.querySelectorAll<HTMLButtonElement>('.page-edge')];
    const named = (name: string) =>
      buttons().find((button) => button.getAttribute('aria-label') === name)!;
    return { host, edges, view, turn, buttons, named };
  };
  const at = (index: number, count = 3): EdgeLayout =>
    edgeLayout({ index, count }, AREA, { left: 300, right: 500 })!;

  it('Are not there with one page', () => {
    const { host, edges } = make();
    edges.place(null);
    expect(host.querySelector<HTMLElement>('.page-edges')!.hidden).toBe(true);
  });

  it('Are buttons with names; Previous is gone on the first page', () => {
    const { edges, buttons, named } = make();
    edges.place(at(0));
    expect(buttons().map((button) => button.getAttribute('aria-label'))).toEqual([
      'Previous page',
      'Next page',
    ]);
    expect(named('Previous page').hidden).toBe(true);
    expect(named('Next page').hidden).toBe(false);
    expect(named('Next page').style.width).toBe(`${EDGE_MAX}px`);
    edges.place(at(1));
    expect(named('Previous page').hidden).toBe(false);
    edges.place(at(2));
    expect(named('New page').hidden).toBe(false);
    expect(pageEdgeUnder(named('New page').firstElementChild)).toBe('add');
  });

  it('Enter turns the page; a click of the pointer is left to the pointer code', () => {
    const { edges, turn, named } = make();
    edges.place(at(1));
    named('Next page').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    expect(turn).toHaveBeenCalledWith('next');
    named('Previous page').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(turn).toHaveBeenCalledTimes(1);
  });

  it('Go out of sight while a stroke goes on', () => {
    const { host, edges, view } = make();
    edges.place(at(1));
    const box = host.querySelector('.page-edges')!;
    expect(box.hasAttribute('data-at-work')).toBe(false);
    view.isAtWork = true;
    edges.place(at(1));
    expect(box.hasAttribute('data-at-work')).toBe(true);
  });

  it('The keyboard goes on to Next when Previous goes away', () => {
    const { edges, named } = make();
    edges.place(at(1));
    named('Previous page').focus();
    edges.place(at(0));
    expect(document.activeElement).toBe(named('Next page'));
  });
});
