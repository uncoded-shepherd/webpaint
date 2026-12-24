import { describe, expect, it } from 'vitest';
import { columnOf, roomAround, slotAt } from '../src/pages/pageView.ts';
import { Viewport } from '../src/canvas/viewport.ts';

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
