import type {
  PixelPoint,
  PixelRect,
  RectHandle,
  SizedTextBox,
  TextLayout,
  TextMeasurer,
  TextObject,
  TextStyle,
} from '@app/engine';
import {
  Bitmap,
  TextSession,
  caretAt,
  coloursEqual,
  fitTextBox,
  handleAt,
  insetRect,
  layoutText,
  moveTextBox,
  openTextBox,
  pixelRect,
  positionAt,
  rectContains,
  rectFromCorners,
  resizeTextBox,
  textObjectsEqual,
  textStylesEqual,
} from '@app/engine';
import type { CanvasView, TextLayer } from '../canvas/canvasView.ts';
import type { Viewport } from '../canvas/viewport.ts';
import type { TextActions } from '../commands/actions.ts';
import type { EditorStore } from '../state/store.ts';
import { TextOverlay } from './textOverlay.ts';
import { typedChange } from './typedChange.ts';

/** From the box to the line round it, on screen. Wide enough to take hold of. */
const FRAME_MARGIN = 9;
const DOUBLE_CLICK = 500;
/** How far a click may slip and still be one, on screen. */
const CLICK_SLIP = 4;

const HANDLE_CURSORS: Readonly<Record<RectHandle, string>> = {
  topLeft: 'nwse-resize',
  bottomRight: 'nwse-resize',
  topRight: 'nesw-resize',
  bottomLeft: 'nesw-resize',
  top: 'ns-resize',
  bottom: 'ns-resize',
  left: 'ew-resize',
  right: 'ew-resize',
};

type StyleToggle = 'isBold' | 'isItalic' | 'isUnderlined';
const TOGGLES: Readonly<Record<string, StyleToggle>> = {
  b: 'isBold',
  i: 'isItalic',
  u: 'isUnderlined',
};
const FORMATS: Readonly<Record<string, StyleToggle>> = {
  formatBold: 'isBold',
  formatItalic: 'isItalic',
  formatUnderline: 'isUnderlined',
};

type Gesture =
  | { readonly kind: 'draw'; readonly origin: PixelPoint; box: PixelRect; readonly landed: boolean }
  | {
      readonly kind: 'select';
      /** What the press itself picked: a place, a word or a paragraph. */
      readonly from: number;
      readonly to: number;
      readonly clicks: number;
      readonly x: number;
      readonly y: number;
      isDragging: boolean;
    }
  | { readonly kind: 'move'; readonly start: SizedTextBox; readonly at: PixelPoint }
  | {
      readonly kind: 'resize';
      readonly start: SizedTextBox;
      readonly at: PixelPoint;
      readonly handle: RectHandle;
    };

interface OpenBox {
  readonly id: string;
  readonly isNew: boolean;
  /** All text as it was before, for Escape and for the one undo step. */
  readonly before: readonly TextObject[];
  readonly wasUnsaved: boolean;
  readonly wasExported: boolean;
  readonly session: TextSession;
  readonly field: HTMLTextAreaElement;
  readonly overlay: TextOverlay;
  readonly stop: AbortController;
  sized: SizedTextBox;
  layout: TextLayout;
}

export interface TextEditorOptions {
  readonly store: EditorStore;
  readonly measurer: TextMeasurer;
  /** Mod is Cmd there, and Ctrl elsewhere. */
  readonly isMac: boolean;
  /** Something did not work, and what to do about it. */
  report(message: string, recovery?: string): void;
  /** Something to know in passing, true until the next change. */
  mention(text: string): void;
}

/** Text objects are named the way documents name them. `randomUUID` needs HTTPS; this does not. */
function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5').toUpperCase();
}

/**
 * Editing text in place. What is typed goes into the engine at once and is drawn
 * by it, so there is no preview that could differ from the result. A hidden field
 * takes the keyboard, because only a real field gets input methods, dead keys, the
 * emoji picker and the clipboard.
 */
export class TextEditor implements TextLayer, TextActions {
  /** The engine draws the open box too, so nothing is left out of the picture. */
  readonly editingId = undefined;
  private open: OpenBox | null = null;
  private gesture: Gesture | null = null;
  private lastClick = { time: -Infinity, x: 0, y: 0, count: 0 };
  /** The style the controls were last given, to tell a choice from an echo. */
  private shownStyle: TextStyle;
  private view: CanvasView | null = null;

