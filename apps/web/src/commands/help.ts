import { APP_NAME } from '../brand.ts';
import type { Command } from './command.ts';

/** Without the dots, for the text that points to it. */
export const REMOVE_KEPT = 'Remove what is kept on this computer';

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
    id: 'help.pages',
    label: 'Working with pages',
    group: 'help',
    isEnabled: () => true,
    run: ({ actions }) => {
      actions.dialogs.show('pagesHelp');
    },
  },
  {
    id: 'help.smallerPdf',
    label: 'Make a PDF smaller',
    group: 'help',
    isEnabled: () => true,
    run: ({ actions }) => {
      actions.dialogs.show('smallerPdf');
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
  {
    id: 'help.removeKept',
    label: `${REMOVE_KEPT}…`,
    group: 'help',
    section: 1,
    isEnabled: () => true,
    run: ({ actions }) => actions.kept.remove(),
  },
];
