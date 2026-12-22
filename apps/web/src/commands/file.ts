import type { Command } from './command.ts';

const canShare = 'share' in navigator && 'canShare' in navigator;
const canCapture = typeof navigator.mediaDevices?.getDisplayMedia === 'function';

export const fileCommands: readonly Command[] = [
  {
    id: 'file.new',
    label: 'New…',
    group: 'file',
    section: 1,
    shortcuts: [{ key: 'KeyN', alt: true }],
    isEnabled: () => true,
    run: ({ actions }) => {
      actions.dialogs.show('newPicture');
    },
  },
  {
    id: 'file.open',
    label: 'Open…',
    group: 'file',
    section: 1,
    shortcuts: [{ key: 'o', mod: true }],
    isEnabled: () => true,
    run: ({ actions }) => {
      actions.files.open();
    },
  },
  ...(canCapture
    ? [
        {
          id: 'file.capture',
          label: 'Capture screen…',
          group: 'file',
          section: 1,
          isEnabled: () => true,
          run: ({ actions }) => actions.files.captureScreen(),
        } satisfies Command,
      ]
    : []),
  {
    id: 'file.save',
    label: 'Save…',
    group: 'file',
    section: 2,
    shortcuts: [{ key: 's', mod: true }],
    contextMenu: 41,
    isEnabled: () => true,
    run: ({ actions }) => {
      actions.dialogs.show('save');
    },
  },
  {
    id: 'file.export',
    label: 'Save with options…',
    group: 'file',
    section: 2,
    shortcuts: [{ key: 'e', mod: true, shift: true }],
    isEnabled: () => true,
    run: ({ actions }) => {
      actions.dialogs.show('saveOptions');
    },
  },
  ...(canShare
    ? [
        {
          id: 'file.share',
          label: 'Share…',
          group: 'file',
          section: 2,
          isEnabled: () => true,
          run: ({ actions }) => actions.files.share(),
        } satisfies Command,
      ]
    : []),
  {
    id: 'file.print',
    label: 'Print…',
    group: 'file',
    section: 3,
    shortcuts: [{ key: 'p', mod: true }],
    isEnabled: () => true,
    run: ({ actions }) => {
      actions.files.print();
    },
  },
];
