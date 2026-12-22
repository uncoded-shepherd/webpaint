import { pixelRect } from '@app/engine';
import type { Selection } from '@app/engine';
import { describe, expect, it } from 'vitest';
import { selectionEdges } from '../src/canvas/outline.ts';

/** Rows of text, # for selected. */
const masked = (...rows: string[]): Selection => ({
  bounds: pixelRect(10, 20, rows[0]!.length, rows.length),
  mask: Uint8Array.from([...rows.join('')].map((c) => (c === '#' ? 1 : 0))),
});
const length = (selection: Selection) =>
  selectionEdges(selection).reduce(
    (sum, { from, to }) => sum + Math.abs(to.x - from.x) + Math.abs(to.y - from.y),
    0,
  );

describe('The outline of a selection', () => {
  it('Is the four sides of a rectangle', () => {
    expect(selectionEdges({ bounds: pixelRect(1, 2, 3, 4) } as Selection)).toHaveLength(4);
  });
  it('Follows a mask exactly, holes and lone pixels too', () => {
    expect(length(masked('#'))).toBe(4);
    expect(length(masked('##', '##')), 'no lines inside').toBe(8);
    expect(length(masked('###', '#.#', '###')), 'the hole has edges').toBe(16);
    expect(length(masked('#.', '.#')), 'corner to corner is two pixels').toBe(8);
  });
  it('Joins straight runs into one line each', () => {
    expect(selectionEdges(masked('####', '####'))).toHaveLength(4);
  });
  it('Of nothing is nothing', () => {
    expect(selectionEdges(masked('...'))).toEqual([]);
  });
});
