import { describe, expect, it } from 'vitest';
import type { TextStyle } from '../src/index.ts';
import {
  COLOUR_BLACK,
  DEFAULT_TEXT_STYLE,
  MAXIMUM_TEXT_BYTES,
  TextSession,
  fitTextBox,
  isValidTextObject,
  layoutText,
  moveTextBox,
  openTextBox,
  pixelRect,
  point,
  resizeTextBox,
} from '../src/index.ts';
import { hex, plainMeasurer } from './helpers.ts';

const base: TextStyle = { ...DEFAULT_TEXT_STYLE, pointSize: 20 };
const bold = { ...base, isBold: true };
const empty = (): TextSession => new TextSession([], base);
const holding = (text: string): TextSession => new TextSession([{ text, style: base }], base);
const typeIn = (session: TextSession, text: string): void => {
  for (const letter of text) session.insert(letter, 'type');
};
const layoutOf = (session: TextSession, width = 45) =>
  layoutText(session.runs, width, plainMeasurer, session.typingStyle);

describe('Typing', () => {
  it('Goes in at the caret, over the selection, and moves the caret after it', () => {
    const session = holding('one three');
    session.select(4, 4);
    typeIn(session, 'two ');
    expect(session.text).toBe('one two three');
    expect(session.selection).toEqual({ anchor: 8, head: 8 });
    session.select(7, 4);
    session.insert('2');
    expect(session.text).toBe('one 2 three');
    expect(session.selectedText).toBe('');
  });

  it('Text from outside keeps its letters and newlines, and nothing that is not text', () => {
    const session = empty();
    session.insert('a\r\nb\rc\u2028d\te\u0000\u001b\u0085<b>&amp;</b>');
    expect(session.text).toBe('a\nb\nc\nd    e<b>&amp;</b>');
  });

  it('More than a document can hold is refused, and nothing changes', () => {
    const session = holding('é');
    const room = MAXIMUM_TEXT_BYTES - 2;
    expect(session.insert('x'.repeat(room + 1))).toBe(false);
    expect(session.text).toBe('é');
    expect(session.canUndo).toBe(false);
    expect(session.insert('x'.repeat(room))).toBe(true);
    expect(session.insert('y', 'type')).toBe(false);
    session.select(0, 1);
    expect(session.insert('yy')).toBe(true);
    const { runs } = session;
    expect(isValidTextObject({ id: 'a', frame: pixelRect(0, 0, 9, 9), runs })).toBe(true);
  });

  it('A box is no larger than a picture can be', () => {
    const runs = [{ text: 'a', style: DEFAULT_TEXT_STYLE }];
    const sized = (width: number, height: number) =>
      isValidTextObject({ id: 'a', frame: pixelRect(0, 0, width, height), runs });
    expect(sized(8192, 4096)).toBe(true);
    expect(sized(20_000, 1677)).toBe(true);
    expect(sized(8192, 4097), 'each side is fine, the two together are not').toBe(false);
    expect(sized(20_000, 20_000)).toBe(false);
  });

  it('A thousand runs are no trouble', () => {
    const session = empty();
    for (let i = 0; i < 1025; i++) {
      session.applyStyle({ isBold: i % 2 === 0 });
      session.insert('x');
    }
    expect(session.runs).toHaveLength(1025);
  });
});

