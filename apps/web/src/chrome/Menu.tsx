import type { KeyboardEvent, ReactNode } from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Command } from '../commands/command.ts';
import { shortcutLabel } from '../commands/shortcuts.ts';
import { useEditor } from '../editor.ts';
import { useAppState } from '../state/storeContext.ts';
import { Icon } from './icons.tsx';

export type MenuItem =
  | { readonly kind: 'command'; readonly command: Command }
  | { readonly kind: 'separator'; readonly id: string }
  | { readonly kind: 'submenu'; readonly label: string; readonly items: readonly MenuItem[] };

/** Commands in table order, with a line wherever the section changes. */
export function menuItems(
  commands: readonly Command[],
  section: (command: Command) => number = (command) => command.section ?? 0,
): MenuItem[] {
  const items: MenuItem[] = [];
  let last: number | undefined;
  for (const command of commands) {
    const now = section(command);
    if (last !== undefined && now !== last) {
      items.push({ kind: 'separator', id: `before ${command.id}` });
    }
    last = now;
    items.push({ kind: 'command', command });
  }
  return items;
}

export interface MenuProps {
  readonly label: string;
  readonly items: readonly MenuItem[];
  /** Put the keyboard on the first item. */
  readonly takesFocus: boolean;
  /** `ran` when a command was chosen, so the canvas gets the keyboard back. */
  onClose(ran: boolean): void;
  /** Left and right, past the edge of this menu. */
  onSide?(step: 1 | -1): void;
}

const buttonsOf = (menu: HTMLElement): HTMLElement[] =>
  [...menu.querySelectorAll<HTMLElement>('[role^=menuitem]')].filter(
    (item) => item.closest('[role=menu]') === menu,
  );

interface OpenSubmenu {
  readonly label: string;
  readonly byKey: boolean;
}

/** As in styles.css: here a submenu opens under its title and not beside it. */
const isNarrow = (): boolean => !matchMedia('(min-width: 721px)').matches;

export function Menu({ label, items, takesFocus, onClose, onSide }: MenuProps): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  /** What pressed a title last: on an iPhone the click after a tap can call itself a mouse's. */
  const pressedBy = useRef('');
  const [submenus, setSubmenus] = useState<readonly OpenSubmenu[]>([]);
  const show = (label: string, byKey: boolean): void => {
    setSubmenus([{ label, byKey }]);
  };

  // A submenu near the bottom of the window grows upward.
  useLayoutEffect(() => {
    const menu = ref.current!;
    const below = window.innerHeight - 6 - menu.getBoundingClientRect().bottom;
    if (below < 0 && menu.parentElement?.className === 'submenu') {
      menu.style.marginTop = `${below}px`;
    }
  }, []);

  useEffect(() => {
    if (takesFocus && ref.current) buttonsOf(ref.current)[0]?.focus();
  }, [takesFocus]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // Letters pick an item here; they must not also arm a tool.
    event.stopPropagation();
    const buttons = buttonsOf(event.currentTarget);
    const at = buttons.findIndex((button) => button === document.activeElement);
    const focus = (index: number): void => {
      buttons[(index + buttons.length) % buttons.length]?.focus();
    };
    switch (event.key) {
      case 'ArrowDown':
        focus(at + 1);
        break;
      case 'ArrowUp':
        focus(at < 0 ? -1 : at - 1);
        break;
      case 'Home':
        focus(0);
        break;
      case 'End':
        focus(-1);
        break;
      case 'ArrowRight': {
        const name = buttons[at]?.dataset.submenu;
        if (name) show(name, true);
        else onSide?.(1);
        break;
      }
      case 'ArrowLeft':
        onSide?.(-1);
        break;
      case 'Escape':
      case 'Tab':
        onClose(false);
        break;
      default: {
        if (event.key.length !== 1 || event.key === ' ') return;
        const letter = event.key.toLowerCase();
        const order = [...buttons.slice(at + 1), ...buttons.slice(0, at + 1)];
        order.find((button) => button.textContent.trim().toLowerCase().startsWith(letter))?.focus();
      }
    }
    event.preventDefault();
  };

  return (
    <div ref={ref} role="menu" className="menu" aria-label={label} onKeyDown={onKeyDown}>
      {items.map((item) => {
        if (item.kind === 'separator') return <div key={item.id} role="separator" />;
        if (item.kind === 'command') {
          return (
            <CommandItem
              key={item.command.id}
              command={item.command}
              onRun={() => {
                onClose(true);
              }}
              onEnter={() => {
                if (!isNarrow()) setSubmenus([]);
              }}
            />
          );
        }
        const submenu = submenus.find(({ label: open }) => open === item.label);
        const isOpen = submenu !== undefined;
        return (
          <div
            key={item.label}
            className="submenu"
            onPointerEnter={(event) => {
              if (event.pointerType === 'mouse' && !isNarrow()) show(item.label, false);
            }}
          >
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              data-submenu={item.label}
              aria-haspopup="menu"
              aria-expanded={isOpen}
              onPointerDown={(event) => {
                pressedBy.current = event.pointerType;
              }}
              onClick={(event) => {
                const pointerType = event.detail > 0 ? pressedBy.current : '';
                if (pointerType === 'mouse' && isNarrow()) {
                  // The others stay as they are, or this title would jump away from
                  // under the pointer as one above it closes.
                  const others = submenus.filter((other) => other !== submenu);
                  setSubmenus(isOpen ? others : [...others, { label: item.label, byKey: false }]);
                  return;
                }
                // The mouse has opened it on the way in, so a click must not close it.
                if (isOpen && pointerType === 'mouse') return;
                if (isOpen) setSubmenus([]);
                else show(item.label, event.detail === 0);
              }}
            >
              <span className="menu-check" />
              <span className="menu-label">{item.label}</span>
              <Icon name="chevronRight" size={14} />
            </button>
            {submenu && (
              <Menu
                label={item.label}
                items={item.items}
                takesFocus={submenu.byKey}
                onClose={onClose}
                onSide={(step) => {
                  if (step === 1) {
                    onSide?.(1);
                    return;
                  }
                  setSubmenus([]);
                  if (ref.current) {
                    buttonsOf(ref.current)
                      .find((button) => button.dataset.submenu === item.label)
                      ?.focus();
                  }
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

function CommandItem({
  command,
  onRun,
  onEnter,
}: {
  readonly command: Command;
  onRun(): void;
  onEnter(): void;
}) {
  const editor = useEditor();
  const label = useAppState((state) =>
    typeof command.label === 'string' ? command.label : command.label(state),
  );
  const isEnabled = useAppState((state) => command.isEnabled(state));
  const isChecked = useAppState((state) => command.isChecked?.(state));
  const [shortcut] = command.shortcuts ?? [];
  return (
    <button
      type="button"
      role={isChecked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      className="menu-item"
      data-command={command.id}
      aria-checked={isChecked}
      // Still reachable by the arrow keys, so that a reader hears it exists.
      aria-disabled={!isEnabled}
      onPointerEnter={onEnter}
      onClick={() => {
        if (!isEnabled) return;
        onRun();
        editor.run(command);
      }}
    >
      <span className="menu-check">{isChecked && <Icon name="check" size={14} />}</span>
      <span className="menu-label">{label}</span>
      {shortcut && <kbd>{shortcutLabel(shortcut, editor.platform)}</kbd>}
    </button>
  );
}
