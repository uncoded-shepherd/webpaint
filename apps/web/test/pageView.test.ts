import { Bitmap, PaintEngine, WHITE, point, rgba8 } from '@app/engine';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ALL_PAGES_FLAG,
  PageView,
  columnOf,
  isAllPagesOffered,
  roomAround,
  slotAt,
} from '../src/pages/pageView.ts';
import type { ColumnView } from '../src/pages/pageView.ts';
import { Pages } from '../src/pages/pages.ts';
import { Viewport } from '../src/canvas/viewport.ts';

describe('All pages is a trial, off in a fresh browser', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('is offered only for the exact switch', () => {
    localStorage.clear();
    expect(isAllPagesOffered(), 'nothing stored: a fresh profile').toBe(false);
    for (const value of ['', 'off', 'true', '1', 'ON', ' on']) {
      localStorage.setItem(ALL_PAGES_FLAG, value);
      expect(isAllPagesOffered(), value).toBe(false);
    }
    localStorage.setItem(ALL_PAGES_FLAG, 'on');
    expect(isAllPagesOffered()).toBe(true);
  });

  it('never moves the view while it is One page', async () => {
    localStorage.clear();
    const engine = new PaintEngine(new Bitmap(4, 4, WHITE), { settings: { tool: 'pencil' } });
    const pages = new Pages({
      engine,
      load: (_, { pageSize }) =>
        Promise.resolve({
          bitmap: new Bitmap(pageSize.width, pageSize.height, rgba8(1, 0, 0)),
          renderScale: 1,
        }),
      settle: () => Promise.resolve(true),
      onTurned: () => undefined,
      onEdited: () => undefined,
    });
    pages.resetToPdf(new Uint8Array([37, 80, 68, 70]), three, 0, new Bitmap(200, 100, WHITE), 1);
    const calls: string[] = [];
    const view: ColumnView = {
      origin: { x: 10, y: 20 },
      scale: 1,
      height: 600,
      setAround: () => calls.push('setAround'),
      placeAt: () => calls.push('placeAt'),
      keepZoom: () => calls.push('keepZoom'),
    };
    const pageView = new PageView(pages, view);
    expect(pageView.mode).toBe('one');

    await pages.goTo(pages.pages[1]!);
    engine.beginStroke(point(1, 1));
    engine.endStroke();
    pages.noteEdit();
    await pages.addPage();
    await pages.goTo(pages.pages[0]!);
    pageView.noteView();
    expect(pageView.pressBeside({ x: 50, y: 400 }), 'a press below the page').toBe(-1);
    pageView.setMode('one');
    expect(calls, 'no code of the column ran').toEqual([]);
    expect(pageView.mode).toBe('one');
  });
});

const three = [
  { width: 200, height: 100 },
  { width: 300, height: 150 },
  { width: 100, height: 200 },
];

describe('All pages, one under another', () => {
  it('puts each page in the middle of the widest, a gap apart', () => {
    const column = columnOf(three, 10);
    expect(column.width).toBe(300);
    expect(column.height).toBe(100 + 10 + 150 + 10 + 200);
    expect(column.slots).toEqual([
      { x: 50, y: 0, width: 200, height: 100 },
      { x: 0, y: 110, width: 300, height: 150 },
      { x: 100, y: 270, width: 100, height: 200 },
    ]);
  });

  it('knows the rest of the column round a page', () => {
    const column = columnOf(three, 10);
    expect(roomAround(column, 0)).toEqual({ left: 50, top: 0, right: 50, bottom: 370 });
    expect(roomAround(column, 1)).toEqual({ left: 0, top: 110, right: 0, bottom: 210 });
    expect(roomAround(column, 9)).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });

  it('finds the page under a place given in pixels of the page shown', () => {
    const column = columnOf(three, 10);
    expect(slotAt(column, 0, { x: 10, y: 10 })).toBe(0);
    expect(slotAt(column, 0, { x: 10, y: 150 }), 'below the first page').toBe(1);
    expect(slotAt(column, 0, { x: 10, y: 105 }), 'in the gap').toBe(-1);
    expect(slotAt(column, 1, { x: 150, y: -50 }), 'above the second').toBe(0);
    expect(slotAt(column, 1, { x: 150, y: 200 })).toBe(2);
    expect(slotAt(column, 1, { x: 10, y: 200 }), 'beside the narrow third').toBe(-1);
  });
});

describe('The view with room round the picture', () => {
  const view = () => {
    const viewport = new Viewport({ width: 200, height: 100 });
    viewport.resize(400, 300, 1);
    viewport.fit();
    return viewport;
  };

  it('scrolls into the room, and no further', () => {
    const viewport = view();
    expect(viewport.scrollRange('y')).toBeNull();
    viewport.setAround({ left: 0, top: 0, right: 0, bottom: 600 });
    expect(viewport.scrollRange('y')).not.toBeNull();
    viewport.panTo(viewport.originX, -10_000);
    // The bottom of the room is at the bottom of the view, with the usual margin.
    expect(viewport.originY + (100 + 600) * viewport.scale).toBe(300 - 64);
    viewport.panTo(viewport.originX, 10_000);
    expect(viewport.originY).toBe(64);
  });

  it('scrolls to where the scroll bar says, over the whole column', () => {
    const viewport = view();
    viewport.setAround({ left: 0, top: 300, right: 0, bottom: 300 });
    viewport.scrollTo('y', 0);
    expect(viewport.originY).toBe(64 + 300);
    expect(viewport.scrollRange('y')!.start).toBeCloseTo(0);
    viewport.scrollTo('y', 1 - viewport.scrollRange('y')!.length);
    expect(viewport.originY + 400 * viewport.scale).toBe(300 - 64);
  });

  it('is as before without room', () => {
    const viewport = view();
    viewport.setAround({ left: 0, top: 0, right: 0, bottom: 0 });
    const { originX, originY } = viewport;
    viewport.panTo(-500, -500);
    expect([viewport.originX, viewport.originY]).toEqual([originX, originY]);
  });
});
