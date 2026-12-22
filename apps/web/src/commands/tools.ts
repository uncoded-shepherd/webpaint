import type { CloneMode, ToolKind } from '@app/engine';
import { TOOL_GROUPS, TOOL_INFO, steppedBrushSize } from '@app/engine';
import type { AppState, EditorStore } from '../state/store.ts';
import type { Command, CommandContext } from './command.ts';

function arm({ store, actions }: CommandContext, tool: ToolKind): boolean {
  if (tool !== 'text' && !actions.text.finishEditing()) return false;
  if (store.engine.settings.tool !== tool) store.noteChange(store.engine.commitPendingShape());
  store.selectTool(tool);
  return true;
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
  const { tool, brushSize } = store.engine.settings;
  store.updateSettings({ brushSize: steppedBrushSize(brushSize, up, tool) });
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
