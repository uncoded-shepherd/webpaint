import { TOOL_GROUPS, TOOL_INFO } from '@app/engine';
import type { Command } from './command.ts';

/** One command per rail button, armed by its letter. */
export const toolCommands: readonly Command[] = TOOL_GROUPS.flatMap((group, section) =>
  group.map((tool): Command => ({
    id: `tools.${tool}`,
    label: TOOL_INFO[tool].displayName,
    group: 'tools',
    section,
    shortcuts: [{ key: TOOL_INFO[tool].shortcut }],
    isChecked: (state) => state.settings.tool === tool,
    isEnabled: () => true,
    run: ({ store, actions }) => {
      if (tool === 'text' || actions.text.finishEditing()) store.selectTool(tool);
    },
  })),
);
