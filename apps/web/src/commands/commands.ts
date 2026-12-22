import type { Command } from './command.ts';
import { colorCommands } from './color.ts';
import { editCommands } from './edit.ts';
import { toolCommands } from './tools.ts';

/**
 * Every command in the app, in menu order. A unit adds its own file of commands
 * next to this one and one line here.
 */
export const COMMANDS: readonly Command[] = [...editCommands, ...toolCommands, ...colorCommands];

const byId = new Map(COMMANDS.map((command) => [command.id, command]));

export function commandById(id: string): Command {
  const command = byId.get(id);
  if (!command) throw new Error(`No command "${id}"`);
  return command;
}
