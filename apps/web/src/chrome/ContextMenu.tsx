import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { COMMANDS } from '../commands/commands.ts';
import type { MenuPoint } from '../editor.ts';
import { useEditor } from '../editor.ts';
import { Menu, menuItems } from './Menu.tsx';

const ITEMS = menuItems(
  COMMANDS.filter((command) => command.contextMenu !== undefined).sort(
    (a, b) => a.contextMenu! - b.contextMenu!,
  ),
  (command) => Math.floor(command.contextMenu! / 10),
);

export function ContextMenu() {
  const editor = useEditor();
  const [at, setAt] = useState<MenuPoint | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => editor.onContextMenu(setAt), [editor]);

  useEffect(() => {
    if (!at) return;
    const close = (event: Event): void => {
      if (!(event.target instanceof Node && ref.current?.contains(event.target))) setAt(null);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
    };
  }, [at]);

  // Its size is only known once it is there. Keep all of it on the page.
  useLayoutEffect(() => {
    const box = ref.current;
    if (!at || !box) return;
    const { width, height } = box.getBoundingClientRect();
    box.style.left = `${Math.max(4, Math.min(at.x, window.innerWidth - width - 4))}px`;
    box.style.top = `${Math.max(4, Math.min(at.y, window.innerHeight - height - 4))}px`;
  }, [at]);

  if (!at) return null;
  return (
    <div ref={ref} className="context-menu">
      <Menu
        key={`${at.x},${at.y}`}
        label="Canvas"
        items={ITEMS}
        takesFocus
        onClose={() => {
          setAt(null);
          editor.view.focus();
        }}
      />
    </div>
  );
}
