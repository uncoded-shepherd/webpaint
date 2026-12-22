import type { AppActions } from '../commands/actions.ts';
import type { Command } from '../commands/command.ts';
import type { Platform } from '../commands/shortcuts.ts';
import { commandForKey } from '../commands/shortcuts.ts';
import type { EditorStore } from '../state/store.ts';

export interface KeyboardOptions {
  readonly store: EditorStore;
  readonly actions: AppActions;
  readonly commands: readonly Command[];
  readonly platform: Platform;
  run(command: Command): void;
  /** Escape. */
  cancel(): void;
  /** A dialog has the keyboard. */
  isBlocked(): boolean;
  nudge(dx: number, dy: number): void;
}

const NUDGES: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
/** What a text field does by itself with Mod held. */
const FIELD_KEYS = new Set(['a', 'c', 'v', 'x', 'z', 'y', 'b', 'i', 'u']);

const isTextField = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.closest('textarea, select, input:not([type=range], [type=checkbox], [type=radio])') !==
    null;
/** Controls that have a use of their own for arrows, Enter and Delete. */
const isControl = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.closest('input, button, a, [role^=menu], [role=radio]') !== null;

/** The keyboard, for everything that is not typed into a field. */
export function handleKeys(options: KeyboardOptions): (event: KeyboardEvent) => void {
  return (event) => {
    const { target } = event;
    if (event.defaultPrevented || event.isComposing || options.isBlocked()) return;
    const inField = isTextField(target);
    const mod = event.metaKey || event.ctrlKey;
    if (inField && (!mod || (FIELD_KEYS.has(event.key.toLowerCase()) && !event.altKey))) return;
    const isPlain = !mod && !event.altKey;

    if (event.key === 'Escape' && isPlain) {
      event.preventDefault();
      options.cancel();
      return;
    }
    const inControl = isControl(target);
    const nudge = NUDGES[event.key];
    if (nudge && isPlain && !inControl && options.store.engine.floating) {
      event.preventDefault();
      options.nudge(...nudge);
      return;
    }
    if (inControl && isPlain && /^(Enter|Delete|Backspace|Tab)$/.test(event.key)) return;

    const command = commandForKey(options.commands, event, options.platform);
    if (!command) return;
    // The browser turns this one into a paste event, which carries the picture.
    if (command.id === 'edit.paste') return;
    // Also when the command is off, so that the browser does not do something else.
    event.preventDefault();
    if (
      event.repeat &&
      !/^(edit\.(undo|redo)|view\.zoom|tools\.(larger|smaller))/.test(command.id)
    ) {
      return;
    }
    if (command.isEnabled(options.store.getState())) options.run(command);
  };
}
