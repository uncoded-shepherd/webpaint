import type { AppState } from '../state/store.ts';
import type { Command } from './command.ts';
import { land } from './land.ts';

const always = (): boolean => true;
const hasPages = (state: AppState): boolean => state.page !== null;
const hasBefore = ({ page }: AppState): boolean => page !== null && page.index > 0;
const hasAfter = ({ page }: AppState): boolean => page !== null && page.index < page.count - 1;

export const pageCommands: readonly Command[] = [
  {
    id: 'pages.previous',
    label: 'Previous page',
    group: 'pages',
    section: 1,
    shortcuts: [{ key: 'pageup' }, { key: 'ArrowLeft', alt: true }],
    isEnabled: hasBefore,
    run: ({ actions }) => actions.pages.previousPage(),
  },
  {
    id: 'pages.next',
    label: 'Next page',
    group: 'pages',
    section: 1,
    shortcuts: [{ key: 'pagedown' }, { key: 'ArrowRight', alt: true }],
    isEnabled: hasAfter,
    run: ({ actions }) => actions.pages.nextPage(),
  },
  {
    id: 'pages.add',
    label: 'New page',
    group: 'pages',
    section: 2,
    isEnabled: always,
    run: (ctx) => {
      if (land(ctx)) void ctx.actions.pages.addPage('same');
    },
  },
  {
    id: 'pages.addLetter',
    label: 'New Letter page',
    group: 'pages',
    section: 2,
    isEnabled: always,
    run: (ctx) => {
      if (land(ctx)) void ctx.actions.pages.addPage('letter');
    },
  },
  {
    id: 'pages.addA4',
    label: 'New A4 page',
    group: 'pages',
    section: 2,
    isEnabled: always,
    run: (ctx) => {
      if (land(ctx)) void ctx.actions.pages.addPage('a4');
    },
  },
  {
    id: 'pages.addFromFile',
    label: 'Add pages from a file…',
    group: 'pages',
    section: 2,
    isEnabled: always,
    run: (ctx) => {
      if (land(ctx)) ctx.actions.pages.addPagesFromFile();
    },
  },
  {
    id: 'pages.duplicate',
    label: 'Duplicate page',
    group: 'pages',
    section: 3,
    isEnabled: always,
    run: (ctx) => {
      if (land(ctx)) void ctx.actions.pages.duplicatePage();
    },
  },
  {
    id: 'pages.rotate',
    label: 'Rotate page right',
    group: 'pages',
    section: 3,
    isEnabled: always,
    run: (ctx) => {
      if (land(ctx)) void ctx.actions.pages.rotatePage();
    },
  },
  {
    id: 'pages.moveUp',
    label: 'Move page up',
    group: 'pages',
    section: 3,
    shortcuts: [{ key: 'ArrowUp', alt: true }],
    isEnabled: hasBefore,
    run: (ctx) => {
      if (land(ctx)) void ctx.actions.pages.movePageBy(-1);
    },
  },
  {
    id: 'pages.moveDown',
    label: 'Move page down',
    group: 'pages',
    section: 3,
    shortcuts: [{ key: 'ArrowDown', alt: true }],
    isEnabled: hasAfter,
    run: (ctx) => {
      if (land(ctx)) void ctx.actions.pages.movePageBy(1);
    },
  },
  {
    id: 'pages.delete',
    label: 'Delete page',
    group: 'pages',
    section: 4,
    isEnabled: hasPages,
    run: (ctx) => {
      if (land(ctx)) void ctx.actions.pages.deletePage();
    },
  },
];
