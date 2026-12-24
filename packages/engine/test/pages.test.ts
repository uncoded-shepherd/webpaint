import { describe, expect, it } from 'vitest';
import { Bitmap, UndoStack, WHITE, nextUndoSerial, undoClock } from '../src/index.ts';
import { at, drag, engineWith } from './helpers.ts';

describe('Pages of one engine', () => {
  it('Each page keeps its own pixels and history across a swap', () => {
    const engine = engineWith({ tool: 'pencil' });
    const first = engine.canvas.clone();
    drag(engine, [at(4, 4), at(20, 4)]);
    const drawnOnFirst = engine.canvas.clone();
    const { page: one } = engine.detachPage();
    const two = engine.newPage(new Bitmap(40, 30, WHITE));
    engine.attachPage(two);
    expect(engine.canvas.width).toBe(40);
    expect(engine.undoStack.canUndo).toBe(false);
    drag(engine, [at(2, 10), at(30, 10)]);
    expect(engine.undoStack.undoCount).toBe(1);
    const { page: twoAgain } = engine.detachPage();
    engine.attachPage(one);
    expect(engine.canvas.equals(drawnOnFirst)).toBe(true);
    expect(engine.undoStack.undoCount, 'the first page has its own step').toBe(1);
    engine.undo();
    expect(engine.canvas.equals(first)).toBe(true);
    expect(twoAgain.undoStack.undoCount, 'the other page keeps its step').toBe(1);
  });

  it('A selection stays with its page, and floating content lands on its page first', () => {
    const engine = engineWith({ tool: 'select' });
    drag(engine, [at(2, 2), at(10, 10)]);
    expect(engine.hasSelection).toBe(true);
    const { page: one } = engine.detachPage();
    engine.attachPage(engine.newPage(new Bitmap(20, 20, WHITE)));
    expect(engine.hasSelection).toBe(false);
    engine.attachPage(one);
    expect(engine.selection).not.toBeNull();
  });

  it('Steps of every stack are in the order they were done', () => {
    const engine = engineWith({ tool: 'pencil' });
    drag(engine, [at(4, 4), at(8, 4)]);
    const first = engine.undoStack.undoSerial;
    const outside = nextUndoSerial();
    drag(engine, [at(4, 8), at(8, 8)]);
    const second = engine.undoStack.undoSerial;
    expect(first).toBeLessThan(outside);
    expect(outside).toBeLessThan(second);
    expect(undoClock()).toBe(second);
    engine.undo();
    expect(engine.undoStack.undoSerial).toBe(first);
    expect(engine.undoStack.redoSerial).toBe(second);
    engine.redo();
    expect(engine.undoStack.undoSerial).toBe(second);
    expect(engine.undoStack.redoSerial).toBe(0);
  });

  it('Dropping the oldest step frees its bytes and says the start is gone', () => {
    const stack = new UndoStack();
    const engine = engineWith({ tool: 'pencil' });
    drag(engine, [at(4, 4), at(20, 4)]);
    drag(engine, [at(4, 8), at(20, 8)]);
    const { undoStack } = engine;
    expect(stack.dropOldest()).toBe(0);
    const before = undoStack.byteCount;
    const freed = undoStack.dropOldest();
    expect(freed).toBeGreaterThan(0);
    expect(undoStack.byteCount).toBe(before - freed);
    expect(undoStack.undoCount).toBe(1);
    expect(undoStack.hasDropped).toBe(true);
    undoStack.removeAll();
    expect(undoStack.hasDropped).toBe(false);
  });
});
