/**
 * Which way letters run. Enough of UAX #9 to put mixed Hebrew or Arabic and Latin
 * text in the right order on one line; explicit embedding marks are ignored.
 */

const RIGHT_TO_LEFT =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}\u200f\u061c]/u;
const LETTER = /[\p{L}\u200e]/u;
const DIGIT = /\p{Nd}/u;

/** A stretch of one direction. An even level runs left to right, an odd one right to left. */
export interface LevelRun {
  readonly start: number;
  readonly end: number;
  readonly level: number;
}

export interface Direction {
  readonly isRightToLeft: boolean;
  /** In reading order, covering the whole paragraph. */
  readonly runs: readonly LevelRun[];
}

export function resolveDirection(paragraph: string): Direction {
  const whole = { start: 0, end: paragraph.length, level: 0 };
  if (!RIGHT_TO_LEFT.test(paragraph)) return { isRightToLeft: false, runs: [whole] };

  // One entry per code point: R, L, a digit, or something that follows its neighbours.
  const items: { start: number; end: number; kind: 'R' | 'L' | 'N' | '-' }[] = [];
  for (let start = 0; start < paragraph.length;) {
    const character = String.fromCodePoint(paragraph.codePointAt(start)!);
    const kind = DIGIT.test(character)
      ? 'N'
      : RIGHT_TO_LEFT.test(character)
        ? 'R'
        : LETTER.test(character)
          ? 'L'
          : '-';
    items.push({ start, end: start + character.length, kind });
    start += character.length;
  }

  const first = items.find(({ kind }) => kind === 'R' || kind === 'L');
  const base = first?.kind === 'R' ? 1 : 0;
  const levels = new Array<number>(items.length);
  let strong: 'R' | 'L' = base === 1 ? 'R' : 'L';
  for (let i = 0; i < items.length; i++) {
    const { kind } = items[i]!;
    if (kind === '-') continue;
    if (kind !== 'N') strong = kind;
    levels[i] = kind === 'R' ? 1 : kind === 'N' ? (strong === 'R' ? 2 : base * 2) : base * 2;
  }
  // Marks and spaces go with their neighbours where those agree, else with the paragraph.
  for (let i = 0; i < items.length;) {
    if (items[i]!.kind !== '-') {
      i++;
      continue;
    }
    let end = i;
    while (end < items.length && items[end]!.kind === '-') end++;
    const before = i === 0 ? base : levels[i - 1]!;
    const after = end === items.length ? base : levels[end]!;
    // A decimal point or comma stays inside its number; anything else beside a number is in right-to-left text.
    const inNumber = end === i + 1 && items[i - 1]?.kind === 'N' && items[end]?.kind === 'N';
    const outer = (level: number, index: number): number =>
      items[index]?.kind === 'N' && level === 2 ? 1 : level;
    const level = inNumber
      ? before
      : outer(before, i - 1) === outer(after, end)
        ? outer(before, i - 1)
        : base;
    levels.fill(level, i, end);
    i = end;
  }

  const runs: LevelRun[] = [];
  items.forEach(({ start, end }, i) => {
    const last = runs.at(-1);
    const level = levels[i]!;
    if (last?.level === level) runs[runs.length - 1] = { ...last, end };
    else runs.push({ start, end, level });
  });
  return { isRightToLeft: base === 1, runs };
}

/** Put the pieces of a line in the order they appear on screen, left to right (UAX #9, L2). */
export function visualOrder<T extends { readonly level: number }>(pieces: readonly T[]): T[] {
  const order = [...pieces];
  const highest = Math.max(0, ...order.map((piece) => piece.level));
  for (let level = highest; level > 0; level--) {
    for (let i = 0; i < order.length; i++) {
      if (order[i]!.level < level) continue;
      let end = i;
      while (end < order.length && order[end]!.level >= level) end++;
      order.splice(i, end - i, ...order.slice(i, end).reverse());
      i = end;
    }
  }
  return order;
}
