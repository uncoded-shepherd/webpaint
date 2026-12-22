import { describe, expect, it } from 'vitest';
import type { PixelRect, Rgba8, ToolSettings } from '../src/index.ts';
import {
  BLACK,
  Bitmap,
  CLEAR,
  PaintEngine,
  WHITE,
  alphaOf,
  blueOf,
  colourToPixel,
  greenOf,
  pixelRect,
  premultiply,
  rectFromCorners,
  redOf,
  rgba8,
} from '../src/index.ts';
import { pixelate } from '../src/image/pixelate.ts';
import { spotlight } from '../src/image/spotlight.ts';
import { boxBlur } from '../src/pixels/boxBlur.ts';
import { at, countWhere, drag, engineWith, hex, sameOutside, sweep } from './helpers.ts';

describe('Highlighter', () => {
  const highlighterEngine = (settings: Partial<ToolSettings> = {}): PaintEngine => {
    const engine = engineWith(
      {
        tool: 'highlighter',
        brushSize: 12,
        highlighterOpacity: 0.4,
        highlighterColour: null,
        ...settings,
      },
      120,
      60,
    );
    engine.colours = { ...engine.colours, foreground: hex('FFD400') };
    return engine;
  };

  it('Overlapping passes within one stroke do not darken', () => {
    const engine = highlighterEngine();
    drag(engine, [at(20, 30), at(100, 30), at(20, 30), at(100, 30)]);
    expect(engine.canvas.pixelAt(25, 30)).toBe(engine.canvas.pixelAt(60, 30));
    expect(new Set(engine.canvas.words).size, 'more than one tone in one stroke').toBe(2);
  });

  it('Highlighter is translucent: the content underneath survives', () => {
    const engine = highlighterEngine({ tool: 'pencil' });
    engine.colours = { ...engine.colours, foreground: hex('000000') };
    sweep(engine, at(20, 30), at(100, 30));
    engine.updateSettings({ tool: 'highlighter' });
    engine.colours = { ...engine.colours, foreground: hex('FFD400') };
    sweep(engine, at(20, 30), at(100, 30));
    // The black line is tinted, not erased.
    const overLine = engine.canvas.pixelAt(60, 30)!;
    const overPaper = engine.canvas.pixelAt(60, 26)!;
    expect(overLine).not.toBe(overPaper);
    expect(redOf(overLine)).toBeLessThan(redOf(overPaper));
  });

  it('A separate stroke does layer on top of the first', () => {
    const engine = highlighterEngine();
    sweep(engine, at(20, 30), at(100, 30));
    const first = engine.canvas.pixelAt(60, 30);
    sweep(engine, at(20, 30), at(100, 30));
    expect(engine.canvas.pixelAt(60, 30)).not.toBe(first);
  });

  it('A highlighter stroke undoes as one step', () => {
    const engine = highlighterEngine();
    const pristine = engine.canvas.clone();
    drag(engine, [at(20, 30), at(100, 30)]);
    expect(engine.undoStack.undoCount).toBe(1);
    expect(engine.undoStack.undoActionName).toBe('Highlighter');
    engine.undo();
    expect(engine.canvas.equals(pristine)).toBe(true);
  });

  it('Escape leaves no trace of a highlighter stroke', () => {
    const engine = highlighterEngine();
    const pristine = engine.canvas.clone();
    engine.beginStroke(at(20, 30));
    engine.continueStroke(at(100, 30));
    engine.cancelStroke();
    expect(engine.canvas.equals(pristine)).toBe(true);
    expect(engine.canUndo).toBe(false);
  });

  it('A highlighter marks a square nib along the drag and nothing else', () => {
    const engine = highlighterEngine();
    sweep(engine, at(20, 30), at(100, 30));
    const band = pixelRect(14, 24, 92, 12);
    expect(sameOutside(engine.canvas, new Bitmap(120, 60), band)).toBe(true);
    expect(countWhere(engine.canvas, (p) => p !== WHITE)).toBe(92 * 12);
  });

  it('The opacity sets how much of the ink shows, up to all of it', () => {
    const tone = (highlighterOpacity: number): number => {
      const engine = highlighterEngine({ highlighterOpacity });
      sweep(engine, at(20, 30), at(100, 30));
      return blueOf(engine.canvas.pixelAt(60, 30)!);
    };
    expect(tone(0.05)).toBe(255 - 13);
    expect(tone(1)).toBe(0);
  });
});

