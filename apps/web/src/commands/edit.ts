import type { Command } from './command.ts';

export const editCommands: readonly Command[] = [
  {
    id: 'edit.undo',
    label: (state) => (state.undoName ? `Undo ${state.undoName}` : 'Undo'),
    group: 'edit',
    section: 1,
    shortcuts: [{ key: 'z', mod: true }],
    contextMenu: 10,
    isEnabled: (state) => state.undoName !== null,
    run: ({ store, actions }) => {
      if (actions.text.finishEditing()) store.noteChange(store.engine.undo());
    },
  },
  {
    id: 'edit.redo',
    label: (state) => (state.redoName ? `Redo ${state.redoName}` : 'Redo'),
    group: 'edit',
    section: 1,
    shortcuts: [
      { key: 'z', mod: true, shift: true },
      { key: 'y', ctrl: true },
    ],
    contextMenu: 11,
    isEnabled: (state) => state.redoName !== null,
    run: ({ store, actions }) => {
      if (actions.text.finishEditing()) store.noteChange(store.engine.redo());
    },
  },
];
