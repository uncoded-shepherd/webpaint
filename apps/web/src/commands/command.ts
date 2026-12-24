import type { EditorStore } from '../state/store.ts';
import type { AppState } from '../state/store.ts';
import type { AppActions } from './actions.ts';

export type CommandGroup =
  'file' | 'edit' | 'view' | 'image' | 'pages' | 'tools' | 'shape' | 'text' | 'color' | 'help';

/** `mod` is Command on macOS and Ctrl elsewhere. */
export interface Shortcut {
  /**
   * `KeyboardEvent.key`, lower case, or `KeyboardEvent.code` for a binding with
   * `alt`: Option changes the character on macOS, the code stays put.
   */
  readonly key: string;
  readonly mod?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
  /** The Ctrl key itself, on every platform. */
  readonly ctrl?: boolean;
}

export interface CommandContext {
  readonly store: EditorStore;
  readonly actions: AppActions;
}

/**
 * One user action. The menu bar, the context menu, the keyboard and the shortcut
 * test all read the same table, so an action exists in all of them or in none.
 */
export interface Command {
  /** `group.verb`, stable: tests and menus refer to it. */
  readonly id: string;
  readonly label: string | ((state: AppState) => string);
  /** The first one is shown in menus. */
  readonly shortcuts?: readonly Shortcut[];
  readonly group: CommandGroup;
  /** Commands with the same section sit together between separators. */
  readonly section?: number;
  /** Also shown in the canvas context menu, at this position. */
  readonly contextMenu?: number;
  /** For toggles and choices: draws the check mark. */
  isChecked?(state: AppState): boolean;
  /** Enabled only when `run` can actually do something. */
  isEnabled(state: AppState): boolean;
  run(ctx: CommandContext): void | Promise<void>;
}