  constructor(private readonly options: TextEditorOptions) {
    this.shownStyle = options.store.engine.settings.textStyle;
  }

  /** Put it on the canvas. The view needs the editor's actions first, hence apart. */
  attach(view: CanvasView): void {
    this.view = view;
    view.textLayer = this;
    this.options.store.subscribe(() => {
      this.takeStyle();
    });
  }

  get isOpen(): boolean {
    return this.open !== null;
  }
  get draftBox(): PixelRect | null {
    const { gesture } = this;
    return gesture?.kind === 'draw' && gesture.box.width > 1 && gesture.box.height > 1
      ? gesture.box
      : null;
  }

  /** A font arrived: the same text now has other widths. */
  relayout(): void {
    if (this.open) this.show();
  }

  // Opening and closing.

  private openBox(sized: SizedTextBox, object: TextObject | null): void {
    const { view } = this;
    const host = view?.host;
    if (!view || !host) return;
    const { store, measurer } = this.options;
    const { engine } = store;
    const session = new TextSession(object?.runs ?? [], engine.settings.textStyle);
    const field = document.createElement('textarea');
    const open: OpenBox = {
      id: object?.id ?? newId(),
      isNew: object === null,
      before: engine.textObjects,
      wasUnsaved: store.getState().isUnsaved,
      wasExported: store.getState().isExported,
      session,
      field,
      overlay: new TextOverlay(host),
      stop: new AbortController(),
      sized,
      layout: layoutText(session.runs, sized.box.width, measurer, session.typingStyle),
    };
    this.prepareField(open);
    host.append(field);
    this.open = open;
    this.syncField();
    this.focusField();
    store.setEditingText(true);
    this.showStyle();
    view.refreshOverlay();
  }

  /** Reopen a box. Its height stays unless it is exactly the text's. */
  private reopen(object: TextObject): void {
    const { runs, frame } = object;
    const { height } = layoutText(runs, frame.width, this.options.measurer);
    this.openBox({ box: frame, floor: frame.height === height ? 0 : frame.height }, object);
  }

  private startNew(drag: PixelRect): void {
    const { store, measurer } = this.options;
    const { canvas, settings } = store.engine;
    const { textStyle } = settings;
    const { height } = layoutText([], canvas.width, measurer, textStyle);
    const box = openTextBox(drag, canvas, textStyle.pointSize, height);
    if (!box) return;
    this.openBox({ box, floor: box.height === height ? 0 : box.height }, null);
  }

  /** Lands the open box as one undo step. */
  finishEditing(): boolean {
    const { open } = this;
    if (!open || !this.view) return true;
    const { engine } = this.options.store;
    open.session.endComposition();
    const isEmpty = open.session.text.trim() === '';
    this.close(open);
    if (isEmpty) this.view.commit(engine.removeTextObject(open.id, false));
    const name = open.isNew ? 'Text' : isEmpty ? 'Delete text' : 'Edit text';
    this.view.commit(engine.recordTextEdit(open.before, name));
    return true;
  }

  /**
   * Escape: back to how it was. What was typed is work, so it goes into the history
   * first and one Undo brings it back. An empty box, or one that did not change,
   * leaves nothing.
   */
  private abandon(): void {
    const { open, view } = this;
    if (!open || !view) return;
    const { store, mention } = this.options;
    const { engine } = store;
    const { before } = open;
    open.session.endComposition();
    this.close(open);
    const typed = engine.textObjects;
    const isWork = open.session.text.trim() !== '' && !textObjectsEqual(before, typed);
    if (isWork) view.commit(engine.recordTextEdit(before, open.isNew ? 'Text' : 'Edit text'));
    view.commit(engine.restoreTextObjects(before));
    if (isWork) {
      view.commit(engine.recordTextEdit(typed, 'Discard text'));
      mention('Undo brings the text back.');
    }
    if (!open.wasUnsaved) store.markSaved();
    else if (open.wasExported) store.markExported();
  }

