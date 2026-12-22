import { useSyncExternalStore } from 'react';
import { useEditor } from '../editor.ts';

/** Always there and mostly empty, as a screen reader only hears a change inside it. */
export function ToolNote() {
  const { dialogs } = useEditor();
  const armed = useSyncExternalStore(dialogs.subscribe, () => dialogs.getState().armed);
  return (
    <div className="tool-note" role="status">
      {armed && <span key={armed.id}>{armed.name}</span>}
    </div>
  );
}
