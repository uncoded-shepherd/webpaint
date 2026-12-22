import type { Bitmap } from '../pixels/bitmap.ts';
import { clamp } from '../pixels/numbers.ts';
import type { PixelEdit } from './rectPatch.ts';
import { editByteCount } from './rectPatch.ts';

const MB = 1024 * 1024;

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

  /** Add a step, drop the redo branch, and drop the oldest steps over budget. */
  record(edit: PixelEdit, canvasBytes?: number): void {
    if (canvasBytes !== undefined) {
      this.budget = this.fixedBudget ?? UndoStack.budgetFor(canvasBytes);
    }
    for (const dropped of this.redoable) this.bytes -= editByteCount(dropped);
    this.redoable = [];
    this.undoable.push(edit);
    this.bytes += editByteCount(edit);
    this.recorded += 1;
    // The newest step always stays, or a big edit could not be undone at all.
    let drop = 0;
    while (this.bytes > this.budget && this.undoable.length - drop > 1) {
      this.bytes -= editByteCount(this.undoable[drop++]!);
    }
    if (drop > 0) this.undoable.splice(0, drop);
  }

  /** Take one step back. Returns the canvas to use from now on and the step. */
  undo(canvas: Bitmap): { readonly canvas: Bitmap; readonly edit: PixelEdit } | null {
    return this.step(canvas, this.undoable, this.redoable, 'before');
  }

  redo(canvas: Bitmap): { readonly canvas: Bitmap; readonly edit: PixelEdit } | null {
    return this.step(canvas, this.redoable, this.undoable, 'after');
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
    this.bytes = 0;
  }
}