  private close(open: OpenBox): void {
    this.open = null;
    this.gesture = null;
    const hadFocus = document.activeElement === open.field;
    open.stop.abort();
    open.field.remove();
    open.overlay.remove();
    this.options.store.setEditingText(false);
    if (hadFocus) this.view?.focus();
  }

  // Showing.

  /** Lay the text out again and hand the result to the engine. */
  private show(): void {
    const { open, view } = this;
    if (!open || !view) return;
    const { store, measurer } = this.options;
    const { session, sized } = open;
    open.layout = layoutText(session.runs, sized.box.width, measurer, session.typingStyle);
    const fitted = fitTextBox(sized, open.layout.height);
    // Never taller than a picture can be: the engine would refuse the whole box.
    const height = Math.min(
      fitted.height,
      Bitmap.maximumDimension - fitted.y,
      Math.floor(Bitmap.maximumPixelCount / fitted.width),
    );
    open.sized = { box: { ...fitted, height }, floor: sized.floor };
    const { engine } = store;
    view.commit(
      session.text === ''
        ? engine.removeTextObject(open.id, false)
        : engine.upsertTextObject(
            { id: open.id, frame: open.sized.box, runs: session.runs },
            false,
          ),
    );
    this.showStyle();
    this.placeField();
    view.refreshOverlay();
  }

  /** After anything typed: shown, mirrored in the field, and in sight. */
  private afterEdit(): void {
    this.show();
    this.syncField();
    this.revealCaret();
  }
  /** After the caret moved, which changes no pixel. */
  private afterMove(): void {
    this.showStyle();
    this.syncField();
    this.placeField();
    this.revealCaret();
    this.view?.refreshOverlay();
  }

  drawOver(viewport: Viewport): void {
    const { open } = this;
    if (!open) return;
    this.placeField();
    const { box } = open.sized;
    open.overlay.draw(viewport, {
      box,
      frame: this.frame(box),
      session: open.session,
      layout: open.layout,
    });
  }

  /** Where the box is taken hold of. */
  private frame(box: PixelRect): PixelRect {
    const zoom = this.view?.viewport.zoom ?? 1;
    return insetRect(box, -Math.max(1, Math.round(FRAME_MARGIN / zoom)));
  }

  /** The caret, in canvas pixels. */
  private caretRect({ session, layout, sized }: OpenBox): PixelRect {
    const { x, top, height } = caretAt(layout, session.head);
    return pixelRect(Math.floor(sized.box.x + x), sized.box.y + top, 1, height);
  }

  private revealCaret(): void {
    const { open, view } = this;
    if (!open || !view) return;
    const rect = this.caretRect(open);
    const { x, y, width, height } = view.viewport.toDevice(rect);
    const { viewport } = view;
    const isInSight =
      x >= 0 && x + width <= viewport.width && y >= 0 && y + height <= viewport.height;
    // A line taller than the window can never be in sight, and must not keep jumping.
    if (!isInSight && height <= viewport.height) view.reveal(rect);
  }

  // Style.

  /** Give the controls the style at the caret. */
  private showStyle(): void {
    const { open } = this;
    if (!open) return;
    const { store } = this.options;
    const { session } = open;
    const style: TextStyle = {
      ...session.style,
      // Lit only when all of it is, so that the first press sets it everywhere.
      isBold: session.everyStyle(({ isBold }) => isBold),
      isItalic: session.everyStyle(({ isItalic }) => isItalic),
      isUnderlined: session.everyStyle(({ isUnderlined }) => isUnderlined),
    };
    this.shownStyle = style;
    // A new object would redraw the options at every letter.
    if (!textStylesEqual(style, store.engine.settings.textStyle)) {
      store.showTextStyle(style);
    }
    const { colours } = store.engine;
    if (!coloursEqual(colours.foreground, style.colour)) {
      store.setColours({ ...colours, foreground: style.colour });
    }
  }

