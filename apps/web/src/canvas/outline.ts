import type { PixelPoint, Selection } from '@app/engine';
import { selectionContains } from '@app/engine';

/** One straight piece of an outline, from corner to corner of canvas pixels. */
export interface Edge {
  readonly from: PixelPoint;
  readonly to: PixelPoint;
}

/**
 * Every exposed edge of a selection: holes and lone pixels too, since a bounding
 * box would lie about what is selected. Runs are joined, so a large flat area
 * stays a handful of lines.
 */
export function selectionEdges(selection: Selection): Edge[] {
  const { x, y, width, height } = selection.bounds;
  if (width === 0 || height === 0) return [];
  if (!selection.mask) {
    const corners = [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ];
    return corners.map((from, i) => ({ from, to: corners[(i + 1) % 4]! }));
  }

  const edges: Edge[] = [];
  const inside = (px: number, py: number): boolean =>
    selectionContains(selection, { x: px, y: py });
  // Along each line between two rows (then columns), a run is where one side is
  // selected and the other is not. Which side matters: the run ends when it flips.
  const scan = (
    lines: number,
    length: number,
    sides: (line: number, step: number) => [boolean, boolean],
    at: (line: number, step: number) => PixelPoint,
  ): void => {
    for (let line = 0; line <= lines; line++) {
      let start = 0;
      let kind = 0;
      for (let step = 0; step <= length; step++) {
        const [before, after] = step < length ? sides(line, step) : [false, false];
        const now = before === after ? 0 : before ? 1 : 2;
        if (now === kind) continue;
        if (kind !== 0) edges.push({ from: at(line, start), to: at(line, step) });
        start = step;
        kind = now;
      }
    }
  };
  scan(
    height,
    width,
    (line, step) => [inside(x + step, y + line - 1), inside(x + step, y + line)],
    (line, step) => ({ x: x + step, y: y + line }),
  );
  scan(
    width,
    height,
    (line, step) => [inside(x + line - 1, y + step), inside(x + line, y + step)],
    (line, step) => ({ x: x + line, y: y + step }),
  );
  return edges;
}
