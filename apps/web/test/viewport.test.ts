import { pixelRect } from '@app/engine';
import { describe, expect, it } from 'vitest';
import { Viewport, ZOOM_STEPS, nextZoomIn, nextZoomOut } from '../src/canvas/viewport.ts';

const view = (width = 800, height = 600, dpr = 1, size = { width: 1280, height: 800 }) => {
  const viewport = new Viewport(size);
  viewport.resize(width * dpr, height * dpr, dpr);
  return viewport;
};

describe('Zoom steps', () => {
  it('Walk 25% to 1600% and stop at the ends', () => {
    let zoom = 0.25;
    const seen = [zoom];
    while (nextZoomIn(zoom) !== zoom) seen.push((zoom = nextZoomIn(zoom)));
    expect(seen).toEqual([...ZOOM_STEPS]);
    expect(nextZoomOut(0.25)).toBe(0.25);
    expect(nextZoomIn(0.81)).toBe(1);
    expect(nextZoomOut(0.81)).toBe(0.5);
  });
});

describe('Viewport', () => {
  it('Every canvas pixel is found under the middle of where it is shown', () => {
    for (const dpr of [1, 1.25, 2]) {
      for (const zoom of [1, 1.5, 4, 16]) {
        const viewport = view(800, 600, dpr);
        viewport.zoomAt(zoom, 311 * dpr, 97 * dpr);
        for (const at of [
          { x: 0, y: 0 },
          { x: 640, y: 400 },
          { x: 1279, y: 799 },
        ]) {
          const css = (start: number, origin: number) =>
            ((start + 0.5) * viewport.scale + origin) / dpr;
          expect(
            viewport.toCanvas(css(at.x, viewport.originX), css(at.y, viewport.originY)),
            `${at.x},${at.y} at ${zoom} and dpr ${dpr}`,
          ).toEqual(at);
        }
      }
    }
  });

  it('The origin is always a whole device pixel, or hard pixels shimmer', () => {
    const viewport = view(801, 601, 2);
    for (const step of [0.31, 1.7, 3, 0.9, 12]) {
      viewport.zoomAt(step, 123.4, 56.7);
      viewport.panBy(0.3, 7.7);
      expect(Number.isInteger(viewport.originX) && Number.isInteger(viewport.originY)).toBe(true);
    }
  });

  it('Zooming keeps the pixel under the pointer', () => {
    const viewport = view();
    viewport.zoomAt(4, 400, 300);
    const before = viewport.toCanvas(250, 130);
    viewport.zoomAt(8, 250, 130);
    expect(viewport.toCanvas(250, 130)).toEqual(before);
  });

  it('Fit shows all of a large picture and never blows a small one up', () => {
    const large = view();
    large.fit();
    const shown = large.toDevice(pixelRect(0, 0, 1280, 800));
    expect(shown.x).toBeGreaterThanOrEqual(0);
    expect(shown.y).toBeGreaterThanOrEqual(0);
    expect(shown.x + shown.width).toBeLessThanOrEqual(800);
    const small = view(800, 600, 1, { width: 32, height: 32 });
    small.fit();
    expect(small.zoom).toBe(1);
  });

  it('A picture can never be pushed out of sight', () => {
    const viewport = view();
    viewport.zoomAt(2);
    for (const [dx, dy] of [
      [99999, 99999],
      [-99999, -99999],
    ] as const) {
      viewport.panBy(dx, dy);
      const box = viewport.toDevice(pixelRect(0, 0, 1280, 800));
      expect(box.x < 800 && box.x + box.width > 0).toBe(true);
      expect(box.y < 600 && box.y + box.height > 0).toBe(true);
    }
  });

  it('Many small pans add up to one large one', () => {
    const viewport = view();
    viewport.zoomAt(4);
    const { originX, originY } = viewport;
    for (let i = 0; i < 90; i++) viewport.panBy(1 / 3, -0.1);
    expect(viewport.originX - originX).toBe(30);
    expect(viewport.originY - originY).toBe(-9);
  });

  it('A dirty rect covers every device pixel it touches', () => {
    const viewport = view();
    viewport.zoomAt(0.3);
    const all = viewport.toDevice(pixelRect(0, 0, 1280, 800));
    const one = viewport.toDevice(pixelRect(77, 91, 1, 1));
    expect(one.width).toBeGreaterThanOrEqual(1);
    expect(one.x).toBeGreaterThanOrEqual(all.x);
  });

  it('The scroll bars report a part of the whole, and take it back', () => {
    const viewport = view();
    viewport.zoomAt(4);
    const range = viewport.scrollRange('x')!;
    expect(range.start).toBeGreaterThan(0);
    expect(range.start + range.length).toBeLessThan(1);
    viewport.scrollTo('x', 0);
    expect(viewport.scrollRange('x')!.start).toBeCloseTo(0);
    viewport.zoomAt(0.25);
    expect(viewport.scrollRange('x'), 'nothing to scroll').toBeNull();
  });
});