  /** A control was used: only what it changed goes on to the selected letters. */
  private takeStyle(): void {
    const { open, shownStyle } = this;
    const chosen = this.options.store.engine.settings.textStyle;
    if (!open || chosen === shownStyle) return;
    const patch: Record<string, unknown> = {};
    const keys = new Set([...Object.keys(shownStyle), ...Object.keys(chosen)]) as Set<
      keyof TextStyle
    >;
    for (const key of keys) {
      const isSame =
        key === 'colour'
          ? coloursEqual(chosen.colour, shownStyle.colour)
          : chosen[key] === shownStyle[key];
      if (!isSame) patch[key] = chosen[key];
    }
    this.shownStyle = chosen;
    if (Object.keys(patch).length === 0) return;
    open.session.applyStyle(patch as Partial<TextStyle>);
    this.show();
  }

  private toggle(name: StyleToggle): void {
    const { open } = this;
    if (!open) return;
    open.session.applyStyle({ [name]: !open.session.everyStyle((style) => style[name]) });
    this.afterEdit();
  }

  // The hidden field. It holds the same text and selection as the session.

  private prepareField(open: OpenBox): void {
    const { field, session, stop } = open;
    field.className = 'layer';
    field.setAttribute('aria-label', 'Text');
    field.spellcheck = false;
    field.autocomplete = 'off';
    field.setAttribute('autocapitalize', 'off');
    field.setAttribute('autocorrect', 'off');
    // Lines never wrap in here: the box decides where they do, and moves by line
    // are ours.
    field.wrap = 'off';
    const { style } = field;
    style.width = '1px';
    style.padding = '0';
    style.border = '0';
    style.outline = 'none';
    style.margin = '0';
    style.resize = 'none';
    style.overflow = 'hidden';
    style.opacity = '0';
    style.whiteSpace = 'pre';

    const listen = <K extends keyof HTMLElementEventMap>(
      type: K,
      listener: (event: HTMLElementEventMap[K]) => void,
    ): void => {
      field.addEventListener(type, listener, { signal: stop.signal });
    };
    listen('keydown', (event) => {
      this.onKey(event);
    });
    listen('beforeinput', (event) => {
      this.onBeforeInput(event);
    });
    listen('input', (event) => {
      this.onInput(event as InputEvent);
    });
    listen('compositionstart', () => {
      // The method may have picked text of its own to work on again.
      this.takeSelection();
      session.beginComposition();
    });
    listen('compositionend', () => {
      this.compose();
      session.endComposition();
      this.afterEdit();
    });
    listen('keyup', () => {
      this.takeSelection();
    });
    document.addEventListener(
      'selectionchange',
      () => {
        this.takeSelection();
      },
      { signal: stop.signal },
    );
    // A click on a control gives the keyboard back to the canvas; it belongs here.
    this.view?.host?.addEventListener(
      'focus',
      () => {
        this.focusField();
      },
      { signal: stop.signal },
    );
  }

  private focusField(): void {
    this.open?.field.focus({ preventScroll: true });
  }

  /** Under the caret, where an input method opens its window. */
  private placeField(): void {
    const { open, view } = this;
    if (!open || !view) return;
    const { field } = open;
    const { width, height, dpr } = view.viewport;
    const rect = view.viewport.toDevice(this.caretRect(open));
    const tall = Math.max(1, Math.min(rect.height, height));
    // Kept inside, or the browser would scroll the canvas to show it.
    const x = Math.max(0, Math.min(width - dpr, rect.x));
    const y = Math.max(0, Math.min(height - tall, rect.y));
    field.style.height = `${tall / dpr}px`;
    // Small letters make a phone zoom in on the field.
    field.style.fontSize = `${Math.max(16, Math.round((tall / dpr) * 0.8))}px`;
    field.style.transform = `translate(${x / dpr}px, ${y / dpr}px)`;
  }

  private syncField(): void {
    const { open } = this;
    if (!open || open.session.composition) return;
    const { field, session } = open;
    if (field.value !== session.text) field.value = session.text;
    const { from, to, selection } = session;
    const direction = selection.head < selection.anchor ? 'backward' : 'forward';
    const isSame =
      field.selectionStart === from &&
      field.selectionEnd === to &&
      (from === to || (field.selectionDirection === 'backward') === (direction === 'backward'));
    if (!isSame) field.setSelectionRange(from, to, direction);
  }

