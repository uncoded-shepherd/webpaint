import { describe, expect, it } from 'vitest';
import type { DirtyRect, Rgba8 } from '../src/index.ts';
import {
  BLACK,
  Bitmap,
  CLEAR,
  COLOUR_BLACK,
  DEFAULT_TEXT_STYLE,
  PaintEngine,
  WHITE,
  alphaOf,
  blueOf,
  greenOf,
  pixelRect,
  redOf,
  rgba8,
  selectionArea,
  selectionContains,
} from '../src/index.ts';
import { SprayRandom } from '../src/pixels/sprayRandom.ts';
import { at, blockText, countWhere, engineWith, sameOutside, sweep } from './helpers.ts';
import { anyOf, colorAtHalf, drawn, errors, letterD, letterE, line, over } from './scenes.ts';

const RED = rgba8(200, 30, 30);
const CREAM = rgba8(240, 235, 215);
const GREY = rgba8(128, 128, 128);

/** Lines that cross and fence in parts of the page, and a d and an e. */
const drawing = (colour: Rgba8, wide: number): Bitmap =>
  drawn(130, 100, [
    {
      colour,
      area: anyOf(
        line(8, 15, 122, 29, wide),
        line(15, 92, 112, 8, wide),
        line(61, 4, 66, 96, wide),
        line(8, 75.5, 122, 75.5, wide),
        letterD(32, 50, 9, wide),
        letterE(98, 50, 9, wide),
      ),
    },
  ]);

/** Everything the page's color, gone. */
function cleared(picture: Bitmap): PaintEngine {
  const engine = new PaintEngine(picture.clone());
  expect(engine.removeBackground().applied).toBe(true);
  engine.clearClosedAreas();
  return engine;
}
const many = (bitmap: Bitmap, other: Bitmap, off: number): number =>
  errors(bitmap, other).filter((error) => error > off).length;