describe('Highlighter colour', () => {
  it('The highlighter keeps its own colour when the pen changes', () => {
    const engine = engineWith({ tool: 'highlighter', brushSize: 12 }, 40, 20);
    sweep(engine, at(5, 10), at(35, 10));
    const marked = engine.canvas.pixelAt(20, 10)!;
    // Yellow over white: red and green stay high, blue is pulled down.
    expect(redOf(marked), 'expected a yellow wash').toBeGreaterThan(200);
    expect(greenOf(marked)).toBeGreaterThan(200);
    expect(blueOf(marked), 'the highlighter followed the pen').toBeLessThan(redOf(marked) - 30);
  });

  it('Clearing the tool colour restores following the pair', () => {
    const engine = engineWith(
      { tool: 'highlighter', brushSize: 12, highlighterColour: null },
      40,
      20,
    );
    engine.colours = { ...engine.colours, foreground: hex('FF0000') };
    sweep(engine, at(5, 10), at(35, 10));
    const marked = engine.canvas.pixelAt(20, 10)!;
    expect(redOf(marked)).toBeGreaterThan(greenOf(marked) + 30);
    expect(redOf(marked)).toBeGreaterThan(blueOf(marked) + 30);
  });

  it('The right button highlights with Colour 2, even over its own ink', () => {
    const engine = engineWith({ tool: 'highlighter', brushSize: 12 }, 40, 20);
    engine.colours = { ...engine.colours, background: hex('FF0000') };
    sweep(engine, at(5, 10), at(35, 10), { button: 'secondary' });
    expect(greenOf(engine.canvas.pixelAt(20, 10)!)).toBeLessThan(200);
  });
});

const stripes = (size = 60): Bitmap => {
  const canvas = new Bitmap(size, size);
  for (let y = 0; y < size; y += 2) canvas.fill(pixelRect(0, y, size, 1), BLACK);
  return canvas;
};