  /** Moves the field makes itself: by letter, by word, by paragraph, to all. */
  private takeSelection(): void {
    const { open } = this;
    if (!open || document.activeElement !== open.field) return;
    const { field, session } = open;
    if (session.composition || field.value !== session.text) return;
    const { selectionStart, selectionEnd } = field;
    if (selectionStart === session.from && selectionEnd === session.to) return;
    if (field.selectionDirection === 'backward') session.select(selectionEnd, selectionStart);
    else session.select(selectionStart, selectionEnd);
    this.afterMove();
  }

  private onInput(event: InputEvent): void {
    const { open } = this;
    if (!open) return;
    const { session, field } = open;
    if (session.composition) {
      this.compose();
      return;
    }
    const change = typedChange(session.text, session, field.value, field.selectionStart);
    if (!change) return;
    const { inputType } = event;
    const kind = inputType.startsWith('delete')
      ? 'delete'
      : /^insert(Text|LineBreak|Paragraph)$/.test(inputType)
        ? 'type'
        : 'other';
    if (!session.replace(change.from, change.to, change.text, kind)) this.refuse();
    this.afterEdit();
  }

  /** The part of the field an input method is working on, as it is now. */
  private compose(): void {
    const { open } = this;
    const composition = open?.session.composition;
    if (!open || !composition) return;
    const { session, field } = open;
    const { start, end } = composition;
    const after = field.value.length - (session.text.length - end);
    const text = field.value.slice(start, Math.max(start, after));
    if (!session.compose(text, Math.max(0, field.selectionEnd - start))) this.refuse();
    this.show();
    this.revealCaret();
  }

  private refuse(): void {
    this.options.report('That is too much text for one box.', 'Put the rest in a second one.');
  }

  private onBeforeInput(event: InputEvent): void {
    const { open } = this;
    const { inputType } = event;
    if (!open || !event.cancelable) return;
    const format = FORMATS[inputType];
    if (format) {
      event.preventDefault();
      this.toggle(format);
    } else if (inputType === 'historyUndo' || inputType === 'historyRedo') {
      // From the menu of the browser, or a shake. Its history knows nothing of ours.
      event.preventDefault();
      this.stepTyping(inputType === 'historyUndo' ? 'undo' : 'redo');
    }
  }

  stepTyping(way: 'undo' | 'redo'): boolean {
    const { open } = this;
    if (!open) return false;
    if (open.session[way]()) this.afterEdit();
    return true;
  }

