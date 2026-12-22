import type { Command } from './command.ts';

export const editCommands: readonly Command[] = [
  {
    id: 'edit.undo',
    label: (state) => (state.undoName && !state.isEditingText ? `Undo ${state.undoName}` : 'Undo'),
    group: 'edit',
    section: 1,
    shortcuts: [{ key: 'z', mod: true }],
    contextMenu: 10,
    isEnabled: (state) => state.isEditingText || state.undoName !== null,
    run: ({ store, actions }) => {
      if (actions.text.stepTyping('undo')) return;
      if (actions.text.finishEditing()) store.noteChange(store.engine.undo());
    },
  },
  {
    id: 'edit.redo',
    label: (state) => (state.redoName && !state.isEditingText ? `Redo ${state.redoName}` : 'Redo'),
    group: 'edit',
    section: 1,
    shortcuts: [
      { key: 'z', mod: true, shift: true },
      { key: 'y', ctrl: true },
    ],
    contextMenu: 11,
    isEnabled: (state) => state.isEditingText || state.redoName !== null,
    run: ({ store, actions }) => {
      if (actions.text.stepTyping('redo')) return;
      if (actions.text.finishEditing()) store.noteChange(store.engine.redo());
    },
  },
];
