import { APP_NAME, SOURCE_CODE } from '../brand.ts';
import type { CommandGroup, Shortcut } from '../commands/command.ts';
import { COMMANDS } from '../commands/commands.ts';
import { REMOVE_KEPT } from '../commands/help.ts';
import { shortcutLabel } from '../commands/shortcuts.ts';
import { useEditor } from '../editor.ts';
import { KEPT_FOR_DAYS } from '../io/recovery.ts';
import { Modal } from './Modal.tsx';

const GROUPS: readonly (readonly [CommandGroup, string])[] = [
  ['tools', 'Tools'],
  ['shape', 'Shapes'],
  ['file', 'File'],
  ['edit', 'Edit'],
  ['view', 'View'],
  ['image', 'Image'],
  ['text', 'Text'],
  ['color', 'Color'],
];

/** What is not a command but a way to hold the mouse. */
const GESTURES: readonly (readonly [string, string])[] = [
  ['Color 2', 'Drag with the right button'],
  ['Pick a color', 'Alt and click'],
  ['Square, circle, straight', 'Shift while dragging'],
  ['Move the view', 'Space and drag'],
  ['Canvas size', 'Drag the squares beside the picture, or Tab to them and use the arrow keys'],
  ['Zoom', 'Ctrl or ⌘ and scroll'],
  ['Move by 1 px', 'Arrow keys'],
  ['Let go of anything', 'Esc'],
];

export function ShortcutsDialog({ onClose }: { onClose(): void }) {
  const { platform, store } = useEditor();
  // The plain names: "Undo", not "Undo Brush".
  const state = { ...store.getState(), undoName: null, redoName: null };
  const keys = (shortcut: Shortcut): string => shortcutLabel(shortcut, platform);
  return (
    <Modal title="Keyboard shortcuts" className="wide" onClose={onClose}>
      <div className="shortcuts">
        {GROUPS.map(([group, title]) => {
          const commands = COMMANDS.filter((c) => c.group === group && c.shortcuts?.[0]);
          if (commands.length === 0) return null;
          return (
            <section key={group}>
              <h3>{title}</h3>
              <dl>
                {commands.map(({ id, label, shortcuts }) => (
                  <div key={id}>
                    <dt>{typeof label === 'string' ? label : label(state)}</dt>
                    <dd>
                      <kbd>{keys(shortcuts![0]!)}</kbd>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          );
        })}
        <section>
          <h3>Mouse and keys</h3>
          <dl>
            {GESTURES.map(([what, how]) => (
              <div key={what}>
                <dt>{what}</dt>
                <dd>{how}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </Modal>
  );
}

export function AboutDialog({ onClose }: { onClose(): void }) {
  return (
    <Modal title={`About ${APP_NAME}`} onClose={onClose}>
      <p>A small paint program that runs in this browser.</p>
      <p className="hint">
        Your pictures never leave this computer. Nothing is uploaded, and saving downloads a file.
      </p>
      <p className="hint">
        This browser keeps a copy of unsaved work for {KEPT_FOR_DAYS} days, in case the page closes
        by accident, and the signatures you ask it to keep. Anyone who uses this browser after you
        can open them. Help, then “{REMOVE_KEPT}”, deletes them.
      </p>
      {!window.isSecureContext && (
        <p className="hint">
          Drawing, opening and saving all work here. At an https address the app can also be
          installed, work without a connection, copy pictures and capture the screen.
        </p>
      )}
      <p className="hint">
        Free software under the MIT license.{' '}
        <a href="./notices.txt" target="_blank" rel="noreferrer">
          Licenses
        </a>{' '}
        of the parts it is made of.
      </p>
      <p className="hint">
        {APP_NAME} is free and open source.{' '}
        <a href={SOURCE_CODE} target="_blank" rel="noopener noreferrer">
          Code on GitHub
        </a>
      </p>
    </Modal>
  );
}