describe('Styles', () => {
  it('Change only the selected letters, and keep the selection', () => {
    const session = holding('plain bold plain');
    session.select(6, 10);
    session.applyStyle({ isBold: true });
    expect(session.runs).toEqual([
      { text: 'plain ', style: base },
      { text: 'bold', style: bold },
      { text: ' plain', style: base },
    ]);
    expect(session.selection).toEqual({ anchor: 6, head: 10 });
    expect(session.everyStyle(({ isBold }) => isBold)).toBe(true);
    session.select(0, 10);
    expect(session.style.isBold).toBe(false);
    expect(session.everyStyle(({ isBold }) => isBold)).toBe(false);
    session.applyStyle({ isBold: false });
    session.select(6, 10);
    session.applyStyle({ isBold: false });
    expect(session.runs).toHaveLength(1);
  });

  it('With nothing selected, apply to what is typed next and are no step of their own', () => {
    const session = holding('ab');
    session.select(1, 1);
    session.applyStyle({ isBold: true });
    expect(session.canUndo).toBe(false);
    session.insert('X', 'type');
    expect(session.runs.map(({ text, style }) => [text, style.isBold])).toEqual([
      ['a', false],
      ['X', true],
      ['b', false],
    ]);
    // Moving away and typing takes the style of the text there.
    session.select(3, 3);
    expect(session.typingStyle.isBold).toBe(false);
  });

  it('At the start of a paragraph typing looks like that paragraph', () => {
    const red = { ...base, colour: hex('ff0000') };
    const session = new TextSession(
      [
        { text: 'a\n', style: base },
        { text: 'b', style: red },
      ],
      base,
    );
    session.select(2, 2);
    expect(session.typingStyle).toEqual(red);
    session.select(1, 1);
    expect(session.typingStyle.colour).toEqual(COLOUR_BLACK);
  });

  it('Alignment takes whole paragraphs, whatever part of them is selected', () => {
    const session = holding('one\ntwo\nthree');
    session.select(5, 8);
    session.applyStyle({ alignment: 'right' });
    expect(session.runs.map(({ text, style }) => [text, style.alignment])).toEqual([
      ['one\n', 'left'],
      ['two\n', 'right'],
      ['three', 'left'],
    ]);
    session.select(9, 9);
    session.applyStyle({ alignment: 'centre' });
    expect(session.runs.at(-1)!.style.alignment).toBe('centre');
    expect(session.typingStyle.alignment).toBe('centre');
  });

  it('A box emptied keeps the style that was typed in it', () => {
    const session = new TextSession([{ text: 'ab', style: bold }], base);
    session.select(0, 2);
    session.insert('');
    expect(session.runs).toEqual([]);
    expect(session.typingStyle).toEqual(bold);
  });
});

describe('Undo inside a box', () => {
  it('Goes back word by word, then by command', () => {
    const session = empty();
    typeIn(session, 'one two');
    session.select(0, 3);
    session.applyStyle({ isBold: true });
    session.select(7, 7);
    session.replace(6, 7, '', 'delete');
    session.replace(5, 6, '', 'delete');
    expect(session.text).toBe('one t');

    session.undo();
    expect(session.text).toBe('one two');
    expect(session.runs).toHaveLength(2);
    session.undo();
    expect(session.runs).toHaveLength(1);
    expect(session.selection).toEqual({ anchor: 0, head: 3 });
    session.undo();
    expect(session.text).toBe('one');
    session.undo();
    expect(session.text).toBe('');
    expect(session.undo()).toBe(false);
    for (let i = 0; i < 4; i++) session.redo();
    expect(session.text).toBe('one t');
    expect(session.canRedo).toBe(false);
  });

  it('Moving the caret starts a new step, and so does an edit after undo', () => {
    const session = empty();
    typeIn(session, 'ab');
    session.select(0, 0);
    typeIn(session, 'cd');
    session.undo();
    expect(session.text).toBe('ab');
    typeIn(session, 'x');
    expect(session.canRedo).toBe(false);
  });
});

describe('An input method', () => {
  it('Replaces its own text until it is done, as one step', () => {
    const session = holding('ab');
    session.select(1, 1);
    session.beginComposition();
    session.compose('に');
    session.compose('にほん');
    expect(session.text).toBe('aにほんb');
    expect(session.composition).toMatchObject({ start: 1, end: 4 });
    session.compose('日本');
    session.endComposition();
    expect(session.text).toBe('a日本b');
    expect(session.selection).toEqual({ anchor: 3, head: 3 });
    expect(session.composition).toBeNull();
    session.undo();
    expect(session.text).toBe('ab');
  });

  it('One given up on leaves no step', () => {
    const session = holding('ab');
    session.beginComposition();
    session.compose('x');
    session.compose('');
    session.endComposition();
    expect(session.text).toBe('ab');
    expect(session.canUndo).toBe(false);
  });

  it('Replaces the selection it starts on', () => {
    const session = holding('abc');
    session.select(0, 2);
    session.beginComposition();
    session.compose('ñ');
    session.endComposition();
    expect(session.text).toBe('ñc');
  });
});

describe('Lines as they are wrapped', () => {
  it('Up and down keep to a column, through shorter lines', () => {
    const session = holding('aaaa\nb\ncccc');
    session.select(3, 3);
    session.moveByLines(1, false, layoutOf(session));
    expect(session.selection.head).toBe(6);
    session.moveByLines(1, false, layoutOf(session));
    expect(session.selection.head).toBe(10);
    session.moveByLines(-2, true, layoutOf(session));
    expect(session.selection).toEqual({ anchor: 10, head: 3 });
    session.moveByLines(-1, false, layoutOf(session));
    expect(session.selection.head).toBe(0);
    session.moveByLines(9, false, layoutOf(session));
    expect(session.selection.head).toBe(11);
  });

  it('Home and End go to the ends of the wrapped line', () => {
    const session = holding('aaaa bbbb cccc');
    session.select(7, 7);
    session.moveToLineEdge('end', false, layoutOf(session));
    expect(session.head).toEqual({ offset: 10, isLineEnd: true });
    session.moveToLineEdge('start', true, layoutOf(session));
    expect(session.selection).toEqual({ anchor: 10, head: 5 });
  });

  it('A double click takes a word and a triple click a paragraph', () => {
    const session = holding('one two\nthree');
    session.selectWordAt(5);
    expect(session.selectedText).toBe('two');
    session.selectParagraphAt(5);
    expect(session.selectedText).toBe('one two\n');
  });
});

