import type { PixelSize } from '@app/engine';
import { Bitmap, PaintEngine, WHITE, point, rgba8 } from '@app/engine';
import { describe, expect, it } from 'vitest';
import type { CodecClient } from '@app/codecs';
import { KEPT_DRAWN_PAGES, Pages } from '../src/pages/pages.ts';
import { KEPT_THUMBNAILS, Thumbnails } from '../src/pages/thumbnails.ts';

const A4 = { width: 20, height: 30 };
const PDF = new Uint8Array([37, 80, 68, 70]);

/** A document of `count` pages of a PDF, each drawn in a color of its own. */
function setUp(count = 3) {
  const engine = new PaintEngine(new Bitmap(4, 4, WHITE), { settings: { tool: 'pencil' } });
  const loads: number[] = [];
  const edits: number[] = [];
  const pages = new Pages({
    engine,
    load: (_, { index, pageSize }) => {
      loads.push(index);
      const bitmap = new Bitmap(pageSize.width * 2, pageSize.height * 2, rgba8(index, 0, 0));
      return Promise.resolve({ bitmap, renderScale: 2 });
    },
    settle: () => Promise.resolve(true),
    onTurned: () => undefined,
    onEdited: () => {
      edits.push(1);
    },
  });
  const sizes: PixelSize[] = Array.from({ length: count }, () => A4);
  const first = new Bitmap(40, 60, rgba8(0, 0, 0));
  pages.resetToPdf(PDF, sizes, 0, first, 2);
  const draw = (x = 5, y = 5): void => {
    engine.beginStroke(point(x, y));
    engine.endStroke();
    pages.noteEdit();
  };
  const goTo = (index: number) => pages.goTo(pages.pages[index]!);
  const shownIndex = (): number => engine.canvas.pixelAt(30, 30)! & 255;
  return { engine, pages, loads, edits, draw, goTo, shownIndex };
}