describe('Pixelate redaction', () => {
  const detailedEngine = (pixelateBlockSize = 12): PaintEngine =>
    new PaintEngine(stripes(), { settings: { tool: 'pixelate', pixelateBlockSize } });

  it('Pixelating destroys the detail in its region', () => {
    const engine = detailedEngine(10);
    sweep(engine, at(10, 10), at(39, 39));
    // Inside a block every pixel is now identical: the stripes are gone.
    const block = new Set(engine.canvas.extract(pixelRect(10, 10, 10, 10)).pixels);
    expect(block.size, 'the block still carries detail').toBe(1);
  });

  it('Pixelating leaves everything outside the region untouched', () => {
    const engine = detailedEngine();
    sweep(engine, at(10, 10), at(39, 39));
    expect(sameOutside(engine.canvas, stripes(), pixelRect(10, 10, 30, 30))).toBe(true);
    expect(engine.canvas.equals(stripes())).toBe(false);
  });

  it('Pixelate previews live without accumulating', () => {
    const engine = detailedEngine();
    drag(engine, [at(5, 5), at(55, 55), at(20, 20)]);
    expect(sameOutside(engine.canvas, stripes(), pixelRect(5, 5, 16, 16))).toBe(true);
    const direct = detailedEngine();
    sweep(direct, at(5, 5), at(20, 20));
    expect(engine.canvas.equals(direct.canvas)).toBe(true);
  });

  it('Pixelate undoes as one step', () => {
    const engine = detailedEngine();
    sweep(engine, at(10, 10), at(39, 39));
    expect(engine.undoStack.undoCount).toBe(1);
    expect(engine.undoStack.undoActionName).toBe('Pixelate');
    engine.undo();
    expect(engine.canvas.equals(stripes())).toBe(true);
  });

  it('A click, and Escape, leave no trace', () => {
    const engine = detailedEngine();
    sweep(engine, at(10, 10), at(10, 10));
    engine.beginStroke(at(10, 10));
    engine.continueStroke(at(50, 50));
    engine.cancelStroke();
    expect(engine.canvas.equals(stripes())).toBe(true);
    expect(engine.canUndo).toBe(false);
  });

  it('A block is the average of what it covers, cut short at the edge of the region', () => {
    const canvas = new Bitmap(6, 4, CLEAR);
    canvas.fill(pixelRect(0, 0, 2, 4), rgba8(200, 100, 40));
    pixelate(canvas, pixelRect(0, 0, 9, 9), 4);
    expect(canvas.pixelAt(0, 0)).toBe(rgba8(100, 50, 20, 127));
    expect(canvas.pixelAt(3, 3)).toBe(rgba8(100, 50, 20, 127));
    expect(canvas.pixelAt(4, 0)).toBe(CLEAR);
    expect(pixelate(canvas, pixelRect(20, 20, 5, 5), 4).width).toBe(0);
  });

  it('Every block size from 4 to 48 works through the tool', () => {
    for (const size of [4, 48]) {
      const engine = detailedEngine(size);
      sweep(engine, at(0, 0), at(59, 59));
      const row = [...engine.canvas.extract(pixelRect(0, 0, size, size)).pixels];
      expect(new Set(row).size).toBe(1);
    }
  });
});

