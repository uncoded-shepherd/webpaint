import { describe, expect, it } from 'vitest';
import type { TextRun, TextStyle } from '../src/index.ts';
import {
  DEFAULT_TEXT_STYLE,
  caretAt,
  layoutText,
  positionAt,
  selectionRects,
} from '../src/index.ts';
import { resolveDirection, visualOrder } from '../src/text/bidi.ts';
import { breakOpportunities, graphemeBoundaries, wordAt } from '../src/text/lineBreaks.ts';
import { plainMeasurer } from './helpers.ts';

/** 20 px letters are 10 wide, spaces 5, lines 24 tall with the baseline at 18. */
const style = (patch: Partial<TextStyle> = {}): TextStyle => ({
  ...DEFAULT_TEXT_STYLE,
  pointSize: 20,
  ...patch,
});
const run = (text: string, patch: Partial<TextStyle> = {}): TextRun => ({
  text,
  style: style(patch),
});
const layout = (text: string | TextRun[], width = 100) =>
  layoutText(typeof text === 'string' ? [run(text)] : text, width, plainMeasurer, style());
const linesOf = (text: string | TextRun[], width = 100): string[] => {
  const result = layout(text, width);
  return result.lines.map(({ start, end }) => result.text.slice(start, end));
};
const pieces = (text: string): string[] => {
  const ends = breakOpportunities(text);
  return ends.map((end, i) => text.slice(ends[i - 1] ?? 0, end));
};
const caret = (offset: number, isLineEnd = false) => ({ offset, isLineEnd });

describe('Where a line may break', () => {
  it.each([
    ['one two  three', ['one ', 'two  ', 'three']],
    ['well-known e-mail', ['well-', 'known ', 'e-', 'mail']],
    ['from -5 to 2020-12', ['from ', '-5 ', 'to ', '2020-12']],
    ['a\u00a0b c\u2060d', ['a\u00a0b ', 'c\u2060d']],
    ['日本語、です', ['日', '本', '語、', 'で', 'す']],
    ['「日本」とXY', ['「日', '本」', 'と', 'XY']],
    ['キャッチ', ['キャッ', 'チ']],
    ['한국어', ['한', '국', '어']],
    ['hi👍🏽👨\u200d👩\u200d👧ok', ['hi', '👍🏽', '👨\u200d👩\u200d👧', 'ok']],
    ['wait... (what?)', ['wait... ', '(what?)']],
    ['สว\u0e31สด\u0e35คร\u0e31บ', ['สว\u0e31สด\u0e35', 'คร\u0e31บ']],
    ['© 2026™ x', ['© ', '2026™ ', 'x']],
  ])('%s', (text, expected) => {
    expect(pieces(text)).toEqual(expected);
  });

  it('A caret never lands inside an emoji or an accented letter', () => {
    expect(graphemeBoundaries('ae\u0301👨\u200d👩\u200d👧b')).toEqual([0, 1, 3, 11, 12]);
    expect(graphemeBoundaries('')).toEqual([0]);
  });

  it('A double click takes a word, and stays in its paragraph', () => {
    expect(wordAt('one two\nthree', 5)).toEqual({ start: 4, end: 7 });
    expect(wordAt('one two\nthree', 7)).toEqual({ start: 4, end: 7 });
    expect(wordAt('one two\nthree', 8)).toEqual({ start: 8, end: 13 });
    expect(wordAt('a\n\nb', 2)).toEqual({ start: 2, end: 2 });
  });
});

describe('Lines', () => {
  it('Wraps at spaces, which hang over the edge', () => {
    // "aaaa bbbb" is 85 wide; a space after it would not fit and does not matter.
    expect(linesOf('aaaa bbbb cccc', 85)).toEqual(['aaaa bbbb ', 'cccc']);
    expect(linesOf('aaaa bbbb cccc', 84)).toEqual(['aaaa ', 'bbbb ', 'cccc']);
    expect(linesOf('aaaa      ', 40)).toEqual(['aaaa      ']);
  });

  it('Cuts a word longer than the box, at least one letter at a time', () => {
    expect(linesOf('abcdefgh ij', 35)).toEqual(['abc', 'def', 'gh ', 'ij']);
    expect(linesOf('ab👨\u200d👩\u200d👧', 1)).toEqual(['a', 'b', '👨\u200d👩\u200d👧']);
  });

  it('Keeps every newline, and one line for the caret after the last', () => {
    expect(linesOf('a\n\nb\n')).toEqual(['a', '', 'b', '']);
    expect(layout('a\n\nb\n').height).toBe(96);
    expect(linesOf('')).toEqual(['']);
    expect(layout('').height).toBe(24);
  });

  it('A long text wraps the same however far apart its breaks are', () => {
    const text = Array.from({ length: 400 }, (_, i) => 'x'.repeat(1 + ((i * 7) % 9))).join(' ');
    const slow: string[] = [];
    let line = '';
    for (const word of text.split(' ')) {
      const next = line === '' ? word : `${line} ${word}`;
      if (plainMeasurer.advance(next, style(), false) > 200) {
        slow.push(line);
        line = word;
      } else line = next;
    }
    slow.push(line);
    expect(linesOf(text, 200).map((each) => each.trimEnd())).toEqual(slow);
  });

  it('A box as wide as its text does not wrap it', () => {
    const text = 'Some Words to Fit';
    const { width } = layoutText([run(text, { pointSize: 13.7 })], 1000, plainMeasurer);
    expect(layoutText([run(text, { pointSize: 13.7 })], width, plainMeasurer).lines).toHaveLength(
      1,
    );
  });

  it('The tallest letters on a line set its height and baseline', () => {
    const { lines } = layout([run('a'), run('b', { pointSize: 40 }), run('c\nd')], 200);
    expect(lines.map(({ top, baseline, height }) => [top, baseline, height])).toEqual([
      [0, 36, 48],
      [48, 66, 24],
    ]);
    expect(lines[0]!.pieces.map(({ text, x }) => [text, x])).toEqual([
      ['a', 0],
      ['b', 10],
      ['c', 30],
    ]);
  });

  it('Every paragraph has its own alignment, on whole pixels', () => {
    const { lines } = layout([
      run('ab\n'),
      run('cde \n', { alignment: 'centre' }),
      run('f', { alignment: 'right' }),
    ]);
    expect(lines.map((line) => line.pieces[0]!.x)).toEqual([0, 35, 90]);
    expect(layout([run('ab', { alignment: 'centre' })], 101).lines[0]!.pieces[0]!.x).toBe(40);
  });

  it('An empty paragraph puts the caret where its alignment does', () => {
    const lines = layout([run('a\n'), run('\n', { alignment: 'right' })]);
    expect(caretAt(lines, caret(2)).x).toBe(100);
  });
});

