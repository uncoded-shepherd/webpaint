import type { KeyboardEvent } from 'react';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useEditor } from '../editor.ts';
import type { PageInfo } from '../state/store.ts';
import { PagePicture } from './PageStrip.tsx';

/** As wide as a digit: page 9 takes the room of page 10. */
const FIGURE_SPACE = '\u2007';

export const pageName = ({ index, count }: PageInfo): string => `Page ${index + 1} of ${count}`;

/**
 * "Page 2 of 5" in the status bar. A button: it opens a short list of the pages to
 * go to one. A change of page is said to a screen reader.
 */
export function PageJump({ page }: { readonly page: PageInfo }) {
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const name = pageName(page);
  const [said, setSaid] = useState('');
  const first = useRef(true);
  useEffect(() => {
    // Not when it first appears: only a turn of the page is news.
    if (first.current) {
      first.current = false;
      return;
    }
    setSaid(name);
  }, [name]);

  const close = (givesBackKeyboard: boolean): void => {
    setOpen(false);
    if (givesBackKeyboard) button.current?.focus();
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className="page-jump"
        aria-label={name}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        title="Go to a page"
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        Page {String(page.index + 1).padStart(String(page.count).length, FIGURE_SPACE)} of{' '}
        {page.count}
      </button>
      <span className="unseen" role="status">
        {said}
      </span>
      {isOpen && <PageJumpList anchor={button} onClose={close} />}
    </>
  );
}

function PageJumpList({
  anchor,
  onClose,
}: {
  readonly anchor: { readonly current: HTMLElement | null };
  onClose(givesBackKeyboard: boolean): void;
}) {
  const editor = useEditor();
  const { files, thumbnails } = editor;
  const { pages } = files;
  useSyncExternalStore(
    (listener) => pages.subscribe(listener),
    () => pages.revision,
  );
  useSyncExternalStore(
    (listener) => thumbnails.subscribe(listener),
    () => thumbnails.revision,
  );
  const box = useRef<HTMLDivElement>(null);
  const all = pages.pages;
  const at = all.indexOf(pages.pending ?? pages.current);
  const closing = useRef(onClose);
  useEffect(() => {
    closing.current = onClose;
  });

  // Opened once: the keyboard is put on the page shown, not again at each turn.
  const openedAt = useRef(at);
  // Just above the button, however tall the status bar is.
  useLayoutEffect(() => {
    const top = anchor.current?.getBoundingClientRect().top;
    if (box.current && top !== undefined) {
      box.current.style.bottom = `${Math.max(4, window.innerHeight - top + 4)}px`;
    }
  }, [anchor]);
  useEffect(() => {
    const shown = box.current?.querySelectorAll('button')[openedAt.current];
    shown?.focus({ preventScroll: true });
    shown?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  useEffect(() => {
    const outside = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (box.current?.contains(target) || anchor.current?.contains(target)) return;
      closing.current(false);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [anchor]);

  const onKey = (event: KeyboardEvent): void => {
    const buttons = [...(box.current?.querySelectorAll('button') ?? [])];
    const now = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const to: Readonly<Record<string, number>> = {
      ArrowUp: now - 1,
      ArrowLeft: now - 1,
      ArrowDown: now + 1,
      ArrowRight: now + 1,
      Home: 0,
      End: buttons.length - 1,
    };
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
      return;
    }
    if (event.key === 'Tab') {
      onClose(false);
      return;
    }
    const next = to[event.key];
    if (next === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    buttons[Math.max(0, Math.min(buttons.length - 1, next))]?.focus();
  };

  return (
    <div
      ref={box}
      className="page-jump-list"
      role="dialog"
      aria-label="Go to page"
      onKeyDown={onKey}
    >
      <ol>
        {all.map((page, index) => (
          <li key={page.id}>
            <button
              type="button"
              aria-current={index === at ? 'page' : undefined}
              onClick={(event) => {
                void files.goToPage(index);
                onClose(event.detail === 0);
              }}
            >
              <PagePicture size={pages.sizeIn(page)} picture={thumbnails.of(page)} />
              <span>Page {index + 1}</span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