describe('Spotlight', () => {
  const grey = rgba8(200, 200, 200);
  const canvas = (size = 200): Bitmap => new Bitmap(size, size, grey);
  const redAt = (bitmap: Bitmap, x: number, y: number): number => redOf(bitmap.pixelAt(x, y)!);

  it('The lit region keeps its colour and everything else darkens', () => {
    const image = canvas();
    spotlight(image, pixelRect(60, 60, 80, 80));
    expect(image.pixelAt(100, 100), 'the middle of the lit region changed').toBe(grey);
    expect(redAt(image, 10, 10), 'the outside did not darken').toBeLessThan(200);
    expect(redAt(image, 10, 10), 'the outside went black rather than dim').toBeGreaterThan(0);
  });

  it('Dimming leaves transparency alone', () => {
    const image = new Bitmap(100, 100, CLEAR);
    image.fill(pixelRect(40, 40, 20, 20), rgba8(200, 30, 30));
    spotlight(image, pixelRect(45, 45, 10, 10));
    expect(alphaOf(image.pixelAt(5, 5)!), 'a transparent pixel gained alpha').toBe(0);
    expect(alphaOf(image.pixelAt(41, 41)!), 'an opaque pixel lost alpha').toBe(255);
    expect(redAt(image, 41, 41), 'the opaque outside did not darken').toBeLessThan(200);
  });

  it('A click, which is what the engine actually produces, changes nothing', () => {
    const image = canvas();
    const click = rectFromCorners(at(10, 10), at(10, 10));
    expect([click.width, click.height], 'a click is 1x1, not empty').toEqual([1, 1]);
    expect(spotlight(image, click).width).toBe(0);
    spotlight(image, pixelRect(10, 10, 5, 40));
    expect(image.equals(canvas()), 'a slip dimmed the image').toBe(true);

    const engine = new PaintEngine(canvas(), { settings: { tool: 'spotlight' } });
    sweep(engine, at(10, 10), at(16, 60));
    expect(engine.canvas.equals(canvas())).toBe(true);
    expect(engine.canUndo).toBe(false);
  });

  it('The middle of every edge stays lit, even at the largest radius', () => {
    const image = canvas();
    spotlight(image, pixelRect(90, 90, 20, 20), { radius: 500 });
    expect(redAt(image, 99, 90), 'the top edge midpoint went dark').toBe(200);
    expect(redAt(image, 99, 109), 'the bottom edge midpoint went dark').toBe(200);
    expect(redAt(image, 90, 99), 'the left edge midpoint went dark').toBe(200);
    expect(redAt(image, 109, 99), 'the right edge midpoint went dark').toBe(200);
  });

  it('Rounding is symmetric, so opposite corners are cut the same', () => {
    const image = canvas();
    spotlight(image, pixelRect(50, 50, 100, 100), { radius: 20 });
    for (let i = 0; i < 20; i++) {
      for (let j = 0; j < 20; j++) {
        const tone = image.pixelAt(50 + i, 50 + j);
        expect(image.pixelAt(149 - i, 50 + j)).toBe(tone);
        expect(image.pixelAt(50 + i, 149 - j)).toBe(tone);
        expect(image.pixelAt(149 - i, 149 - j)).toBe(tone);
      }
    }
    expect(redAt(image, 50, 50), 'the corners were not cut at all').toBeLessThan(200);
  });

  it('Corners are rounded, so it reads as a spotlight and not a cut-out', () => {
    const image = canvas();
    spotlight(image, pixelRect(50, 50, 100, 100), { radius: 20 });
    expect(redAt(image, 51, 51), 'the corner was left lit').toBeLessThan(200);
    expect(redAt(image, 100, 51), 'the top edge was dimmed').toBe(200);
  });

  it('Dragging it is one undoable step named after the tool', () => {
    const engine = new PaintEngine(canvas(), { settings: { tool: 'spotlight' } });
    drag(engine, [at(40, 40), at(160, 160)]);
    expect(engine.canvas.equals(canvas()), 'the drag did nothing').toBe(false);
    expect(engine.undoStack.undoCount).toBe(1);
    expect(engine.undoStack.undoActionName).toBe('Spotlight');
    engine.undo();
    expect(engine.canvas.equals(canvas()), 'undo did not restore the image').toBe(true);
  });

  it('A spotlight that wandered is the one it ended as, and Escape leaves no trace', () => {
    const picture = (): Bitmap => {
      const image = canvas();
      for (let i = 0; i < 200; i += 7) image.fill(pixelRect(i, 0, 3, 200), rgba8(i, 90, 255 - i));
      return image;
    };
    const wander = (): PaintEngine => {
      const engine = new PaintEngine(picture(), { settings: { tool: 'spotlight' } });
      engine.beginStroke(at(100, 100));
      for (const [x, y] of [
        [190, 190],
        [103, 103],
        [10, 20],
        [150, 30],
        [250, 260],
        [60, 140],
      ] as const) {
        engine.continueStroke(at(x, y));
      }
      return engine;
    };
    const ended = wander();
    ended.endStroke();
    const direct = picture();
    spotlight(direct, rectFromCorners(at(100, 100), at(60, 140)), { dim: 0.45 });
    expect(ended.canvas.equals(direct)).toBe(true);

    const escaped = wander();
    escaped.cancelStroke();
    expect(escaped.canvas.equals(picture())).toBe(true);
    expect(escaped.canUndo).toBe(false);
  });

  it('A moving spotlight only repaints the old and the new lit part', () => {
    const engine = new PaintEngine(canvas(), { settings: { tool: 'spotlight' } });
    engine.beginStroke(at(40, 40));
    expect(engine.continueStroke(at(80, 80))).toEqual(pixelRect(0, 0, 200, 200));
    expect(engine.continueStroke(at(90, 70))).toEqual(pixelRect(40, 40, 51, 41));
  });

  it('The dim runs from 10 to 90%, and is 45% unless set', () => {
    const tone = (settings: Partial<ToolSettings>): number => {
      const engine = new PaintEngine(canvas(), { settings: { tool: 'spotlight', ...settings } });
      sweep(engine, at(40, 40), at(160, 160));
      return redAt(engine.canvas, 5, 5);
    };
    expect([tone({}), tone({ spotlightDim: 0 }), tone({ spotlightDim: 1 })]).toEqual([
      110, 180, 20,
    ]);
  });
});

