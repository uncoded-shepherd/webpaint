import type { KeyboardEvent } from 'react';
import { useEffect, useRef, useState } from 'react';
import { APP_NAME } from '../brand.ts';
import type { CommandGroup } from '../commands/command.ts';
import { COMMANDS, commandById } from '../commands/commands.ts';
import { shortcutLabel } from '../commands/shortcuts.ts';
import { useEditor } from '../editor.ts';
import { useAppState } from '../state/storeContext.ts';
import { IconButton } from './controls.tsx';
import type { IconName } from './icons.tsx';
import { Icon } from './icons.tsx';
import type { MenuItem } from './Menu.tsx';
import { Menu, menuItems } from './Menu.tsx';

const inGroup = (group: CommandGroup) => COMMANDS.filter((command) => command.group === group);

/** Shapes are one tool with many kinds: a submenu in its place, and not fifteen lines. */
const SHAPES: MenuItem = {
  kind: 'submenu',
  label: 'Shapes',
  items: menuItems(inGroup('shape')),
};
const MENUS: readonly { readonly label: string; readonly items: readonly MenuItem[] }[] = [
  { label: 'File', items: menuItems(inGroup('file')) },
  { label: 'Edit', items: menuItems(inGroup('edit')) },
  { label: 'View', items: menuItems(inGroup('view')) },
  { label: 'Image', items: menuItems(inGroup('image')) },
  { label: 'Pages', items: menuItems(inGroup('pages')) },
  {
    label: 'Tools',
    items: [
      ...menuItems(inGroup('tools')).map((item) =>
        item.kind === 'command' && item.command.id === 'tools.shape' ? SHAPES : item,
      ),
      { kind: 'separator', id: 'before more' } as const,
      ...menuItems(inGroup('color')),
    ],
  },
  { label: 'Text', items: menuItems(inGroup('text')) },
  { label: 'Help', items: menuItems(inGroup('help')) },
].filter(({ items }) => items.length > 0);

/** All of them behind one button, for a narrow window. */
const EVERYTHING: readonly MenuItem[] = MENUS.map(({ label, items }) => ({
  kind: 'submenu',
  label,
  items,
}));

export function MenuBar() {
  const editor = useEditor();
  const [open, setOpen] = useState<{ label: string; byKey: boolean } | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  /** What pressed a title last: on an iPhone the click after a tap can call itself a mouse's. */
  const pressedBy = useRef('');

  useEffect(() => {
    if (!open) return;
    const onPress = (event: PointerEvent): void => {
      if (!(event.target instanceof Node && bar.current?.contains(event.target))) setOpen(null);
    };
    const onBlur = (): void => {
      setOpen(null);
    };
    window.addEventListener('pointerdown', onPress, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointerdown', onPress, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [open]);

  const titles = (): HTMLElement[] =>
    bar.current ? [...bar.current.querySelectorAll<HTMLElement>('[data-title]')] : [];
  const step = (by: number, opens: boolean): void => {
    const labels = titles();
    const from = open
      ? labels.findIndex(({ dataset }) => dataset.title === open.label)
      : labels.findIndex((title) => title === document.activeElement);
    const next = labels[(from + by + labels.length) % labels.length];
    next?.focus();
    if (opens && next?.dataset.title) setOpen({ label: next.dataset.title, byKey: true });
  };
  const close = (ran: boolean): void => {
    const label = open?.label;
    setOpen(null);
    if (ran) editor.view.focus();
    else
      titles()
        .find(({ dataset }) => dataset.title === label)
        ?.focus();
  };
  const onTitleKey = (event: KeyboardEvent, label: string): void => {
    if (event.key === 'ArrowDown') setOpen({ label, byKey: true });
    else if (event.key === 'ArrowRight') step(1, false);
    else if (event.key === 'ArrowLeft') step(-1, false);
    else if (event.key === 'Escape' && open) close(false);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const title = (label: string, items: readonly MenuItem[], className: string) => (
    <div key={label} className={className}>
      <button
        type="button"
        role="menuitem"
        className="menu-title"
        data-title={label}
        aria-haspopup="menu"
        aria-expanded={open?.label === label}
        aria-label={label}
        onPointerDown={(event) => {
          pressedBy.current = event.pointerType;
          if (event.button !== 0 || event.pointerType !== 'mouse') return;
          setOpen(open?.label === label ? null : { label, byKey: false });
        }}
        onClick={(event) => {
          // A mouse was served on the press already.
          if (event.detail > 0 && pressedBy.current === 'mouse') return;
          setOpen(open?.label === label ? null : { label, byKey: event.detail === 0 });
        }}
        onPointerEnter={(event) => {
          if (open && event.pointerType === 'mouse') setOpen({ label, byKey: false });
        }}
        onKeyDown={(event) => {
          onTitleKey(event, label);
        }}
      >
        {label === 'Menu' ? <Icon name="menu" /> : label}
      </button>
      {open?.label === label && (
        <Menu
          key={label}
          label={label}
          items={items}
          takesFocus={open.byKey}
          onClose={close}
          onSide={(by) => {
            step(by, true);
          }}
        />
      )}
    </div>
  );

  return (
    <header className="menu-bar">
      <div ref={bar} role="menubar" aria-label={`${APP_NAME} menus`} className="menu-titles">
        {title('Menu', EVERYTHING, 'only-narrow')}
        {MENUS.map(({ label, items }) => title(label, items, 'only-wide'))}
      </div>
      <DocumentName />
      <div className="header-actions">
        <HeaderButton id="tools.signature" icon="signature" />
        <HeaderButton id="edit.undo" icon="undo" />
        <HeaderButton id="edit.redo" icon="redo" />
        <button
          type="button"
          className="button primary"
          // A narrow window shows the picture alone.
          aria-label="Save"
          title="Save the picture as a file"
          onClick={() => {
            editor.run(commandById('file.save'));
          }}
        >
          <Icon name="download" size={16} />
          <span>Save</span>
        </button>
      </div>
    </header>
  );
}

export function HeaderButton({ id, icon }: { readonly id: string; readonly icon: IconName }) {
  const editor = useEditor();
  const command = commandById(id);
  const label = useAppState((state) =>
    typeof command.label === 'string' ? command.label : command.label(state),
  );
  const isEnabled = useAppState((state) => command.isEnabled(state));
  const [shortcut] = command.shortcuts ?? [];
  return (
    <IconButton
      icon={icon}
      // The dots say that a dialog follows; read out they are noise.
      label={label.replace('…', '')}
      hint={shortcut && shortcutLabel(shortcut, editor.platform)}
      isDisabled={!isEnabled}
      onClick={() => {
        editor.run(command);
      }}
    />
  );
}

function DocumentName() {
  const name = useAppState((state) => state.documentName);
  const isUnsaved = useAppState((state) => state.isUnsaved);
  const isExported = useAppState((state) => state.isExported);
  const { files } = useEditor();
  useEffect(() => {
    // Never the file name: titles go into the browser's history, and with sync
    // on to its maker's servers.
    document.title = `${isUnsaved ? '• ' : ''}${APP_NAME}`;
  }, [isUnsaved]);
  return (
    <div className="document-name">
      <span className="document-title">{name}</span>
      {isUnsaved && (
        <span className="unsaved" title={isExported ? files.whySave() : undefined}>
          {isExported ? 'Copy saved' : 'Not saved'}
        </span>
      )}
    </div>
  );
}