describe('Closed-in areas', () => {
  const picture = over(drawing(BLACK, 3), WHITE);

  it('Areas the corners do not reach stay, and are counted and marked', () => {
    const engine = new PaintEngine(picture.clone());
    expect(engine.closedAreas).toBeNull();
    engine.removeBackground();
    // The triangle of the crossing lines and the one below it, the d, the e.
    const { count, region } = engine.closedAreas!;
    expect(count).toBe(4);
    for (const [x, y] of [
      [32, 50],
      [98, 46],
      [75, 30],
      [55, 68],
    ] as const) {
      expect(engine.canvas.pixelAt(x, y), `${x}, ${y}`).toBe(WHITE);
      expect(selectionContains(region, at(x, y)), `${x}, ${y}`).toBe(true);
    }
    expect(selectionContains(region, at(1, 1))).toBe(false);
    expect(countWhere(engine.canvas, (p) => p === WHITE)).toBeGreaterThan(400);
  });

  it('Clearing them is part of the same step, and undo and redo take it as one', () => {
    const engine = new PaintEngine(picture.clone());
    engine.removeBackground();
    engine.clearClosedAreas();
    expect(countWhere(engine.canvas, (p) => p === WHITE)).toBe(0);
    expect(engine.closedAreas).toBeNull();
    expect(engine.undoStack.undoCount).toBe(1);
    expect(engine.undoStack.undoActionName).toBe('Remove background');
    const after = engine.canvas.clone();
    engine.undo();
    expect(engine.canvas.equals(picture)).toBe(true);
    engine.redo();
    expect(engine.canvas.equals(after)).toBe(true);
  });

  it('A point clears only the area it is in; one by one ends where all at once does', () => {
    const engine = new PaintEngine(picture.clone());
    engine.removeBackground();
    expect(engine.clearClosedAreas(at(1, 1))).toBeNull();
    expect(engine.closedAreas!.count).toBe(4);
    [at(32, 50), at(98, 46), at(75, 30), at(55, 68)].forEach((point, index) => {
      const before = engine.canvas.clone();
      const dirty = engine.clearClosedAreas(point);
      expect(engine.canvas.pixelAt(point.x, point.y)).toBe(CLEAR);
      expect(sameOutside(engine.canvas, before, dirty), `area ${index}`).toBe(true);
      expect(engine.closedAreas?.count ?? 0).toBe(3 - index);
      expect(engine.undoStack.undoCount).toBe(1);
    });
    expect(engine.canvas.equals(cleared(picture).canvas)).toBe(true);
    engine.undo();
    expect(engine.canvas.equals(picture)).toBe(true);
  });

  it('Specks count as one, and go as one', () => {
    const engine = engineWith({}, 80, 60);
    engine.canvas.fill(pixelRect(10, 10, 60, 40), RED);
    engine.canvas.fill(pixelRect(20, 20, 12, 12), WHITE);
    for (let x = 40; x < 64; x += 4) engine.canvas.fill(pixelRect(x, 24, 2, 2), WHITE);
    engine.removeBackground();
    expect(engine.closedAreas).toMatchObject({ count: 2 });
    engine.clearClosedAreas(at(44, 24));
    expect(engine.closedAreas).toMatchObject({ count: 1 });
    expect(engine.canvas.pixelAt(60, 25)).toBe(CLEAR);
    expect(engine.canvas.pixelAt(25, 25)).toBe(WHITE);
    engine.clearClosedAreas(at(25, 25));
    expect(countWhere(engine.canvas, (p) => p === RED)).toBe(60 * 40 - 144 - 24);
    expect(engine.closedAreas).toBeNull();
  });

  it('They are over with any other step, and out of the way of a selection', () => {
    const fresh = (): PaintEngine => {
      const engine = new PaintEngine(picture.clone(), { settings: { tool: 'select' } });
      engine.removeBackground();
      expect(engine.closedAreas).not.toBeNull();
      return engine;
    };
    const kept = fresh();
    const before = kept.canvas.clone();
    kept.keepClosedAreas();
    expect(kept.closedAreas).toBeNull();
    expect(kept.clearClosedAreas()).toBeNull();
    expect(kept.canvas.equals(before)).toBe(true);

    const undone = fresh();
    undone.undo();
    undone.redo();
    expect(undone.closedAreas).toBeNull();

    const painted = fresh();
    painted.invertColours();
    expect(painted.closedAreas).toBeNull();

    const selected = fresh();
    sweep(selected, at(2, 2), at(20, 20));
    expect(selected.closedAreas).toBeNull();
    selected.deselect();
    expect(selected.closedAreas).not.toBeNull();

    const opened = fresh();
    opened.reset(new Bitmap(130, 100));
    expect(opened.closedAreas).toBeNull();
  });

  it('A text box that the step made pixels comes back with it, and is still one step', () => {
    const style = { ...DEFAULT_TEXT_STYLE, pointSize: 24, colour: COLOUR_BLACK };
    const textObjects = [
      { id: 'a', frame: pixelRect(50, 34, 30, 30), runs: [{ text: 'D', style }] },
      { id: 'b', frame: pixelRect(2, 34, 26, 30), runs: [{ text: 'e', style }] },
    ];
    const engine = new PaintEngine(picture.clone(), { textObjects, textRasterizer: blockText });
    const plain = new PaintEngine(engine.renderedCanvas());
    for (const each of [engine, plain]) {
      each.removeBackground();
      const before = each.renderedCanvas();
      const dirty = each.clearClosedAreas();
      expect(sameOutside(each.renderedCanvas(), before, dirty)).toBe(true);
    }
    expect(engine.renderedCanvas().equals(plain.renderedCanvas())).toBe(true);
    expect(engine.undoStack.undoCount).toBe(1);
    engine.undo();
    expect(engine.canvas.equals(picture)).toBe(true);
    expect(engine.textObjects).toEqual(textObjects);
  });

  it('A page that is clear in the corners has no closed-in areas of nothing', () => {
    const engine = engineWith({}, 60, 60, CLEAR);
    engine.canvas.fill(pixelRect(10, 0, 50, 50), WHITE);
    engine.canvas.fill(pixelRect(20, 10, 30, 30), RED);
    engine.canvas.fill(pixelRect(25, 15, 8, 8), CLEAR);
    engine.canvas.fill(pixelRect(38, 15, 8, 8), WHITE);
    engine.removeBackground();
    expect(engine.closedAreas!.count).toBe(1);
    expect(selectionArea(engine.closedAreas!.region)).toBe(64);
  });
});

