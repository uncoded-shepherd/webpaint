import { APP_NAME } from '../brand.ts';
import type { Command } from './command.ts';

export const helpCommands: readonly Command[] = [
  {
    id: 'help.shortcuts',
    label: 'Keyboard shortcuts',
    group: 'help',
    shortcuts: [
      { key: '/', mod: true },
      { key: '?', shift: true },
    ],
    isEnabled: () => true,
    run: ({ actions }) => {
      actions.dialogs.show('shortcuts');
    },
  },
  {
    id: 'help.about',
    label: `About ${APP_NAME}`,
    group: 'help',
    isEnabled: () => true,
    run: ({ actions }) => {
      actions.dialogs.show('about');
    },
  },
];