/** The job: a star with a bite out of it, put back from the intact part. */
describe('Clone and Soften', () => {
  const engineOver = (
    seed: ((bitmap: Bitmap) => void) | null = null,
    settings: Partial<ToolSettings> = {},
    size = 64,
  ): PaintEngine => {
    const bitmap = new Bitmap(size, size);
    seed?.(bitmap);
    return new PaintEngine(bitmap, {
      settings: { tool: 'clone', brushSize: 8, cloneSoftTip: false, ...settings },
    });
  };
  /** A unique value per pixel in the source band, so any copy is detectable. */
  const bands = (bitmap: Bitmap): void => {
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 20; x++) bitmap.setPixel(x, y, rgba8((x * 12) % 256, (y * 4) % 256, 200));
    }
  };
  const fill =
    (rect: PixelRect, pixel: Rgba8) =>
    (bitmap: Bitmap): void =>
      bitmap.fill(rect, pixel);

  it('aStrokeNeverSamplesWhatItJustWrote', () => {
    const everywhere = (bitmap: Bitmap): void => {
      for (let i = 0; i < 64 * 64; i++) {
        bitmap.setPixel(i % 64, i >> 6, rgba8((i % 64) * 4, (i >> 6) * 4, 200));
      }
    };
    const band = pixelRect(26, 24, 9, 16);
    const run = (xs: readonly number[]): Uint32Array => {
      const engine = engineOver(everywhere);
      engine.setCloneSource(at(35, 32));
      drag(
        engine,
        xs.map((x) => at(x, 32)),
      );
      return engine.canvas.extract(band).pixels;
    };
    const untouched = engineOver(everywhere).canvas.extract(band).pixels;
    // The offset is small enough that painting over the source still reads an
    // in-bounds source pixel, or the rule could be broken and this still pass.
    expect(run([40, 30, 40]), 'the stroke never revisited its source').not.toEqual(untouched);
    const steps = Array.from({ length: 11 }, (_, i) => 40 - i);
    expect(
      run(steps),
      'the same stroke gave different pixels at different event rates; it is sampling canvas, not before',
    ).toEqual(run([40, 30]));
    expect(run([40, 30, 40])).toEqual(run([40, 30]));
  });

  it('theFirstClickOnlyAims', () => {
    const engine = engineOver(bands);
    const before = engine.canvas.clone();
    drag(engine, [at(20, 20), at(40, 40)]);
    expect(engine.canvas.equals(before), 'the source-setting gesture painted').toBe(true);
    expect(engine.cloneSource).toEqual(at(20, 20));
    expect(engine.canUndo, 'an aim-only gesture pushed an undo step').toBe(false);
  });

  it('aPairingSurvivesAcrossStrokes', () => {
    const engine = engineOver(fill(pixelRect(0, 0, 20, 64), BLACK));
    engine.setCloneSource(at(10, 10));
    sweep(engine, at(40, 10), at(44, 10));
    const offset = engine.cloneOffset;
    expect(offset).toEqual(at(-30, 0));
    sweep(engine, at(40, 30), at(44, 30));
    expect(engine.cloneOffset, 'the offset moved between strokes').toEqual(offset);
    expect(engine.canvas.pixelAt(42, 30)).toBe(BLACK);
    // The right button aims again, wherever it presses.
    engine.beginStroke(at(50, 50), 'secondary');
    expect(engine.cloneSource).toEqual(at(50, 50));
    expect(engine.cloneOffset).toBeNull();
  });

  it('anOutOfBoundsSourceIsSkipped', () => {
    // Neither wrapped nor clamped: both paint a stripe of the far border.
    const engine = engineOver(bands);
    engine.setCloneSource(at(2, 2));
    const before = engine.canvas.clone();
    sweep(engine, at(60, 60), at(4, 4));
    expect(engine.canvas.pixelAt(60, 58)).toBe(before.pixelAt(2, 0));
    engine.undo();
    // Now every source is off the canvas.
    engine.setCloneSource(at(-30, -30));
    sweep(engine, at(20, 20), at(24, 24));
    expect(engine.canvas.equals(before), 'pixels were written from outside the canvas').toBe(true);
    expect(engine.canUndo).toBe(false);
  });

  it('resizingForgetsThePairing', () => {
    const engine = engineOver();
    engine.setCloneSource(at(10, 10));
    sweep(engine, at(40, 40), at(41, 41));
    engine.replaceCanvas(new Bitmap(30, 30), 'Image size');
    expect(engine.cloneSource).toBeNull();
    expect(engine.cloneOffset).toBeNull();
    engine.setCloneSource(at(10, 10));
    engine.setCloneSource(null);
    expect(engine.cloneSource).toBeNull();
  });

  const twoTone = (bitmap: Bitmap): void => {
    bitmap.fillAll(rgba8(40, 80, 180));
    bitmap.fill(pixelRect(0, 0, 32, 64), rgba8(255, 220, 0));
  };

  it('lingeringWithSoftenIsANoOp', () => {
    const engine = engineOver(twoTone, { cloneMode: 'soften', brushSize: 28 });
    engine.beginStroke(at(32, 32));
    const first = engine.canvas.clone();
    expect(first.pixelAt(32, 32), 'nothing was softened').not.toBe(rgba8(40, 80, 180));
    for (let i = 0; i < 200; i++) expect(engine.continueStroke(at(32, 32))).toBeNull();
    expect(engine.canvas.equals(first), 'Soften accumulated while standing still').toBe(true);
    // And it must not have walked to the mean of the two colours.
    const after = engine.canvas.pixelAt(32, 32)!;
    const drifted = Math.abs(redOf(after) - 147) < 8 && Math.abs(greenOf(after) - 150) < 8;
    expect(drifted, 'the edge dissolved towards the neighbourhood mean').toBe(false);
  });

  it('softenKeepsPixelsPremultiplied', () => {
    const engine = engineOver(
      fill(pixelRect(0, 0, 12, 24), rgba8(80, 0, 0, 80)),
      { cloneMode: 'soften' },
      24,
    );
    sweep(engine, at(10, 12), at(14, 12));
    for (const p of engine.canvas.words) {
      expect(Math.max(redOf(p), greenOf(p), blueOf(p))).toBeLessThanOrEqual(alphaOf(p));
    }
  });

  it('theBlurShrinksItsWindowAtTheBorderRatherThanPullingTowardsBlack', () => {
    const flat = new Uint32Array(25).fill(rgba8(200, 100, 50));
    expect(boxBlur(flat, 5, 5, 2), 'the border is counting missing samples').toEqual(flat);
  });

  it('The blur is the plain average of its window, in both directions', () => {
    const width = 13;
    const height = 9;
    const source = Uint32Array.from({ length: width * height }, (_, i) =>
      premultiply(((i * 2654435761) ^ (i << 13)) >>> 0),
    );
    const naive = (pixels: Uint32Array, dx: number, dy: number, radius: number): Uint32Array =>
      pixels.map((_, i) => {
        const sum = [0, 0, 0, 0];
        let n = 0;
        for (let d = -radius; d <= radius; d++) {
          const x = (i % width) + d * dx;
          const y = Math.floor(i / width) + d * dy;
          if (x < 0 || x >= width || y < 0 || y >= height) continue;
          const p = pixels[y * width + x]!;
          [redOf(p), greenOf(p), blueOf(p), alphaOf(p)].forEach((v, c) => (sum[c]! += v));
          n++;
        }
        const mean = (c: number): number => Math.floor((sum[c]! + Math.floor(n / 2)) / n);
        return rgba8(mean(0), mean(1), mean(2), mean(3));
      });
    for (const radius of [1, 3, 12]) {
      const expected = naive(naive(source, 1, 0, radius), 0, 1, radius);
      expect(boxBlur(source, width, height, radius)).toEqual(expected);
    }
  });

  it.each([
    ['clone', 'Clone'],
    ['soften', 'Soften'],
  ] as const)(
    '%s is one step called %s, stays under its nib, and undoes and escapes cleanly',
    (cloneMode, name) => {
      const engine = engineOver(twoTone, { cloneMode });
      const pristine = engine.canvas.clone();
      engine.setCloneSource(at(10, 10));
      engine.beginStroke(at(30, 40));
      engine.continueStroke(at(36, 40));
      engine.cancelStroke();
      expect(engine.canvas.equals(pristine)).toBe(true);
      expect(engine.canUndo).toBe(false);
      drag(engine, [at(30, 40), at(36, 40)]);
      expect(engine.canvas.equals(pristine)).toBe(false);
      expect(sameOutside(engine.canvas, pristine, pixelRect(26, 36, 14, 8))).toBe(true);
      expect(engine.undoStack.undoCount).toBe(1);
      expect(engine.undoStack.undoActionName).toBe(name);
      engine.undo();
      expect(engine.canvas.equals(pristine)).toBe(true);
    },
  );

  it('The strength settings decide how much of the source arrives', () => {
    const tone = (settings: Partial<ToolSettings>): number => {
      const engine = engineOver(fill(pixelRect(0, 0, 20, 64), BLACK), settings);
      engine.setCloneSource(at(10, 10));
      sweep(engine, at(40, 10), at(44, 10));
      return redOf(engine.canvas.pixelAt(42, 10)!);
    };
    expect([tone({}), tone({ cloneOpacity: 0.5 }), tone({ cloneOpacity: 0 })]).toEqual([
      0, 128, 230,
    ]);
    const softened = (softenStrength: number): number => {
      const engine = engineOver(twoTone, { cloneMode: 'soften', softenStrength, brushSize: 16 });
      sweep(engine, at(32, 30), at(32, 34));
      return redOf(engine.canvas.pixelAt(32, 32)!);
    };
    expect(softened(0.15)).toBeLessThan(softened(0.85));
    expect(softened(0.15)).toBeGreaterThan(40);
  });

  it('The soft tip fades out and the hard one does not', () => {
    const tones = (cloneSoftTip: boolean): number => {
      const engine = engineOver(fill(pixelRect(0, 0, 20, 64), BLACK), { cloneSoftTip });
      engine.setCloneSource(at(10, 10));
      sweep(engine, at(40, 10), at(44, 10));
      return new Set(engine.canvas.words).size;
    };
    expect(tones(false)).toBe(2);
    expect(tones(true)).toBeGreaterThan(2);
  });

  it('Shift holds a clone stroke straight', () => {
    const engine = engineOver(fill(pixelRect(0, 0, 20, 64), BLACK));
    engine.setCloneSource(at(10, 10));
    sweep(engine, at(30, 40), at(50, 47), { constrained: true });
    expect(engine.canvas.pixelAt(36, 40)).toBe(BLACK);
    expect(
      sameOutside(
        engine.canvas,
        engineOver(fill(pixelRect(0, 0, 20, 64), BLACK)).canvas,
        pixelRect(26, 36, 28, 8),
      ),
    ).toBe(true);
  });

  it('Colour does not matter to a clone: the pixels are copied', () => {
    const engine = engineOver(bands, { brushSize: 1 });
    engine.setCloneSource(at(5, 5));
    engine.beginStroke(at(45, 45));
    engine.endStroke();
    expect(engine.canvas.pixelAt(45, 45)).toBe(rgba8(60, 20, 200));
    expect(colourToPixel(hex('3C14C8'))).toBe(rgba8(60, 20, 200));
  });
});
