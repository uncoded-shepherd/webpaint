import type { CloneMode, ToolKind } from '@app/engine';
import {
  SELECTION_NAMES,
  SHAPE_NAMES,
  TOOL_GROUPS,
  TOOL_INFO,
  sizeKeyOf,
  sizeOf,
  steppedBrushSize,
} from '@app/engine';
import type { AppState, EditorStore } from '../state/store.ts';
import type { Command, CommandContext } from './command.ts';
import { pickShape } from './shape.ts';

function arm({ store, actions }: CommandContext, tool: ToolKind): boolean {
  if (tool !== 'text' && !actions.text.finishEditing()) return false;
  if (store.engine.settings.tool !== tool) store.noteChange(store.engine.commitPendingShape());
  store.selectTool(tool);
  return true;
}

/** The armed tool in words, with the mode where that decides what a drag does. */
export function nameOfArmed(settings: AppState['settings']): string {
  const { tool, shapeKind, selectionKind, cloneMode } = settings;
  const { displayName } = TOOL_INFO[tool];
  if (tool === 'clone') return cloneMode === 'soften' ? 'Soften' : displayName;
  if (tool === 'select') return `${displayName}: ${SELECTION_NAMES[selectionKind]}`;
  if (tool !== 'shape') return displayName;
  return shapeKind === 'arrow' ? SHAPE_NAMES.arrow : `${displayName}: ${SHAPE_NAMES[shapeKind]}`;
}

/** Shows all the shapes at once, even where the options were closed by hand: they are the tool. */
function armShapes(ctx: CommandContext): void {
  const { store } = ctx;
  const { tool, shapeKind } = store.engine.settings;
  if (shapeKind === 'arrow') pickShape(ctx, store.lastShape);
  else arm(ctx, 'shape');
  if (tool !== 'shape' && store.engine.settings.tool === 'shape') store.setOptionsOpen(true);
}

/** Clone and Soften share a rail button, so their keys pick the mode and never close the options. */
function armClone(ctx: CommandContext, cloneMode: CloneMode): void {
  const { store } = ctx;
  if (store.engine.settings.tool !== 'clone' && !arm(ctx, 'clone')) return;
  store.updateSettings({ cloneMode });
  store.setOptionsOpen(true);
}
const isCloning = ({ settings }: AppState, mode: CloneMode): boolean =>
  settings.tool === 'clone' && settings.cloneMode === mode;

/** One command per rail button, armed by its letter. */
const armCommands = TOOL_GROUPS.flatMap((group, section) =>
  group.map((tool): Command => ({
    id: `tools.${tool}`,
    label: TOOL_INFO[tool].displayName,
    group: 'tools',
    section,
    shortcuts: [{ key: TOOL_INFO[tool].shortcut }],
    isChecked: (state) =>
      tool === 'clone' ? isCloning(state, 'clone') : state.settings.tool === tool,
    isEnabled: () => true,
    run: (ctx) => {
      if (tool === 'clone') armClone(ctx, 'clone');
      else if (tool === 'shape') armShapes(ctx);
      else arm(ctx, tool);
    },
  })),
);

const soften: Command = {
  id: 'tools.soften',
  label: 'Soften',
  group: 'tools',
  section: 0,
  shortcuts: [{ key: 'f' }],
  isChecked: (state) => isCloning(state, 'soften'),
  isEnabled: () => true,
  run: (ctx) => {
    armClone(ctx, 'soften');
  },
};

const usesSize = ({ settings }: AppState): boolean =>
  TOOL_INFO[settings.tool].usesBrushSize === true;

const resize = (store: EditorStore, up: boolean): void => {
  const { settings } = store.engine;
  const { tool } = settings;
  store.updateSettings({ [sizeKeyOf(tool)]: steppedBrushSize(sizeOf(settings), up, tool) });
};

export const toolCommands: readonly Command[] = [
  ...armCommands.slice(0, TOOL_GROUPS[0]!.length),
  soften,
  ...armCommands.slice(TOOL_GROUPS[0]!.length),
  {
    id: 'tools.larger',
    label: 'Larger size',
    group: 'tools',
    section: 10,
    shortcuts: [{ key: ']' }],
    isEnabled: usesSize,
    run: ({ store }) => {
      resize(store, true);
    },
  },
  {
    id: 'tools.smaller',
    label: 'Smaller size',
    group: 'tools',
    section: 10,
    shortcuts: [{ key: '[' }],
    isEnabled: usesSize,
    run: ({ store }) => {
      resize(store, false);
    },
  },
  {
    id: 'tools.signature',
    label: 'Signature…',
    group: 'tools',
    section: 11,
    // Not Ctrl+Mod+S as on the Mac: off it, that is the same as Save.
    shortcuts: [{ key: 'KeyS', mod: true, alt: true }],
    isEnabled: () => true,
    run: ({ actions }) => {
      actions.dialogs.show('signature');
    },
  },
];
