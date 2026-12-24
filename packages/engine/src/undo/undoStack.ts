import type { Bitmap } from '../pixels/bitmap.ts';
import { clamp } from '../pixels/numbers.ts';
import type { PixelEdit } from './rectPatch.ts';
import { editByteCount } from './rectPatch.ts';

const MB = 1024 * 1024;

/**
 * One clock for every stack, so that steps of several pages, and steps done to the
 * pages of a document, can be put in the order they were done.
 */
let clock = 0;
/** The serial of the last step recorded anywhere. */
export const undoClock = (): number => clock;
/** A serial for a step kept outside a stack. */
export const nextUndoSerial = (): number => ++clock;

/** Linear history, bounded by the bytes it holds and not by a step count. */
export class UndoStack {
  static readonly defaultByteBudget = 64 * MB;
  static readonly minimumByteBudget = 32 * MB;
  static readonly maximumByteBudget = 256 * MB;

  /** Room for about a dozen full-canvas patches, whatever the canvas. */
  static budgetFor(canvasBytes: number): number {
    return clamp(canvasBytes * 12, UndoStack.minimumByteBudget, UndoStack.maximumByteBudget);
  }

  private readonly fixedBudget: number | null;
  private readonly undoable: PixelEdit[] = [];
  private redoable: PixelEdit[] = [];
  /** Side by side with the two branches. */
  private readonly undoSerials: number[] = [];
  private redoSerials: number[] = [];
  private dropped = false;
  private budget: number;
  private bytes = 0;
  private recorded = 0;

  /** A number pins the budget; `null` lets it follow the canvas. */
  constructor(byteBudget: number | null = null) {
    this.fixedBudget = byteBudget;
    this.budget = byteBudget ?? UndoStack.defaultByteBudget;
  }

  get byteBudget(): number {
    return this.budget;
  }
  /** Bytes held by both branches. A running total: never summed per record. */
  get byteCount(): number {
    return this.bytes;
  }
  /** Edits recorded since the start, never lowered by undo or trimming. */
  get recordedCount(): number {
    return this.recorded;
  }
  get canUndo(): boolean {
    return this.undoable.length > 0;
  }
  get canRedo(): boolean {
    return this.redoable.length > 0;
  }
  get undoCount(): number {
    return this.undoable.length;
  }
  /** The step that Undo takes back next. */
  get lastEdit(): PixelEdit | null {
    return this.undoable.at(-1) ?? null;
  }
  get undoActionName(): string | null {
    return this.undoable.at(-1)?.name ?? null;
  }
  get redoActionName(): string | null {
    return this.redoable.at(-1)?.name ?? null;
  }
  /** When the step Undo takes back next was done, or 0. */
  get undoSerial(): number {
    return this.undoSerials.at(-1) ?? 0;
  }
  /** When the step Redo does again next was done, or 0. */
  get redoSerial(): number {
    return this.redoSerials.at(-1) ?? 0;
  }
  get redoCount(): number {
    return this.redoable.length;
  }
  /** Old steps were let go: undoing all that is left does not reach the start. */
  get hasDropped(): boolean {
    return this.dropped;
  }

  /** Let go of the oldest step, for a budget shared with other stacks. The bytes freed. */
  dropOldest(): number {
    const oldest = this.undoable.shift();
    if (!oldest) return 0;
    this.undoSerials.shift();
    this.dropped = true;
    const bytes = editByteCount(oldest);
    this.bytes -= bytes;
    return bytes;
  }

  /** Add a step, drop the redo branch, and drop the oldest steps over budget. */
  record(edit: PixelEdit, canvasBytes?: number): void {
    if (canvasBytes !== undefined) {
      this.budget = this.fixedBudget ?? UndoStack.budgetFor(canvasBytes);
    }
    for (const dropped of this.redoable) this.bytes -= editByteCount(dropped);
    this.redoable = [];
    this.redoSerials = [];
    this.undoable.push(edit);
    this.undoSerials.push(nextUndoSerial());
    this.bytes += editByteCount(edit);
    this.recorded += 1;
    // The newest step always stays, or a big edit could not be undone at all.
    let drop = 0;
    while (this.bytes > this.budget && this.undoable.length - drop > 1) {
      this.bytes -= editByteCount(this.undoable[drop++]!);
    }
    if (drop > 0) {
      this.undoable.splice(0, drop);
      this.undoSerials.splice(0, drop);
      this.dropped = true;
    }
  }

  /** Take one step back. Returns the canvas to use from now on and the step. */
  undo(canvas: Bitmap): { readonly canvas: Bitmap; readonly edit: PixelEdit } | null {
    const done = this.step(canvas, this.undoable, this.redoable, 'before');
    if (done) this.redoSerials.push(this.undoSerials.pop()!);
    return done;
  }

  redo(canvas: Bitmap): { readonly canvas: Bitmap; readonly edit: PixelEdit } | null {
    const done = this.step(canvas, this.redoable, this.undoable, 'after');
    if (done) this.undoSerials.push(this.redoSerials.pop()!);
    return done;
  }

  private step(
    canvas: Bitmap,
    from: PixelEdit[],
    to: PixelEdit[],
    side: 'before' | 'after',
  ): { readonly canvas: Bitmap; readonly edit: PixelEdit } | null {
    const edit = from.pop();
    if (!edit) return null;
    if (!edit.swap) {
      canvas.restorePatch(edit[side]);
      to.push(edit);
      return { canvas, edit };
    }
    const traded: PixelEdit = { ...edit, swap: { ...edit.swap, canvas } };
    // The two sides can differ in size, so the running total moves too.
    this.bytes += editByteCount(traded) - editByteCount(edit);
    to.push(traded);
    return { canvas: edit.swap.canvas, edit };
  }

  removeAll(): void {
    this.undoable.length = 0;
    this.redoable = [];
    this.undoSerials.length = 0;
    this.redoSerials = [];
    this.dropped = false;
    this.bytes = 0;
  }
}
