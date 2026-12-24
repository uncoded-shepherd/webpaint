import { SNAP_GRIDS } from '@app/engine';
import type { Command } from './command.ts';

const DEFAULT_SPACING = 16;

export const viewCommands: readonly Command[] = [
  {
    id: 'view.zoomIn',
    label: 'Zoom in',
    group: 'view',
    section: 1,
    shortcuts: [
      { key: '=', mod: true },
      { key: '+', mod: true },
      { key: '+', mod: true, shift: true },
    ],
    isEnabled: () => true,
    run: ({ actions }) => {
      actions.view.zoomIn();
    },
  },
  {
    id: 'view.zoomOut',
    label: 'Zoom out',
    group: 'view',
    section: 1,
    shortcuts: [{ key: '-', mod: true }],
    isEnabled: () => true,
    run: ({ actions }) => {
      actions.view.zoomOut();
    },
  },
  {
    id: 'view.actualSize',
    label: 'Actual size',
    group: 'view',
    section: 1,
    shortcuts: [{ key: '0', mod: true }],
    isEnabled: () => true,
    run: ({ actions }) => {
      actions.view.zoomToActualSize();
    },
  },
  {
    id: 'view.fit',
    label: 'Fit in window',
    group: 'view',
    section: 1,
    shortcuts: [{ key: '9', mod: true }],
    isEnabled: () => true,
    run: ({ actions }) => {
      actions.view.zoomToFit();
    },
  },
  {
    id: 'view.pixelGrid',
    label: 'Pixel grid',
    group: 'view',
    section: 2,
    shortcuts: [{ key: "'", mod: true }],
    isChecked: (state) => state.showsPixelGrid,
    isEnabled: () => true,
    run: ({ store }) => {
      store.setShowsPixelGrid(!store.getState().showsPixelGrid);
    },
  },
  {
    id: 'view.canvasHandles',
    label: 'Canvas handles',
    group: 'view',
    section: 2,
    isChecked: (state) => state.showsCanvasHandles,
    isEnabled: () => true,
    run: ({ store }) => {
      store.setShowsCanvasHandles(!store.getState().showsCanvasHandles);
    },
  },
  {
    id: 'view.snap',
    label: 'Snap to grid',
    group: 'view',
    section: 3,
    shortcuts: [
      { key: "'", mod: true, shift: true },
      { key: '"', mod: true, shift: true },
    ],
    isChecked: (state) => state.settings.snapGrid > 0,
    isEnabled: () => true,
    run: ({ store }) => {
      const isOn = store.engine.settings.snapGrid > 0;
      store.updateSettings({ snapGrid: isOn ? 0 : DEFAULT_SPACING });
    },
  },
  ...SNAP_GRIDS.map((size): Command => ({
    id: `view.snap${size}`,
    label: `Grid of ${size} px`,
    group: 'view',
    section: 3,
    isChecked: (state) => state.settings.snapGrid === size,
    isEnabled: () => true,
    run: ({ store }) => {
      store.updateSettings({ snapGrid: size });
    },
  })),
  {
    id: 'view.moveToolbar',
    label: (state) => (state.railEdge === 'left' ? 'Toolbar at the bottom' : 'Toolbar on the left'),
    group: 'view',
    section: 4,
    shortcuts: [{ key: 'KeyT', mod: true, alt: true }],
    isEnabled: () => true,
    run: ({ store }) => {
      store.setRailEdge(store.getState().railEdge === 'left' ? 'bottom' : 'left');
    },
  },
  {
    id: 'color.picker',
    label: 'Colors…',
    group: 'view',
    section: 4,
    shortcuts: [{ key: 'c', mod: true, shift: true }],
    isEnabled: () => true,
    run: ({ actions }) => {
      actions.dialogs.show('colorPicker');
    },
  },
];
