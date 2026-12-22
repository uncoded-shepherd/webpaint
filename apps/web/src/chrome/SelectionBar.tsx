import { commandById } from '../commands/commands.ts';
import { shortcutLabel } from '../commands/shortcuts.ts';
import { useEditor } from '../editor.ts';
import { useAppState } from '../state/storeContext.ts';

/** What can be done with a selection or with floating content, next to the canvas. */
export function SelectionBar() {
  const hasSelection = useAppState((state) => state.hasSelection);
  const hasFloating = useAppState((state) => state.hasFloating);
  if (!hasSelection) return null;
  return hasFloating ? (
    <div className="selection-bar" role="toolbar" aria-label="Floating picture">
      <BarButton id="edit.finish" label="Place" isPrimary />
      <BarButton id="edit.copy" label="Copy" />
      <BarButton id="image.crop" label="Crop" />
      <BarButton id="edit.delete" label="Discard" />
    </div>
  ) : (
    <div className="selection-bar" role="toolbar" aria-label="Selection">
      <BarButton id="image.crop" label="Crop" isPrimary />
      <BarButton id="edit.copy" label="Copy" />
      <BarButton id="edit.cut" label="Cut" />
      <BarButton id="edit.delete" label="Delete" />
    </div>
  );
}

function BarButton({
  id,
  label,
  isPrimary = false,
}: {
  readonly id: string;
  readonly label: string;
  readonly isPrimary?: boolean;
}) {
  const editor = useEditor();
  const command = commandById(id);
  const [shortcut] = command.shortcuts ?? [];
  return (
    <button
      type="button"
      className={isPrimary ? 'button primary' : 'button'}
      onClick={() => {
        editor.run(command);
      }}
    >
      {label}
      {shortcut && <kbd>{shortcutLabel(shortcut, editor.platform)}</kbd>}
    </button>
  );
}
