import { describe, expect, it } from 'vitest';
import type { ToolSettings } from '../src/index.ts';
import {
  BRUSH_SHAPES,
  PENCIL_SHAPES,
  DEFAULT_TOOL_SETTINGS,
  SHAPE_KINDS,
  TOOL_GROUPS,
  TOOL_INFO,
  TOOL_KINDS,
  USEFUL_TOLERANCE,
  createToolSettings,
  isClosedShape,
  pictureScale,
  startingSizes,
  nibOf,
  sizeRange,
  sizeStops,
  steppedBrushSize,
  sizeKeyOf,
  sizeOf,
  updateToolSettings,
} from '../src/index.ts';
import { engineWith } from './helpers.ts';

const sized = TOOL_KINDS.filter((tool) => TOOL_INFO[tool].usesBrushSize);

describe('Tool set', () => {
  it('Every tool is reachable by a unique keyboard shortcut', () => {
    expect(new Set(TOOL_KINDS.map((t) => TOOL_INFO[t].shortcut)).size).toBe(TOOL_KINDS.length);
  });

  it('No tool claims a key reserved for something else', () => {
    expect(TOOL_KINDS.map((t) => TOOL_INFO[t].shortcut)).not.toContain('x');
  });

  it('Every tool appears exactly once in the rail groups', () => {
    expect(TOOL_GROUPS.flat().toSorted()).toEqual(TOOL_KINDS.toSorted());
    for (const group of TOOL_GROUPS) expect(group.length).toBeLessThanOrEqual(6);
  });

  it('Shapes are one tool, and the rail stays small enough to scan', () => {
    expect(SHAPE_KINDS.length).toBeGreaterThan(8);
    expect(TOOL_KINDS.length).toBeLessThanOrEqual(14);
    // An arrow is a shape too, whatever button it has on the rail.
    for (const retired of ['magnifier', ...SHAPE_KINDS]) {
      expect(TOOL_KINDS).not.toContain(retired);
    }
  });

  it('Open shapes report no interior', () => {
    expect(isClosedShape('line')).toBe(false);
    expect(isClosedShape('arrow')).toBe(false);
    expect(isClosedShape('ellipse')).toBe(true);
  });
});

describe('Size stops', () => {
  it('The default brush size is the first stop', () => {
    expect(sizeStops('brush')[0]).toBe(DEFAULT_TOOL_SETTINGS.brushSize);
  });

  it('Every stop is reachable and they ascend', () => {
    for (const tool of sized) {
      const { min, max } = sizeRange(tool);
      const stops = sizeStops(tool);
      expect(stops).toEqual(stops.toSorted((a, b) => a - b));
      expect(new Set(stops).size).toBe(stops.length);
      for (const stop of stops) expect(stop >= min && stop <= max).toBe(true);
    }
  });

  it('Stops stay distinct and ordered for the chisel', () => {
    expect(sizeStops('highlighter')).toEqual([4, 6, 14, 28]);
    expect(sizeStops('brush')).toEqual([2, 6, 14, 28]);
  });

  it('The pencil can go back to one pixel, and the spray can has the three of the classic', () => {
    expect(sizeStops('pencil')).toEqual([1, 2, 6, 14, 28]);
    expect(sizeStops('spray')).toEqual([9, 17, 25]);
    expect(DEFAULT_TOOL_SETTINGS.pencilSize).toBe(1);
    expect(sizeStops('spray')).toContain(DEFAULT_TOOL_SETTINGS.spraySize);
  });
});

describe('Size ranges follow the armed tool', () => {
  it('The highlighter range starts at its chisel floor', () => {
    expect(sizeRange('highlighter').min).toBe(4);
    expect(sizeRange('brush').min).toBe(1);
  });

  it.each(sized)('Every size offered for %s paints at that size', (tool) => {
    const { min, max } = sizeRange(tool);
    for (let size = min; size <= max; size++) {
      expect(nibOf(createToolSettings({ tool, [sizeKeyOf(tool)]: size })).size).toBe(size);
    }
  });

  it('The tolerance ceiling stays below the measured cliff', () => {
    expect(USEFUL_TOLERANCE).toBeLessThan(48);
    expect(USEFUL_TOLERANCE).toBeGreaterThanOrEqual(32);
  });

  it('[ and ] step proportionally and stop at the ends', () => {
    expect(steppedBrushSize(2, true, 'brush')).toBe(3);
    expect(steppedBrushSize(64, true, 'brush')).toBe(72);
    expect(steppedBrushSize(1, false, 'brush')).toBe(1);
    expect(steppedBrushSize(4, false, 'highlighter')).toBe(4);
    expect(steppedBrushSize(96, true, 'brush')).toBe(96);
  });
});

