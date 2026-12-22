import type { TextLayout, TextPosition } from './layout.ts';
import { caretAt, lineIndexAt, plainText, positionOnLine } from './layout.ts';
import { wordAt } from './lineBreaks.ts';
import {
  cleanText,
  joinRuns,
  paragraphRange,
  replaceRange,
  restyleRange,
  sliceRuns,
  typingStyleAt,
} from './styledText.ts';
import type { TextRun, TextStyle } from './textModel.ts';
import { MAXIMUM_TEXT_BYTES, textStylesEqual, utf8Length } from './textModel.ts';

/** Both ends of a selection. `head` is the end that moves; equal ends are a caret. */
export interface TextSelection {
  readonly anchor: number;
  readonly head: number;
}

/** What an edit was, so that a run of the same kind is undone in one step. */
export type TextEditKind = 'type' | 'delete' | 'other';

interface Snapshot {
  readonly runs: readonly TextRun[];
  readonly selection: TextSelection;
  readonly typing: TextStyle;
}

/** Far more than anyone steps back, and the snapshots share their text. */
const MAXIMUM_STEPS = 500;

/**
 * One open text box: its runs, its selection and its own undo. It knows nothing
 * of keys, the pointer or the clipboard; the view turns those into calls.
 */
export class TextSession {
  private current: readonly TextRun[];
  private plain: string;
  private selected: TextSelection;
  private isLineEnd = false;
  /** Set by a style chosen at a caret, or by the text there. What typing comes out in. */
  private typing: TextStyle;
  /** Up and down keep to this column through shorter lines. */
  private goalX: number | null = null;
  private past: Snapshot[] = [];
  private future: Snapshot[] = [];
  private lastKind: TextEditKind | null = null;
  /** The text an input method is still working on. */
  private composed: { start: number; end: number; recorded: boolean } | null = null;

  constructor(runs: readonly TextRun[], typingStyle: TextStyle) {
    this.current = joinRuns(runs);
    this.plain = plainText(this.current);
    const end = this.plain.length;
    this.selected = { anchor: end, head: end };
    this.typing = typingStyleAt(this.current, end) ?? typingStyle;
  }

