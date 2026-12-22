import type { ReactNode } from 'react';
import { useEffect, useId, useRef } from 'react';
import { useEditor } from '../editor.ts';
import { IconButton } from './controls.tsx';

/** A dialog that holds the keyboard until it is closed. */
export function Modal({
  title,
  className = '',
  onClose,
  children,
}: {
  readonly title: string;
  readonly className?: string;
  onClose(): void;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const { view } = useEditor();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    // The browser would pick the close button, where Enter throws the work away.
    (dialog?.querySelector<HTMLElement>('[data-first]:not([data-first=false])') ?? dialog)?.focus();
    return () => {
      dialog?.close();
      // Not before: a page behind an open dialog cannot take the keyboard.
      view.focus();
    };
  }, [view]);
  return (
    <dialog
      ref={ref}
      className={`modal ${className}`}
      aria-labelledby={id}
      tabIndex={-1}
      onCancel={(event) => {
        // React takes it off the page; the browser must not hide it first.
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-body">
        <header>
          <h2 id={id}>{title}</h2>
          <IconButton icon="close" label="Close" onClick={onClose} />
        </header>
        {children}
      </div>
    </dialog>
  );
}