describe('Clamps', () => {
  const cases: [keyof ToolSettings, number, number][] = [
    ['brushSize', 0, 1],
    ['brushSize', 7.9, 7],
    ['pencilSize', 0, 1],
    ['spraySize', -3, 1],
    ['fillTolerance', -1, 0],
    ['fillTolerance', 999, 255],
    ['cornerRadius', -5, 0],
    ['snapGrid', -8, 0],
    ['highlighterOpacity', 0, 0.05],
    ['highlighterOpacity', 2, 1],
    ['pixelateBlockSize', 0, 2],
    ['spotlightDim', 0, 0.1],
    ['spotlightDim', 1, 0.9],
    ['cloneOpacity', 0, 0.1],
    ['cloneOpacity', 5, 1],
    ['softenStrength', 0, 0.15],
    ['softenStrength', 1, 0.85],
    ['selectionTolerance', -1, 0],
    ['selectionTolerance', 256, 255],
    ['sprayDensity', 0, 0.02],
    ['sprayDensity', 9, 1],
  ];
  it.each(cases)('%s of %d becomes %d', (key, given, expected) => {
    expect(createToolSettings({ [key]: given })[key]).toBe(expected);
  });

  it('NaN lands on the lower bound instead of spreading', () => {
    for (const key of new Set(cases.map(([name]) => name))) {
      expect(createToolSettings({ [key]: NaN })[key]).not.toBeNaN();
    }
  });

  it('The text style is clamped with the rest, and the base is not changed', () => {
    const base = createToolSettings();
    const next = updateToolSettings(base, {
      textStyle: { ...base.textStyle, pointSize: 1, haloWidth: 3 },
    });
    expect(next.textStyle.pointSize).toBe(6);
    expect(next.textStyle.haloWidth).toBe(1);
    expect(base).toEqual(DEFAULT_TOOL_SETTINGS);
  });
});

describe('Each to its own size', () => {
  it('The pencil and the spray can keep theirs, the other tools share one', () => {
    const settings = createToolSettings({ brushSize: 7, pencilSize: 3, spraySize: 40 });
    for (const tool of sized) {
      const wanted = tool === 'pencil' ? 3 : tool === 'spray' ? 40 : 7;
      expect(sizeOf({ ...settings, tool }), tool).toBe(wanted);
      expect(nibOf({ ...settings, tool }).size, tool).toBe(wanted);
    }
  });

  it('A calligraphy tip is for the pencil and the brush alone', () => {
    expect(BRUSH_SHAPES).toEqual(['round', 'square', 'soft', 'slash', 'backslash']);
    expect(PENCIL_SHAPES).toEqual(['round', 'square', 'slash', 'backslash']);
    for (const tool of sized) {
      const { shape } = nibOf(
        createToolSettings({ tool, brushShape: 'slash', pencilShape: 'backslash', pencilSize: 5 }),
      );
      expect(shape === 'slash', tool).toBe(tool === 'brush');
      expect(shape === 'backslash', tool).toBe(tool === 'pencil');
    }
  });
});

describe('A setting from when the spray was a tip of the brush', () => {
  it('opens the spray can at that size, and leaves the brush its own', () => {
    const old = createToolSettings({ tool: 'brush', brushShape: 'spray', brushSize: 33 });
    expect(old).toMatchObject({ tool: 'spray', spraySize: 33, brushSize: 2, brushShape: 'round' });
    const picked = updateToolSettings(createToolSettings({ brushSize: 9 }), {
      brushShape: 'spray',
    });
    expect(picked).toMatchObject({ tool: 'spray', spraySize: 17, brushSize: 9 });
  });

  it('means nothing for another tool', () => {
    expect(
      createToolSettings({ tool: 'eraser', brushShape: 'spray', brushSize: 33 }),
    ).toMatchObject({ tool: 'eraser', brushSize: 33, brushShape: 'round' });
  });
});

describe('Badge numbering', () => {
  it.each([
    [4, 4],
    [0, 1],
    [-7, 1],
    [100, 99],
    [50, 50],
  ])('A sequence set to %d starts at %d', (given, expected) => {
    const engine = engineWith();
    expect(engine.nextBadgeNumber).toBe(1);
    engine.setNextBadgeNumber(given);
    expect(engine.nextBadgeNumber).toBe(expected);
  });
});

describe('Sizes a tool starts with', () => {
  it('are the usual ones up to the usual size of a picture', () => {
    for (const [width, height] of [
      [1200, 800],
      [1280, 800],
      [32, 32],
    ] as const) {
      expect(startingSizes('brush', { width, height })).toEqual({
        brushSize: 2,
        spraySize: 17,
        pointSize: 36,
      });
      expect(startingSizes('highlighter', { width, height }).brushSize).toBe(4);
      expect(startingSizes('badge', { width, height }).brushSize).toBe(2);
    }
  });

  it('grow with the picture, on either side, and not with a thin strip', () => {
    expect(pictureScale({ width: 3600, height: 2400 })).toBe(3);
    expect(pictureScale({ width: 2400, height: 3600 })).toBe(3);
    expect(pictureScale({ width: 1900, height: 1000 })).toBe(1.5);
    expect(pictureScale({ width: 400, height: 9000 })).toBe(1);
    expect(startingSizes('spray', { width: 3600, height: 2400 }).spraySize).toBe(51);
    // The largest picture there is still gets a size the slider has.
    expect(startingSizes('highlighter', { width: 32768, height: 1024 }).brushSize).toBe(10);
    expect(startingSizes('badge', { width: 5792, height: 5792 }).brushSize).toBeLessThanOrEqual(96);
  });
});