  get runs(): readonly TextRun[] {
    return this.current;
  }
  get text(): string {
    return this.plain;
  }
  get selection(): TextSelection {
    return this.selected;
  }
  get from(): number {
    return Math.min(this.selected.anchor, this.selected.head);
  }
  get to(): number {
    return Math.max(this.selected.anchor, this.selected.head);
  }
  get head(): TextPosition {
    return { offset: this.selected.head, isLineEnd: this.isLineEnd };
  }
  get typingStyle(): TextStyle {
    return this.typing;
  }
  get composition(): { readonly start: number; readonly end: number } | null {
    return this.composed;
  }
  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }
  get selectedText(): string {
    return this.plain.slice(this.from, this.to);
  }

  /** The style the controls show: of the first selected letter, or of the next one typed. */
  get style(): TextStyle {
    return sliceRuns(this.current, this.from, this.to)[0]?.style ?? this.typing;
  }

  /** Whether all of the selection passes, for a button that turns something off. */
  everyStyle(test: (style: TextStyle) => boolean): boolean {
    const runs = sliceRuns(this.current, this.from, this.to);
    return runs.length > 0 ? runs.every(({ style }) => test(style)) : test(this.typing);
  }

  // The caret and the selection.

  /** Takes the typing style from the text there. */
  select(anchor: number, head: number, isLineEnd = false): void {
    const within = (offset: number): number => Math.max(0, Math.min(this.plain.length, offset));
    const next = { anchor: within(anchor), head: within(head) };
    this.goalX = null;
    this.isLineEnd = isLineEnd;
    if (next.anchor === this.selected.anchor && next.head === this.selected.head) return;
    this.selected = next;
    this.lastKind = null;
    this.typing = typingStyleAt(this.current, this.from) ?? this.typing;
  }

  selectWordAt(offset: number): void {
    const { start, end } = wordAt(this.plain, offset);
    this.select(start, end);
  }

  selectParagraphAt(offset: number): void {
    this.select(...paragraphRange(this.plain, offset, offset));
  }

  /** Up and down by lines as they are wrapped, which only the layout knows. */
  moveByLines(count: number, isExtending: boolean, layout: TextLayout): void {
    const index = lineIndexAt(layout, this.head);
    const x = this.goalX ?? caretAt(layout, this.head).x;
    const target = index + count;
    const to: TextPosition =
      target < 0
        ? { offset: 0, isLineEnd: false }
        : target >= layout.lines.length
          ? { offset: this.plain.length, isLineEnd: false }
          : positionOnLine(layout, target, x);
    this.select(isExtending ? this.selected.anchor : to.offset, to.offset, to.isLineEnd);
    this.goalX = x;
  }

  moveToLineEdge(edge: 'start' | 'end', isExtending: boolean, layout: TextLayout): void {
    const index = lineIndexAt(layout, this.head);
    const line = layout.lines[index]!;
    const offset = edge === 'start' ? line.start : line.end;
    const wraps = edge === 'end' && !line.endsParagraph && index < layout.lines.length - 1;
    this.select(isExtending ? this.selected.anchor : offset, offset, wraps);
  }

  // Editing.

  /**
   * Put text where the selection is. `false` when the box would hold more than a
   * document can; nothing changes then.
   */
  insert(text: string, kind: TextEditKind = 'other'): boolean {
    return this.replace(this.from, this.to, text, kind);
  }

  replace(from: number, to: number, text: string, kind: TextEditKind = 'other'): boolean {
    const clean = cleanText(text);
    if (from === to && clean === '') return true;
    if (!this.hasRoomFor(from, to, clean)) return false;
    // A new word starts a new step, so undo goes back word by word and not to the start.
    const joins =
      kind !== 'other' &&
      kind === this.lastKind &&
      from <= this.selected.head &&
      to >= this.selected.head &&
      !(kind === 'type' && (/^\s/.test(clean) ? !/\s$/.test(this.plain.slice(0, from)) : false));
    if (!joins) this.record();
    this.put(from, to, clean);
    this.lastKind = kind;
    return true;
  }

  /**
   * Change the style of the selection, or of what is typed next. Alignment is a
   * property of whole paragraphs, whatever part of them is selected.
   */
  applyStyle(patch: Partial<TextStyle>): void {
    const { alignment, ...letters } = patch;
    let next = this.current;
    if (Object.keys(letters).length > 0 && this.from < this.to) {
      next = restyleRange(next, this.from, this.to, (style) => ({ ...style, ...letters }));
    }
    if (alignment !== undefined) {
      const [start, end] = paragraphRange(this.plain, this.from, this.to);
      next = restyleRange(next, start, end, (style) => ({ ...style, alignment }));
    }
    const typing = { ...this.typing, ...patch };
    const changes =
      next.length !== this.current.length ||
      next.some((run, i) => !textStylesEqual(run.style, this.current[i]!.style));
    if (changes) {
      this.record();
      this.current = next;
    }
    this.typing = typing;
    this.lastKind = null;
  }

  // An input method composing: it replaces its own text until it is done.

  beginComposition(): void {
    this.composed = { start: this.from, end: this.to, recorded: false };
  }

  /** `false` when there is no room, as for `insert`. */
  compose(text: string, caret = text.length): boolean {
    const composed = this.composed;
    if (!composed) return this.insert(text, 'type');
    const clean = cleanText(text);
    if (!this.hasRoomFor(composed.start, composed.end, clean)) return false;
    if (!composed.recorded && (clean !== '' || composed.end > composed.start)) {
      this.record();
      composed.recorded = true;
    }
    this.put(composed.start, composed.end, clean);
    composed.end = composed.start + clean.length;
    const head = composed.start + Math.min(caret, clean.length);
    this.selected = { anchor: head, head };
    return true;
  }

  endComposition(): void {
    const composed = this.composed;
    this.composed = null;
    if (!composed?.recorded) return;
    this.selected = { anchor: composed.end, head: composed.end };
    this.lastKind = null;
    // One given up on leaves the text as it was, and then there is nothing to undo.
    const before = this.past.at(-1);
    if (before && plainText(before.runs) === this.plain) this.past.pop();
  }

  // Undo inside the box. The document sees the whole session as one step.

  undo(): boolean {
    return this.step(this.past, this.future);
  }
  redo(): boolean {
    return this.step(this.future, this.past);
  }

  private step(from: Snapshot[], to: Snapshot[]): boolean {
    const snapshot = from.pop();
    if (!snapshot) return false;
    to.push(this.snapshot());
    this.current = snapshot.runs;
    this.plain = plainText(snapshot.runs);
    this.selected = snapshot.selection;
    this.typing = snapshot.typing;
    this.isLineEnd = false;
    this.goalX = null;
    this.lastKind = null;
    this.composed = null;
    return true;
  }

  private snapshot(): Snapshot {
    return { runs: this.current, selection: this.selected, typing: this.typing };
  }

  private record(): void {
    this.past.push(this.snapshot());
    if (this.past.length > MAXIMUM_STEPS) this.past.shift();
    this.future = [];
  }

  private hasRoomFor(from: number, to: number, text: string): boolean {
    const removed = this.plain.slice(from, to);
    return (
      utf8Length(this.plain) - utf8Length(removed) + utf8Length(text) <= MAXIMUM_TEXT_BYTES ||
      // Whatever is there already may always get shorter.
      utf8Length(text) <= utf8Length(removed)
    );
  }

  private put(from: number, to: number, text: string): void {
    const style = this.typing;
    this.current = replaceRange(this.current, from, to, [{ text, style }]);
    this.plain = plainText(this.current);
    const head = from + text.length;
    this.selected = { anchor: head, head };
    this.isLineEnd = false;
    this.goalX = null;
    // Emptied, the box keeps the style that was typed in it.
    if (text === '') this.typing = typingStyleAt(this.current, head) ?? style;
  }
}
