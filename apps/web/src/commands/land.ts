import type { CommandContext } from './command.ts';

/**
 * Finish whatever is half done: an open text box, a pending shape, floating
 * content. For commands that work on the picture as a whole. False when the text
 * could not be landed, and the command must stop.
 */
export function land({ store, actions }: CommandContext): boolean {
  if (!actions.text.finishEditing()) return false;
  store.noteChange(store.engine.commitPendingShape());
  store.noteChange(store.engine.commitFloating());
  return true;
}
