import { swapColours } from '@app/engine';
import type { Command } from './command.ts';

export const colorCommands: readonly Command[] = [
  {
    id: 'color.swap',
    label: 'Swap colors',
    group: 'color',
    shortcuts: [{ key: 'x' }],
    contextMenu: 80,
    isEnabled: () => true,
    run: ({ store }) => {
      store.setColours(swapColours(store.engine.colours));
    },
  },
];