describe('A document of pages', () => {
  it('draws a page of its PDF the first time it is shown, and not again', async () => {
    const { pages, loads, goTo, shownIndex } = setUp();
    expect(loads).toEqual([]);
    await goTo(2);
    expect(shownIndex()).toBe(2);
    await goTo(0);
    await goTo(2);
    expect(loads).toEqual([2]);
    expect(pages.index).toBe(2);
  });

  it('keeps the history of each page: Undo on page 1 after page 3 takes back page 1', async () => {
    const { engine, pages, draw, goTo } = setUp();
    draw();
    await goTo(2);
    draw();
    draw(9, 9);
    expect(engine.undoStack.undoCount).toBe(2);
    await goTo(0);
    expect(engine.undoStack.undoCount).toBe(1);
    await pages.undo();
    expect(engine.undoStack.undoCount).toBe(0);
    expect(engine.undoStack.redoCount).toBe(1);
    await goTo(2);
    expect(engine.undoStack.undoCount, 'page 3 is as it was').toBe(2);
  });

  it('adds, duplicates, moves and deletes pages, each a step Undo takes back', async () => {
    const { pages } = setUp();
    const [a, b, c] = pages.pages;
    await pages.addPage('same');
    const added = pages.current;
    expect(pages.pages).toEqual([a, added, b, c]);
    await pages.duplicate();
    const copy = pages.current;
    expect(pages.pages).toEqual([a, added, copy, b, c]);
    await pages.move(copy, 4);
    expect(pages.pages).toEqual([a, added, b, c, copy]);
    await pages.delete();
    expect(pages.pages).toEqual([a, added, b, c]);
    expect(pages.current, 'the page before it comes in').toBe(c);
    expect(pages.undoName()).toBe('Delete page');
    await pages.undo();
    expect(pages.pages).toEqual([a, added, b, c, copy]);
    expect(pages.current).toBe(copy);
    await pages.undo();
    await pages.undo();
    await pages.undo();
    expect(pages.pages).toEqual([a, b, c]);
    expect(pages.current).toBe(a);
    expect(pages.redoName()).toBe('Add page');
    await pages.redo();
    expect(pages.pages).toEqual([a, added, b, c]);
  });

  it('tells its listeners once a step is in the history, so that Undo can be pressed at once', async () => {
    const { pages } = setUp();
    const seen: (string | null)[] = [];
    pages.subscribe(() => {
      seen.push(pages.undoName());
    });
    await pages.addPage('same');
    expect(seen.at(-1)).toBe('Add page');
    const redone: (string | null)[] = [];
    pages.subscribe(() => {
      redone.push(pages.redoName());
    });
    await pages.undo();
    expect(redone.at(-1)).toBe('Add page');
    await pages.redo();
    expect(seen.at(-1)).toBe('Add page');
  });

  it('takes back what was drawn on an added page before the page itself', async () => {
    const { engine, pages, draw, goTo } = setUp();
    await pages.addPage('letter');
    const added = pages.current;
    expect(engine.canvas.width).toBe(1224);
    draw();
    await goTo(0);
    // The newest step is on the added page: Undo goes there and takes it back.
    expect(pages.undoName()).toBe('Pencil');
    await pages.undo();
    expect(pages.current).toBe(added);
    expect(engine.undoStack.undoCount).toBe(0);
    await pages.undo();
    expect(pages.pages).not.toContain(added);
    // Redo in the order they were done.
    await pages.redo();
    expect(pages.current).toBe(added);
    expect(pages.redoName()).toBe('Pencil');
    await pages.redo();
    expect(engine.undoStack.undoCount).toBe(1);
  });

  it('forgets the list steps taken back once something new is drawn', async () => {
    const { pages, draw } = setUp();
    await pages.addPage('same');
    await pages.undo();
    expect(pages.redoName()).toBe('Add page');
    draw();
    expect(pages.redoName()).toBeNull();
  });

  it('holds few pages that can be drawn again, and every page drawn on', async () => {
    const { pages, draw, goTo, loads } = setUp(12);
    await goTo(1);
    draw();
    for (let index = 2; index < 12; index++) await goTo(index);
    expect(pages.drawnCount).toBe(1 + 1 + KEPT_DRAWN_PAGES);
    await goTo(1);
    expect(
      loads.filter((index) => index === 1),
      'the page drawn on was kept',
    ).toEqual([1]);
    await goTo(2);
    expect(
      loads.filter((index) => index === 2),
      'an old one is drawn again',
    ).toEqual([2, 2]);
  });

  it('plans the file: pages as they were copied, the others as pictures', async () => {
    const { pages, draw, goTo } = setUp(4);
    await goTo(1);
    draw();
    await goTo(3);
    await pages.rotate();
    await pages.addPage('a4');
    await goTo(0);
    const plan = pages.plan(1, undefined, (picture) => picture);
    expect(plan.sources).toEqual([{ data: PDF, pageCount: 4 }]);
    const [p0, p1, p2, p3, p4] = plan.pages;
    expect(p0).toEqual({ kind: 'copy', source: 0, index: 0, quarterTurns: 0 });
    expect(p1).toMatchObject({ kind: 'picture', size: A4, replaces: { source: 0, index: 1 } });
    expect(p1?.kind === 'picture' && p1.bitmap?.width).toBe(40);
    expect(p2).toEqual({ kind: 'copy', source: 0, index: 2, quarterTurns: 0 });
    expect(p3).toEqual({ kind: 'copy', source: 0, index: 3, quarterTurns: 1 });
    expect(p4).toMatchObject({ kind: 'picture', size: { width: 595.28, height: 841.89 } });
    // The page shown is the picture the call is made with, when it is one.
    const smaller = pages.plan(0.5, undefined, (picture) => picture);
    expect(smaller.pages[0]).toMatchObject({ kind: 'picture', size: A4 });
    expect(smaller.pages[0]).not.toHaveProperty('bitmap');
  });

  it('keeps an edited page at its size in points, also turned', async () => {
    const { pages, draw } = setUp(1);
    draw();
    await pages.rotate();
    expect(pages.pointsOf(pages.current)).toEqual({ width: 30, height: 20 });
  });

  it('gives the project pixels only of the pages drawn on', async () => {
    const { pages, draw, goTo } = setUp(3);
    await goTo(1);
    draw();
    const [first, second, third] = pages.documentPages();
    expect(first).toMatchObject({ isEdited: false, origin: { index: 0, renderScale: 2 } });
    expect(first?.rendered).toBeUndefined();
    expect(second?.isEdited).toBe(true);
    expect(second?.rendered?.width).toBe(40);
    expect(third?.rendered).toBeUndefined();
  });

  it('takes the last of the pages asked for while one is drawn', async () => {
    const { pages, loads } = setUp(5);
    await Promise.all([1, 2, 3].map((index) => pages.goTo(pages.pages[index]!)));
    expect(pages.index).toBe(3);
    expect(loads).toEqual([1, 3]);
  });
});

describe('The pictures of the pages', () => {
  it('are made of the pages in view, and few are kept of the others', async () => {
    const { pages } = setUp(KEPT_THUMBNAILS + 30);
    const asked: number[] = [];
    const client = {
      pdfThumbnail: ([, index]: readonly [unknown, number]) => {
        asked.push(index);
        return Promise.resolve({ bitmap: new Bitmap(8, 10, WHITE) });
      },
      dispose: () => undefined,
    } as unknown as CodecClient;
    const thumbnails = new Thumbnails(pages, () => client);
    const all = pages.pages;
    const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
    for (const page of all.slice(0, 3)) thumbnails.setInView(page, true);
    for (let i = 0; i < 10; i++) await settled();
    expect(thumbnails.of(all[0]!)?.width, 'the page drawn, from its pixels').toBe(40);
    expect(thumbnails.of(all[1]!)?.width).toBe(8);
    expect(thumbnails.of(all[3]!), 'out of view').toBeNull();
    expect(asked).toEqual([1, 2]);
    for (const page of all) thumbnails.setInView(page, true);
    for (let i = 0; i < 400; i++) await settled();
    for (const page of all.slice(0, -5)) thumbnails.setInView(page, false);
    for (const page of all.slice(-5)) thumbnails.setInView(page, true);
    expect(all.filter((page) => thumbnails.of(page)).length).toBeLessThanOrEqual(KEPT_THUMBNAILS);
    for (const page of all.slice(-5)) expect(thumbnails.of(page)).not.toBeNull();
  });
});