describe('Soft edges of what is left', () => {
  // Laid over any color it is to look like the same drawing made there.
  it.each([
    ['black on white', BLACK, WHITE],
    ['red on white', RED, WHITE],
    ['red on cream', RED, CREAM],
    ['orange on black', rgba8(250, 150, 20), BLACK],
  ])(
    'No fringe and no thinner lines, over dark or light: %s',
    { timeout: 30_000 },
    (_, ink, page) => {
      for (const wide of [2, 3, 4, 7]) {
        const truth = drawing(ink, wide);
        const { canvas } = cleared(over(truth, page));
        // Two may be in the tip of a wedge between thick lines, where no page is left.
        for (const ground of [BLACK, WHITE, rgba8(20, 60, 90)]) {
          expect(many(over(canvas, ground), over(truth, ground), 22), `${wide} px`).toBeLessThan(3);
        }
        expect(many(over(canvas, page), over(truth, page), 16), `${wide} px, as it was`).toBe(0);
      }
    },
  );

  it('A line one pixel wide keeps its strength along its length', () => {
    const truth = drawn(120, 60, [{ colour: BLACK, area: line(8, 12, 112, 41, 1) }]);
    const { canvas } = cleared(over(truth, WHITE));
    expect(many(over(canvas, WHITE), over(truth, WHITE), 8)).toBe(0);
    // No pixel is all ink here, so the color can only be guessed from the strongest.
    expect(many(over(canvas, BLACK), over(truth, BLACK), 25)).toBe(0);
    expect(many(over(over(truth, WHITE), BLACK), over(truth, BLACK), 60)).toBeGreaterThan(100);
  });

  it('Hard edges stay hard', () => {
    const engine = engineWith({}, 80, 60);
    engine.canvas.fill(pixelRect(10, 10, 30, 30), RED);
    engine.canvas.fill(pixelRect(20, 20, 30, 30), GREY);
    // A pale band round black, three pixels wide: its own color, not a mix.
    engine.canvas.fill(pixelRect(56, 10, 18, 30), rgba8(190, 190, 190));
    engine.canvas.fill(pixelRect(59, 13, 12, 24), BLACK);
    for (let i = 0; i < 12; i++) engine.canvas.setPixel(8 + i, 55 - i, BLACK);
    const kept = engine.canvas.clone();
    engine.removeBackground();
    kept.words.forEach((pixel, i) => {
      expect(engine.canvas.words[i]).toBe(pixel === WHITE ? CLEAR : pixel);
    });
  });

  /** Pixels with much of a white page left in them, on black. */
  const pale = (bitmap: Bitmap, from: number): number =>
    countWhere(bitmap, (pixel) => Math.min(redOf(pixel), greenOf(pixel), blueOf(pixel)) > from);

  it.each([
    ['red', RED],
    ['blue', rgba8(36, 87, 214)],
    ['orange', rgba8(240, 160, 32)],
  ])('No fringe where a JPEG blurred the color more than the light: %s', (_, ink) => {
    const picture = colorAtHalf(over(drawing(ink, 4), WHITE));
    const { canvas } = cleared(picture);
    expect(pale(picture, 160)).toBeGreaterThan(1000);
    expect(pale(canvas, 160)).toBeLessThan(3);
  });

  it('No pale dots along a blurred edge with grain, as in a photo', () => {
    const random = new SprayRandom(7);
    const picture = new Bitmap(160, 400, WHITE);
    for (let y = 0; y < 400; y++) {
      for (let x = 0; x < 160; x++) {
        const into = (x - 90 - y * 0.02) / 1.25;
        const isCoat = y >= 10 && y < 390 && x < 150;
        const share = isCoat ? 1 / (1 + Math.exp(-1.7 * into)) : 0;
        const level = 246 - 196 * share + (random.unitInterval() - 0.5) * 6;
        picture.setPixel(x, y, rgba8(Math.round(level), Math.round(level), Math.round(level)));
      }
    }
    const engine = new PaintEngine(picture);
    engine.removeBackground();
    expect(pale(engine.canvas, 130)).toBeLessThan(5);
    // And the coat has no holes.
    for (let y = 14; y < 386; y++) {
      for (let x = 105; x < 146; x++) expect(alphaOf(engine.canvas.pixelAt(x, y)!)).toBe(255);
    }
  });

  it('Shading that runs on is no edge, however dark it ends', () => {
    const engine = engineWith({}, 160, 80);
    engine.canvas.fill(pixelRect(100, 10, 40, 60), BLACK);
    for (let i = 0; i < 21; i++) {
      const level = 255 - 12 * (i + 1);
      engine.canvas.fill(pixelRect(100 + i, 10, 1, 60), rgba8(level, level, level));
    }
    const kept = engine.canvas.clone();
    engine.removeBackground();
    expect(engine.canvas.pixelAt(101, 40)).toBe(CLEAR);
    for (let x = 102; x < 140; x++)
      expect(engine.canvas.pixelAt(x, 40), `${x}`).toBe(kept.pixelAt(x, 40));
  });

  it('Gray that touches black is not a mix with it', () => {
    const engine = engineWith({}, 60, 40);
    engine.canvas.fill(pixelRect(10, 10, 40, 20), GREY);
    engine.canvas.fill(pixelRect(30, 11, 10, 12), BLACK);
    engine.canvas.fill(pixelRect(30, 10, 10, 1), BLACK);
    const kept = engine.canvas.clone();
    engine.removeBackground();
    kept.words.forEach((pixel, i) => {
      expect(engine.canvas.words[i], `${i % 60}, ${Math.floor(i / 60)}`).toBe(
        pixel === WHITE ? CLEAR : pixel,
      );
    });
  });

  it('A second go finds nothing more to take', () => {
    const { canvas } = cleared(over(drawing(BLACK, 3), WHITE));
    const engine = new PaintEngine(canvas.clone());
    expect(engine.removeBackground().applied).toBe(false);
    expect(engine.canvas.equals(canvas)).toBe(true);
  });

  it('Instant Alpha and Make transparent take the page out of the edges too', () => {
    const truth = drawing(RED, 3);
    const engine = new PaintEngine(over(truth, WHITE));
    const { canvas: expected } = (() => {
      const other = new PaintEngine(over(truth, WHITE));
      other.removeBackground();
      return other;
    })();
    engine.updateSettings({ selectionTolerance: 24 });
    for (const [x, y] of [
      [1, 1],
      [128, 1],
      [1, 98],
      [128, 98],
    ] as const) {
      engine.selectInstantAlpha(at(x, y), 'add');
    }
    const before = engine.canvas.clone();
    const dirty = engine.makeSelectionTransparent();
    expect(sameOutside(engine.canvas, before, dirty)).toBe(true);
    expect(engine.canvas.equals(expected)).toBe(true);
    expect(engine.selection).toBeNull();
    expect(engine.undoStack.undoCount).toBe(1);
    engine.undo();
    expect(engine.canvas.equals(before)).toBe(true);
  });

  it('Make transparent takes exactly what a drawn marquee holds', () => {
    const engine = new PaintEngine(over(drawing(BLACK, 3), WHITE), {
      settings: { tool: 'select' },
    });
    const before = engine.canvas.clone();
    sweep(engine, at(20, 20), at(60, 70));
    const { bounds } = engine.selection!;
    const colourToo = engine;
    colourToo.selectInstantAlpha(at(1, 1), 'subtract');
    const area = engine.selection!;
    engine.makeSelectionTransparent();
    expect(sameOutside(engine.canvas, before, bounds)).toBe(true);
    for (let i = 0; i < before.words.length; i++) {
      const isIn = selectionContains(area, at(i % 130, Math.floor(i / 130)));
      expect(engine.canvas.words[i]).toBe(isIn ? CLEAR : before.words[i]);
    }
  });
});