  private onKey(event: KeyboardEvent): void {
    const { open } = this;
    // The keys that drive an input method are its own.
    if (!open || event.isComposing || event.keyCode === 229) return;
    if (this.takesKey(open, event)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  private takesKey({ session, layout }: OpenBox, event: KeyboardEvent): boolean {
    const { key, shiftKey, altKey } = event;
    const mod = event.ctrlKey || event.metaKey;
    if (key === 'Escape') {
      this.abandon();
      return true;
    }
    if (altKey) return false;
    if (mod) {
      const letter = key.toLowerCase();
      const toggle = TOGGLES[letter];
      if (key === 'Enter') this.finishEditing();
      else if (letter === 'z') this.stepTyping(shiftKey ? 'redo' : 'undo');
      else if (letter === 'y' && event.ctrlKey) this.stepTyping('redo');
      else if (toggle && !shiftKey) this.toggle(toggle);
      else if (event.metaKey && key === 'ArrowLeft') {
        session.moveToLineEdge('start', shiftKey, layout);
        this.afterMove();
      } else if (event.metaKey && key === 'ArrowRight') {
        session.moveToLineEdge('end', shiftKey, layout);
        this.afterMove();
      } else return false;
      return true;
    }
    const line = Math.max(1, session.typingStyle.pointSize * 1.2);
    const page = Math.max(1, Math.floor(this.viewHeight() / line) - 1);
    const lines = { ArrowUp: -1, ArrowDown: 1, PageUp: -page, PageDown: page }[key];
    if (lines !== undefined) session.moveByLines(lines, shiftKey, layout);
    else if (key === 'Home') session.moveToLineEdge('start', shiftKey, layout);
    else if (key === 'End') session.moveToLineEdge('end', shiftKey, layout);
    else return false;
    this.afterMove();
    return true;
  }

  /** In canvas pixels. */
  private viewHeight(): number {
    const viewport = this.view?.viewport;
    return viewport ? viewport.height / viewport.scale : 0;
  }

  // The pointer.

  press(at: PixelPoint, event: PointerEvent): boolean {
    const { store } = this.options;
    const { engine } = store;
    const clicks = this.countClick(event);
    const { open } = this;
    if (open) {
      if (this.pressOpen(open, at, event, clicks)) return true;
      // Alt picks a color with any tool, and that is not for here.
      if (event.altKey) return false;
      this.finishEditing();
    }
    const { tool } = engine.settings;
    const isText = tool === 'text';
    if (event.altKey || !(isText || (tool === 'select' && clicks === 2))) return false;
    const hit = engine.textObjects.findLast(({ frame }) => rectContains(frame, at));
    if (!hit && !isText) return false;

    this.view?.commit(engine.commitPendingShape());
    this.view?.commit(engine.commitFloating());
    // Out of the way of the letters. And options next to the canvas must not open
    // now: that would move the picture under the pointer in the middle of a press.
    store.tuckOptions();
    if (!hit) {
      const origin = engine.snapped(at);
      const box = rectFromCorners(origin, origin);
      this.gesture = { kind: 'draw', origin, box, landed: open !== null };
      return true;
    }
    if (!isText) {
      // Selecting it was the first click's doing.
      store.noteVisualChange(engine.deselect());
      store.selectTool('text');
    }
    this.reopen(hit);
    this.beginSelecting(at, event, 1);
    return true;
  }

  /** A press while a box is open. False when it is not for the box. */
  private pressOpen(open: OpenBox, at: PixelPoint, event: PointerEvent, clicks: number): boolean {
    const { sized } = open;
    const frame = this.frame(sized.box);
    const handle = handleAt(frame, at, this.view!.handleTolerance);
    const isInside = rectContains(sized.box, at);
    this.endComposing(open);
    if (handle) {
      this.gesture = { kind: 'resize', start: sized, at: this.exact(event), handle };
    } else if (rectContains(frame, at) && (!isInside || this.isMod(event))) {
      this.gesture = { kind: 'move', start: sized, at };
    } else if (isInside) {
      this.beginSelecting(at, event, clicks);
    } else {
      return false;
    }
    this.focusField();
    return true;
  }

  /** On a Mac, Ctrl and a click is the menu there as everywhere. */
  takesCtrlDrag(at: PixelPoint): boolean {
    const { open } = this;
    return !this.options.isMac && !!open && rectContains(this.frame(open.sized.box), at);
  }
  private isMod(event: MouseEvent): boolean {
    return this.options.isMac ? event.metaKey : event.ctrlKey;
  }

  /** A press in the middle of composing keeps what is there, as other editors do. */
  private endComposing({ session, field }: OpenBox): void {
    if (!session.composition) return;
    field.blur();
    session.endComposition();
    this.afterEdit();
  }

  private beginSelecting(at: PixelPoint, event: PointerEvent, clicks: number): void {
    const { open } = this;
    if (!open) return;
    const { session, sized, layout } = open;
    const { x, y } = this.exact(event);
    const to = positionAt(layout, x - sized.box.x, y - sized.box.y);
    if (event.shiftKey) session.select(session.selection.anchor, to.offset, to.isLineEnd);
    else if (clicks === 2) session.selectWordAt(to.offset);
    else if (clicks > 2) session.selectParagraphAt(to.offset);
    else session.select(to.offset, to.offset, to.isLineEnd);
    const { from, selection } = session;
    this.gesture = {
      kind: 'select',
      from: event.shiftKey ? selection.anchor : from,
      to: event.shiftKey ? selection.anchor : session.to,
      clicks: event.shiftKey ? 1 : clicks,
      x: event.clientX,
      y: event.clientY,
      isDragging: false,
    };
    this.afterMove();
    this.view?.setPointer(at);
  }

  move(at: PixelPoint, event: PointerEvent): void {
    const { open, gesture } = this;
    if (!gesture) return;
    const { engine } = this.options.store;
    if (gesture.kind === 'draw') {
      const to = engine.snapped(at);
      gesture.box = rectFromCorners(gesture.origin, to);
      return;
    }
    if (!open) return;
    if (gesture.kind === 'select') {
      const slipped = Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y);
      if (slipped >= CLICK_SLIP) gesture.isDragging = true;
      if (gesture.isDragging) this.extendSelection(open, gesture, event);
      return;
    }
    const { start } = gesture;
    if (gesture.kind === 'move') {
      const to = engine.snapped({
        x: start.box.x + at.x - gesture.at.x,
        y: start.box.y + at.y - gesture.at.y,
      });
      open.sized = { ...start, box: moveTextBox(start.box, to, engine.canvas) };
    } else {
      const { x, y } = this.exact(event);
      const travel = { x: Math.round(x - gesture.at.x), y: Math.round(y - gesture.at.y) };
      open.sized = resizeTextBox(start, gesture.handle, travel, engine.canvas, (width) =>
        this.heightAt(open, width),
      );
    }
    this.show();
  }

  private heightAt({ session }: OpenBox, width: number): number {
    return layoutText(session.runs, width, this.options.measurer, session.typingStyle).height;
  }

  /** By letters, words or paragraphs, as the press began. */
  private extendSelection(
    { session, sized, layout }: OpenBox,
    { from, to, clicks }: Extract<Gesture, { kind: 'select' }>,
    event: PointerEvent,
  ): void {
    const { x, y } = this.exact(event);
    const at = positionAt(layout, x - sized.box.x, y - sized.box.y);
    if (clicks === 1) {
      session.select(from, at.offset, at.isLineEnd);
    } else {
      if (clicks === 2) session.selectWordAt(at.offset);
      else session.selectParagraphAt(at.offset);
      const [low, high] = [session.from, session.to];
      if (at.offset < from) session.select(to, low);
      else session.select(from, Math.max(high, to));
    }
    this.afterMove();
  }

  release(at: PixelPoint, event: PointerEvent): void {
    this.move(at, event);
    const { gesture } = this;
    this.gesture = null;
    if (gesture?.kind !== 'draw') return;
    const { box, landed } = gesture;
    // A click that landed a box was for that box. A drag still means a new one.
    if (landed && Math.min(box.width, box.height) < 8) return;
    this.startNew(box);
  }

  /** The pointer was taken away, or Escape was pressed outside the field. */
  cancel(): void {
    const { gesture, open } = this;
    this.gesture = null;
    if (!gesture) {
      this.abandon();
      return;
    }
    if (open && (gesture.kind === 'move' || gesture.kind === 'resize')) {
      open.sized = gesture.start;
      this.show();
    }
    this.view?.refreshOverlay();
  }

  cursorAt(at: PixelPoint): string | null {
    const { open, gesture } = this;
    if (gesture?.kind === 'move') return 'move';
    if (gesture?.kind === 'resize') return HANDLE_CURSORS[gesture.handle];
    if (open) {
      const { box } = open.sized;
      const frame = this.frame(box);
      const handle = handleAt(frame, at, this.view?.handleTolerance ?? 1);
      if (handle) return HANDLE_CURSORS[handle];
      if (rectContains(box, at)) return 'text';
      if (rectContains(frame, at)) return 'move';
    }
    const { settings, textObjects } = this.options.store.engine;
    if (settings.tool !== 'text') return null;
    return textObjects.some(({ frame }) => rectContains(frame, at)) ? 'text' : null;
  }

  private countClick(event: PointerEvent): number {
    const { lastClick } = this;
    const isNext =
      event.timeStamp - lastClick.time < DOUBLE_CLICK &&
      Math.hypot(event.clientX - lastClick.x, event.clientY - lastClick.y) < CLICK_SLIP;
    const count = isNext ? lastClick.count + 1 : 1;
    this.lastClick = { time: event.timeStamp, x: event.clientX, y: event.clientY, count };
    return count;
  }

  /** The place in the picture as a fraction: between two letters is less than a pixel. */
  private exact(event: PointerEvent): PixelPoint {
    const { view } = this;
    const host = view?.host;
    if (!view || !host) return { x: 0, y: 0 };
    const { left, top } = host.getBoundingClientRect();
    const { dpr, originX, originY, scale } = view.viewport;
    return {
      x: ((event.clientX - left) * dpr - originX) / scale,
      y: ((event.clientY - top) * dpr - originY) / scale,
    };
  }
}