describe('The box', () => {
  const canvas = { width: 400, height: 300 };

  it('A click makes one line, inside the canvas', () => {
    const open = (x: number, y: number, size = 20, line = 24) =>
      openTextBox(pixelRect(x, y, 1, 1), canvas, size, line);
    expect(open(10, 20)).toEqual(pixelRect(10, 20, 240, 24));
    expect(open(350, 290)).toEqual(pixelRect(320, 276, 80, 24));
    expect(open(5, 5, 100, 120)).toEqual(pixelRect(0, 5, 400, 120));
    expect(openTextBox(pixelRect(0, 0, 1, 1), { width: 30, height: 10 }, 20, 24)).toEqual(
      pixelRect(0, 0, 30, 10),
    );
  });

  it('A drag is taken as drawn, as far as it is on the canvas', () => {
    expect(openTextBox(pixelRect(380, 280, 60, 60), canvas, 20, 24)).toEqual(
      pixelRect(380, 280, 20, 20),
    );
    expect(openTextBox(pixelRect(500, 280, 60, 60), canvas, 20, 24)).toBeNull();
    // Too flat to be meant as a box.
    expect(openTextBox(pixelRect(10, 10, 100, 7), canvas, 20, 24)!.height).toBe(24);
  });

  it('Grows with the text and never under the height somebody gave it', () => {
    const box = pixelRect(0, 0, 100, 50);
    expect(fitTextBox({ box, floor: 50 }, 24).height).toBe(50);
    expect(fitTextBox({ box, floor: 50 }, 72).height).toBe(72);
    expect(fitTextBox({ box, floor: 0 }, 24).height).toBe(24);
  });

  it('Handles move their own edges, and stop at the canvas and at the text', () => {
    const start = { box: pixelRect(100, 100, 100, 50), floor: 50 };
    const resize = (handle: Parameters<typeof resizeTextBox>[1], x: number, y: number) =>
      resizeTextBox(start, handle, point(x, y), canvas, (width) => (width < 60 ? 72 : 24));
    expect(resize('right', 30, 99)).toEqual({ box: pixelRect(100, 100, 130, 50), floor: 50 });
    expect(resize('right', 999, 0).box).toEqual(pixelRect(100, 100, 300, 50));
    expect(resize('left', 999, 0).box).toEqual(pixelRect(192, 100, 8, 72));
    expect(resize('left', -999, 0).box).toEqual(pixelRect(0, 100, 200, 50));
    expect(resize('bottomRight', 0, 20).box).toEqual(pixelRect(100, 100, 100, 70));
    expect(resize('bottom', 0, -40).box).toEqual(pixelRect(100, 100, 100, 24));
    expect(resize('top', 0, 10).box).toEqual(pixelRect(100, 110, 100, 40));
    expect(resize('top', 0, 45).box).toEqual(pixelRect(100, 126, 100, 24));
    expect(resize('topLeft', -20, -30).box).toEqual(pixelRect(80, 70, 120, 80));
    // Narrower wraps the text, which grows the bottom and leaves the top alone.
    expect(resize('topRight', -60, 0).box).toEqual(pixelRect(100, 100, 40, 72));
  });

  it('A box sized by its text still follows the text after a drag sideways', () => {
    const start = { box: pixelRect(100, 100, 100, 72), floor: 0 };
    for (const handle of ['right', 'topRight', 'bottomRight'] as const) {
      expect(resizeTextBox(start, handle, point(50, 0), canvas, () => 48)).toEqual({
        box: pixelRect(100, 100, 150, 48),
        floor: 0,
      });
    }
  });

  it('Moves anywhere it can still be caught', () => {
    const box = pixelRect(100, 100, 100, 50);
    expect(moveTextBox(box, point(-5, 40), canvas)).toEqual(pixelRect(0, 40, 100, 50));
    expect(moveTextBox(box, point(999, 999), canvas)).toEqual(pixelRect(392, 292, 100, 50));
  });
});
