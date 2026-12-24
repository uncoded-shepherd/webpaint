import type { Command, Shortcut } from './command.ts';

export type Platform = 'mac' | 'other';

type KeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

export function matchesShortcut(event: KeyPress, shortcut: Shortcut, platform: Platform): boolean {
  const mac = platform === 'mac';
  const wantsMeta = mac && shortcut.mod === true;
  const wantsCtrl = shortcut.ctrl === true || (!mac && shortcut.mod === true);
  if (event.metaKey !== wantsMeta || event.ctrlKey !== wantsCtrl) return false;
  if (event.altKey !== (shortcut.alt === true)) return false;
  if (event.shiftKey !== (shortcut.shift === true)) return false;
  return shortcut.alt ? event.code === shortcut.key : event.key.toLowerCase() === shortcut.key;
}

export const commandForKey = (
  commands: readonly Command[],
  event: KeyPress,
  platform: Platform,
): Command | undefined =>
  commands.find((command) =>
    command.shortcuts?.some((shortcut) => matchesShortcut(event, shortcut, platform)),
  );

const NAMES: Readonly<Record<string, string>> = {
  arrowup: 'Up',
  arrowdown: 'Down',
  arrowleft: 'Left',
  arrowright: 'Right',
  delete: 'Del',
  backspace: 'Backspace',
  escape: 'Esc',
  enter: 'Enter',
  pageup: 'Page Up',
  pagedown: 'Page Down',
  ' ': 'Space',
};

/** How a menu shows it: symbols on macOS, words elsewhere. */
export function shortcutLabel(shortcut: Shortcut, platform: Platform): string {
  const raw = shortcut.key.replace(/^(Key|Digit)/, '');
  const key = NAMES[raw.toLowerCase()] ?? (raw.length === 1 ? raw.toUpperCase() : raw);
  const mac = platform === 'mac';
  const parts: string[] = [];
  if (shortcut.ctrl || (!mac && shortcut.mod)) parts.push(mac ? '⌃' : 'Ctrl');
  if (shortcut.alt) parts.push(mac ? '⌥' : 'Alt');
  if (shortcut.shift) parts.push(mac ? '⇧' : 'Shift');
  if (mac && shortcut.mod) parts.push('⌘');
  return [...parts, key].join(mac ? '' : '+');
}