describe('A photo and a picture that is partly clear', () => {
  /**
   * Somebody in a white shirt before a white wall: a dark outline round the shirt
   * on one side, shading into the wall on the other, and noise over all of it.
   */
  function photo(): Bitmap {
    const random = new SprayRandom(7, 3);
    const out = new Bitmap(200, 160);
    const grey = (x: number, y: number): readonly [number, number, number] => {
      const inBody = Math.hypot((x - 100) / 60, (y - 150) / 90);
      const inHead = Math.hypot(x - 100, y - 40);
      if (inHead < 22) return [205 - inHead, 160 - inHead, 130 - inHead];
      if (inBody < 0.85) return [250, 250, 250];
      if (inBody < 1) {
        // From the shirt's white into gray folds.
        const fold = ((inBody - 0.85) / 0.15) * (x < 100 ? 170 : 60);
        return [250 - fold, 250 - fold, 250 - fold * 0.9];
      }
      // Out of focus, the shade runs on into the wall for some twelve pixels.
      const away = Math.max(0, 1 - (inBody - 1) / 0.2) * (x < 100 ? 0 : 60);
      return [250 - away, 250 - away, 250 - away * 0.9];
    };
    for (let i = 0; i < out.words.length; i++) {
      const [r, g, b] = grey(i % 200, Math.floor(i / 200));
      const noise = (random.next()[1] % 7) - 3;
      const c = (v: number): number => Math.max(0, Math.min(255, Math.round(v + noise)));
      out.words[i] = rgba8(c(r), c(g), c(b));
    }
    return out;
  }

  it('A photo gets no holes: white in the middle stays, and so does every shade', () => {
    const picture = photo();
    const engine = new PaintEngine(picture.clone());
    engine.removeBackground();
    const { canvas } = engine;
    expect(canvas.pixelAt(100, 120)).toBe(picture.pixelAt(100, 120));
    expect(engine.closedAreas!.count).toBeGreaterThan(0);
    const { words, width } = canvas;
    const isGone = (x: number, y: number): boolean => (canvas.pixelAt(x, y) ?? 255 << 24) === CLEAR;
    let changed = 0;
    words.forEach((pixel, i) => {
      if (pixel === picture.words[i] || pixel === CLEAR) return;
      const [x, y] = [i % width, Math.floor(i / width)];
      changed++;
      let isNear = false;
      for (let dy = -4; dy <= 4; dy++)
        for (let dx = -4; dx <= 4; dx++) isNear ||= isGone(x + dx, y + dy);
      expect(isNear, `${x}, ${y}`).toBe(true);
    });
    // The side where the shade runs on: nothing there is a mix of wall and ink.
    let soft = 0;
    for (let y = 80; y < 150; y++) {
      for (let x = 130; x < 200; x++) {
        const alpha = alphaOf(canvas.pixelAt(x, y)!);
        if (alpha > 0 && alpha < 255) soft++;
      }
    }
    expect(soft).toBeLessThan(20);
    expect(changed).toBeLessThan(1500);
  });

  it('In a picture that is partly clear, what is soft already stays', () => {
    const truth = drawing(BLACK, 3);
    // The left half on nothing, the right on white.
    const picture = truth.clone();
    const page = over(truth, WHITE);
    for (let y = 0; y < 100; y++) {
      for (let x = 65; x < 130; x++) picture.setPixel(x, y, page.pixelAt(x, y)!);
    }
    const engine = cleared(picture);
    const near = errors(engine.canvas, truth);
    near.forEach((error, i) => {
      const x = i % 130;
      // The line down the middle stands where the two meet.
      if (Math.abs(x - 64) < 6) return;
      expect(error, `${x}, ${Math.floor(i / 130)}`).toBeLessThanOrEqual(24);
    });
  });
});

describe('What a clear says it changed', () => {
  it('Nothing outside the rect is touched, on pictures of any kind', () => {
    const random = new SprayRandom(11, 5);
    const below = (n: number): number => random.next()[1] % n;
    for (let round = 0; round < 60; round++) {
      const palette = [WHITE, WHITE, BLACK, RED, GREY, rgba8(200, 200, 200), CLEAR, 0x80000000];
      const picture = new Bitmap(70, 50);
      for (let i = 0; i < 12; i++) {
        const colour = palette[below(palette.length)]!;
        picture.fill(pixelRect(below(64), below(44), below(24) + 1, below(18) + 1), colour);
      }
      const engine = new PaintEngine(picture.clone());
      const check = (step: () => DirtyRect): void => {
        const before = engine.canvas.clone();
        const dirty = step();
        expect(sameOutside(engine.canvas, before, dirty), `round ${round}`).toBe(true);
      };
      check(() => engine.removeBackground().dirty);
      for (let i = 0; i < 6; i++) check(() => engine.clearClosedAreas(at(below(70), below(50))));
      check(() => engine.clearClosedAreas());
      check(() => engine.undo());
      expect(engine.canvas.equals(picture)).toBe(true);
    }
  });
});
