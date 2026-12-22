import { describe, expect, it } from 'vitest';
import { DrawnSteps, heldBytes } from '../src/pdfSteps.ts';

const OPS = {
  save: 10,
  restore: 11,
  setDash: 6,
  setFont: 37,
  showText: 44,
  setTextRenderingMode: 38,
  setGState: 9,
  setFillColorN: 55,
  setStrokeColorN: 53,
  setFillRGBColor: 59,
  setStrokeRGBColor: 58,
  constructPath: 91,
} as unknown as ConstructorParameters<typeof DrawnSteps>[0];

const list = (...steps: [name: keyof typeof OPS, ...args: unknown[]][]) => ({
  fnArray: steps.map(([name]) => OPS[name]),
  argsArray: steps.map(([, ...args]) => args),
});
const boxes = (count: number) => list(...Array(count).fill(['constructPath', 22]));
const text = (glyphs: string) => [...glyphs].map((operatorListId) => ({ operatorListId }));

describe('the steps a page asks for', () => {
  it('are its own, when nothing in it stands for more', () => {
    const steps = new DrawnSteps(OPS);
    expect(steps.count(list(['save'], ['setFont', 'f', 12], ['showText', text('ab')]))).toBe(3 + 2);
  });

  it('hold a glyph that is a drawing each time it is shown, and a glyph inside it', () => {
    const steps = new DrawnSteps(OPS);
    steps.noteFont('inner', { charProcOperatorList: new Map([['a', boxes(10)]]) });
    const nested = list(['setFont', 'inner', 1], ['showText', text('aaaaa')]);
    steps.noteFont('outer', { charProcOperatorList: new Map([['b', nested]]) });
    expect(steps.count(list(['setFont', 'inner', 1], ['showText', [...text('aa'), 5]]))).toBe(
      22 + 3,
    );
    // The font stays set in the next part of the page.
    expect(steps.count(list(['showText', text('a')]))).toBe(12);
    expect(steps.count(list(['setFont', 'outer', 1], ['showText', text('bbb')]))).toBe(
      // The letters in the glyph may be a clip, for all that is known there.
      2 + 3 + 3 * (2 + 5 * 50 + 5 * 10),
    );
    expect(
      steps.count(list(['setGState', [['Font', ['inner', 1]]]], ['showText', text('a')])),
    ).toBe(13);
  });

  it('hold every letter, and many for one whose outline is kept as a clip', () => {
    const steps = new DrawnSteps(OPS);
    const letters = (count: number) => ['showText', Array(count).fill({})] as const;
    expect(steps.count(list([...letters(1000)]))).toBe(1 + 1000);
    // 3 draws nothing, 7 only clips. What was set before "save" comes back after it.
    expect(
      steps.count(list(['setTextRenderingMode', 7], ['save'], ['setTextRenderingMode', 3])),
    ).toBe(3);
    expect(steps.count(list([...letters(10)]))).toBe(1 + 10);
    expect(steps.count(list(['restore'], [...letters(10)]))).toBe(2 + 500);
    expect(steps.count(list(['setTextRenderingMode', 4], [...letters(10)]))).toBe(2 + 500);
    // A pattern starts with nothing set.
    const pattern = list([...letters(10)]);
    expect(steps.count(list(['setFillColorN', 'TilingPattern', null, pattern]))).toBe(1 + 11);
  });

  it('hold a pattern each time something is painted with it', () => {
    const steps = new DrawnSteps(OPS);
    const pattern = ['TilingPattern', null, boxes(100)];
    expect(
      steps.count(
        list(
          ['save'],
          ['setFillColorN', ...pattern],
          ['constructPath', 22],
          ['constructPath', 22],
          ['restore'],
          ['constructPath', 22],
          ['setStrokeColorN', ...pattern],
          ['constructPath', 20],
          ['setStrokeRGBColor', '#000'],
          ['constructPath', 20],
        ),
      ),
    ).toBe(10 + 3 * 100 + 2 * 100);
  });
});

it('A dash costs as much as it is long, each time it is set, also inside a pattern', () => {
  const dash = Array(100_000).fill(1);
  const steps = new DrawnSteps(OPS);
  const both = list(
    ['setDash', dash, 0],
    ['setGState', [['D', [dash, 0]]]],
    ['setDash', [3, 1], 0],
  );
  expect(steps.count(both)).toBe(3 + 2 * 1000);
  expect(steps.count(list(['setFillColorN', 'TilingPattern', null, both]))).toBe(1 + 2003);
});

it('What a message holds is counted for each step that brings it, up to the limit', () => {
  const dash = Array(1000).fill(1);
  expect(heldBytes([[dash], [dash]], 1e9)).toBe(2 * 8 + 2 * 8 + 2 * 8000);
  expect(heldBytes([['a'.repeat(50)]], 1e9)).toBe(8 + 8 + 50);
  expect(heldBytes([null, undefined, [{ x: 1 }]], 1e9)).toBe(3 * 8 + 8);
  // The numbers of a path, and what the browser makes of them.
  expect(heldBytes([[22, [new Float32Array(100)], null]], 1e9)).toBe(8 + 3 * 8 + 8 + 2 * 400);
  // The way a dash arrives that was set in a graphics state, on the page or in a pattern.
  const state = [[[['D', [dash, 0]]]]];
  expect(heldBytes(state, 1e9)).toBeGreaterThan(8000);
  expect(
    heldBytes([['TilingPattern', null, { fnArray: [9], argsArray: state }]], 1e9),
  ).toBeGreaterThan(8000);
  // Lists that hold each other many times over are not followed to the end.
  let nested: unknown[] = dash;
  for (let i = 0; i < 7; i++) nested = Array(1000).fill(nested);
  expect(heldBytes(nested, 1e6)).toBeLessThan(2e6);
});
