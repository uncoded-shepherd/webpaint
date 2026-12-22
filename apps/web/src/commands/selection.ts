import type { Command, CommandContext } from './command.ts';

/** Arrow keys and handles only work with Select, so commands that select also arm it. */
function armSelect({ store }: CommandContext): void {
  if (store.engine.settings.tool !== 'select') store.selectTool('select');
}

/** The Edit menu below undo and redo. */
export const selectionCommands: readonly Command[] = [
  {
    id: 'edit.cut',
    label: 'Cut',
    group: 'edit',
    section: 2,
    shortcuts: [{ key: 'x', mod: true }],
    contextMenu: 20,
    isEnabled: (state) => state.hasSelection,
    run: ({ actions }) => actions.clipboard.cut(),
  },
  {
    id: 'edit.copy',
    label: 'Copy',
    group: 'edit',
    section: 2,
    shortcuts: [{ key: 'c', mod: true }],
    contextMenu: 21,
    isEnabled: (state) => state.hasSelection,
    run: ({ actions }) => actions.clipboard.copy(),
  },
  {
    id: 'edit.copyImage',
    label: 'Copy whole image',
    group: 'edit',
    section: 2,
    shortcuts: [{ key: 'KeyC', mod: true, alt: true }],
    contextMenu: 40,
    isEnabled: () => true,
    run: ({ actions }) => actions.clipboard.copyWholeImage(),
  },
  {
    id: 'edit.paste',
    label: 'Paste',
    group: 'edit',
    section: 2,
    shortcuts: [{ key: 'v', mod: true }],
    contextMenu: 22,
    isEnabled: () => true,
    run: ({ actions }) => actions.clipboard.paste({ growToFit: false }),
  },
  {
    id: 'edit.pasteAndFit',
    label: 'Paste and fit',
    group: 'edit',
    section: 2,
    shortcuts: [{ key: 'v', mod: true, shift: true }],
    isEnabled: () => true,
    run: ({ actions }) => actions.clipboard.paste({ growToFit: true }),
  },
  {
    id: 'edit.delete',
    label: 'Delete',
    group: 'edit',
    section: 2,
    shortcuts: [{ key: 'delete' }, { key: 'backspace' }],
    contextMenu: 23,
    isEnabled: (state) => state.hasSelection,
    run: ({ store }) => {
      store.noteChange(store.engine.deleteSelection());
    },
  },
  {
    id: 'edit.finish',
    label: (state) => (state.hasPendingShape ? 'Finish shape' : 'Place'),
    group: 'edit',
    section: 3,
    shortcuts: [{ key: 'enter' }],
    isEnabled: (state) => state.hasFloating || state.hasPendingShape,
    run: ({ store }) => {
      const { engine } = store;
      if (engine.pendingPolygonCorners > 0) store.noteChange(engine.closePolygon());
      else store.noteChange(engine.commitPendingShape());
      store.noteChange(engine.commitFloating());
    },
  },
  {
    id: 'edit.selectAll',
    label: 'Select all',
    group: 'edit',
    section: 4,
    shortcuts: [{ key: 'a', mod: true }],
    contextMenu: 30,
    isEnabled: () => true,
    run: (ctx) => {
      if (!ctx.actions.text.finishEditing()) return;
      armSelect(ctx);
      ctx.store.noteVisualChange(ctx.store.engine.selectAll());
    },
  },
  {
    id: 'edit.deselect',
    label: 'Deselect',
    group: 'edit',
    section: 4,
    shortcuts: [{ key: 'a', mod: true, shift: true }],
    contextMenu: 31,
    isEnabled: (state) => state.hasSelection,
    run: ({ store }) => {
      // Floating content lands, as with a click beside it.
      if (store.engine.floating) store.noteChange(store.engine.commitFloating());
      store.noteVisualChange(store.engine.deselect());
    },
  },
  {
    id: 'edit.invertSelection',
    label: 'Invert selection',
    group: 'edit',
    section: 4,
    shortcuts: [{ key: 'i', mod: true, shift: true }],
    isEnabled: (state) => state.hasSelection && !state.hasFloating,
    run: ({ store }) => {
      store.noteVisualChange(store.engine.invertSelection());
    },
  },
  {
    id: 'edit.makeTransparent',
    label: 'Make transparent',
    group: 'edit',
    section: 4,
    isEnabled: (state) => state.hasSelection && !state.hasFloating,
    run: ({ store }) => {
      store.noteChange(store.engine.makeSelectionTransparent());
    },
  },
];