describe('Right to left', () => {
  it('Finds the direction of a paragraph and of the runs in it', () => {
    expect(resolveDirection('abc 12')).toEqual({
      isRightToLeft: false,
      runs: [{ start: 0, end: 6, level: 0 }],
    });
    expect(resolveDirection('ab אב גד cd').runs).toEqual([
      { start: 0, end: 3, level: 0 },
      { start: 3, end: 8, level: 1 },
      { start: 8, end: 11, level: 0 },
    ]);
    expect(resolveDirection('אב 1.5 גד').runs).toEqual([
      { start: 0, end: 3, level: 1 },
      { start: 3, end: 6, level: 2 },
      { start: 6, end: 9, level: 1 },
    ]);
  });

  it('Puts the runs of a line in the order they are read', () => {
    const order = (levels: number[]): number[] =>
      visualOrder(levels.map((level, i) => ({ level, i }))).map(({ i }) => i);
    expect(order([1, 2, 1])).toEqual([2, 1, 0]);
    expect(order([0, 1, 2, 1, 0])).toEqual([0, 3, 2, 1, 4]);
  });

  it('The caret and the pointer run the other way inside it', () => {
    const line = layout([run('אבג', { alignment: 'right' })]);
    expect([0, 1, 2, 3].map((offset) => caretAt(line, caret(offset)).x)).toEqual([100, 90, 80, 70]);
    expect(positionAt(line, 99, 5).offset).toBe(0);
    expect(positionAt(line, 82, 5).offset).toBe(2);
    expect(positionAt(line, 3, 5).offset).toBe(3);
    expect(selectionRects(line, 0, 1)).toEqual([{ x: 90, y: 0, width: 10, height: 24 }]);
  });

  it('Spaces at the end of a line move no letters', () => {
    const [plain, spaced] = ['אבג', 'אבג  '].map((text) => layout(text).lines[0]!.pieces.at(-1)!);
    expect(spaced).toEqual(plain);
  });
});

describe('Caret, pointer and selection', () => {
  const wrapped = layout('aaaa bbbb', 45);

  it('The end of a wrapped line and the start of the next are two places', () => {
    expect(caretAt(wrapped, caret(5))).toMatchObject({ x: 0, top: 24 });
    expect(caretAt(wrapped, caret(5, true))).toMatchObject({ x: 45, top: 0 });
    expect(positionAt(wrapped, 400, 3)).toEqual(caret(5, true));
    expect(positionAt(wrapped, -9, 30)).toEqual(caret(5));
    expect(positionAt(wrapped, 400, 300)).toEqual(caret(9));
  });

  it('Every position maps to a caret and back', () => {
    const text = layout([run('one Two '), run('three\n\nfour', { pointSize: 11 })], 60);
    for (const { start, end, top, height } of text.lines) {
      for (let offset = start; offset <= end; offset++) {
        const at = caret(offset, offset === end && offset > start);
        const { x } = caretAt(text, at);
        expect(positionAt(text, x, top + height / 2).offset, `offset ${offset}`).toBe(offset);
      }
    }
  });

  it('A selection lights whole lines, across styles and newlines', () => {
    const text = layout([run('ab'), run('cd\n'), run('ef')], 100);
    expect(selectionRects(text, 1, 6)).toEqual([
      { x: 10, y: 0, width: 36, height: 24 },
      { x: 0, y: 24, width: 10, height: 24 },
    ]);
    expect(selectionRects(text, 2, 2)).toEqual([]);
    expect(selectionRects(layout('a\n\nb'), 2, 3)).toEqual([{ x: 0, y: 24, width: 6, height: 24 }]);
  });
});
