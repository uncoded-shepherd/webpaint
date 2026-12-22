import { plainText } from './layout.ts';
import type { TextRun, TextStyle } from './textModel.ts';
import { textStylesEqual } from './textModel.ts';

/** Runs with nothing empty in them and no two neighbours alike. */
export function joinRuns(runs: readonly TextRun[]): readonly TextRun[] {
  const joined: TextRun[] = [];
  for (const run of runs) {
    if (run.text === '') continue;
    const last = joined.at(-1);
    if (last && (last.style === run.style || textStylesEqual(last.style, run.style))) {
      joined[joined.length - 1] = { text: last.text + run.text, style: last.style };
    } else joined.push(run);
  }
  return joined;
}

export function sliceRuns(runs: readonly TextRun[], from: number, to: number): TextRun[] {
  const slice: TextRun[] = [];
  let start = 0;
  for (const { text, style } of runs) {
    const part = text.slice(Math.max(0, from - start), Math.max(0, to - start));
    if (part !== '') slice.push({ text: part, style });
    start += text.length;
  }
  return slice;
}

export const replaceRange = (
  runs: readonly TextRun[],
  from: number,
  to: number,
  insert: readonly TextRun[],
): readonly TextRun[] =>
  joinRuns([...sliceRuns(runs, 0, from), ...insert, ...sliceRuns(runs, to, Infinity)]);

export const restyleRange = (
  runs: readonly TextRun[],
  from: number,
  to: number,
  change: (style: TextStyle) => TextStyle,
): readonly TextRun[] =>
  replaceRange(
    runs,
    from,
    to,
    sliceRuns(runs, from, to).map(({ text, style }) => ({ text, style: change(style) })),
  );

/** The style of the character an offset points at; `undefined` past the end. */
export const styleAt = (runs: readonly TextRun[], offset: number): TextStyle | undefined =>
  sliceRuns(runs, offset, offset + 1)[0]?.style;

/** What typing at an offset looks like: the letter before it, unless that is another paragraph's. */
export function typingStyleAt(runs: readonly TextRun[], offset: number): TextStyle | undefined {
  const text = plainText(runs);
  const startsParagraph = offset === 0 || text[offset - 1] === '\n';
  return (
    (startsParagraph ? styleAt(runs, offset) : undefined) ??
    styleAt(runs, offset - 1) ??
    styleAt(runs, offset)
  );
}

/** The whole paragraphs a range touches, the last one's newline included. */
export function paragraphRange(text: string, from: number, to: number): [number, number] {
  const start = from === 0 ? 0 : text.lastIndexOf('\n', from - 1) + 1;
  // A selection that ends at the start of a paragraph does not reach into it.
  const newline = text.indexOf('\n', to > from ? to - 1 : to);
  return [start, newline < 0 ? text.length : newline + 1];
}

/**
 * Text from outside, as the editor keeps it: one kind of newline, spaces for
 * tabs, and none of the control characters that draw as boxes or as nothing.
 */
export const cleanText = (text: string): string =>
  text
    .replace(/\r\n?|[\u2028\u2029\v\f]/g, '\n')
    .replace(/\t/g, '    ')
    .replace(/(?!\n)\p{Cc}/gu, '');
