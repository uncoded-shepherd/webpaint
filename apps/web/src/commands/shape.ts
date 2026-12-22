import type { ShapeKind } from '@app/engine';
import { SHAPE_KINDS, SHAPE_NAMES } from '@app/engine';
import type { Command, CommandContext, Shortcut } from './command.ts';

/** The shape tool with this shape, and its options. */
export function pickShape({ store, actions }: CommandContext, kind: ShapeKind): void {
  if (!actions.text.finishEditing()) return;
  const { settings } = store.engine;
  if (settings.shapeKind !== kind) {
    store.noteChange(store.engine.commitPendingShape());
    store.updateSettings({ shapeKind: kind });
  }
  if (settings.tool === 'shape') store.setOptionsOpen(true);
  else store.selectTool('shape');
}

/** One per shape: picks it and arms the shape tool. */
export const shapeCommands: readonly Command[] = SHAPE_KINDS.map((kind, index): Command => {
  const shortcuts: Shortcut[] = [];
  if (index < 9) shortcuts.push({ key: `Digit${index + 1}`, alt: true });
  if (kind === 'arrow') shortcuts.unshift({ key: 'a' });
  return {
    id: `shape.${kind}`,
    label: SHAPE_NAMES[kind],
    group: 'shape',
    shortcuts,
    isChecked: ({ settings }) => settings.tool === 'shape' && settings.shapeKind === kind,
    isEnabled: () => true,
    run: (ctx) => {
      pickShape(ctx, kind);
    },
  };
});
