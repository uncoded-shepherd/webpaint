import type { Command } from './command.ts';
import { colorCommands } from './color.ts';
import { editCommands } from './edit.ts';
import { fileCommands } from './file.ts';
import { helpCommands } from './help.ts';
import { imageCommands } from './image.ts';
import { pageCommands } from './pages.ts';
import { selectionCommands } from './selection.ts';
import { shapeCommands } from './shape.ts';
import { textCommands } from './text.ts';
import { toolCommands } from './tools.ts';
import { viewCommands } from './view.ts';

/**
 * Every command in the app, in menu order. A unit adds its own file of commands
 * next to this one and one line here.
 */
export const COMMANDS: readonly Command[] = [
  ...fileCommands,
  ...editCommands,
  ...selectionCommands,
  ...viewCommands,
  ...imageCommands,
  ...pageCommands,
  ...toolCommands,
  ...shapeCommands,
  ...textCommands,
  ...colorCommands,
  ...helpCommands,
];

const byId = new Map(COMMANDS.map((command) => [command.id, command]));

export function commandById(id: string): Command {
  const command = byId.get(id);
  if (!command) throw new Error(`No command "${id}"`);
  return command;
}
