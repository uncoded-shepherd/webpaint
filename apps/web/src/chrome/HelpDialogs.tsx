import { APP_NAME, SOURCE_CODE } from '../brand.ts';
import type { CommandGroup, Shortcut } from '../commands/command.ts';
import { COMMANDS } from '../commands/commands.ts';
import { REMOVE_KEPT } from '../commands/help.ts';
import { shortcutLabel } from '../commands/shortcuts.ts';
import { useEditor } from '../editor.ts';
import { KEPT_FOR_DAYS } from '../io/recovery.ts';
import { APP_VERSION, buildOfPage, versionText } from '../version.ts';
import { Modal } from './Modal.tsx';

const GROUPS: readonly (readonly [CommandGroup, string])[] = [
  ['tools', 'Tools'],
  ['shape', 'Shapes'],
  ['file', 'File'],
  ['edit', 'Edit'],
  ['view', 'View'],
  ['image', 'Image'],
  ['pages', 'Pages'],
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
  [
    'Pages',
    'The large arrows at the sides, Page Up and Page Down, or Alt and Left or Right; click “Page 2 of 5” for a list. Drag a page in the list to move it, or Alt and Up or Down',
  ],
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
                      {shortcuts!.slice(0, 2).map((shortcut, index) => (
                        <span key={index}>
                          {index > 0 && ' or '}
                          <kbd>{keys(shortcut)}</kbd>
                        </span>
                      ))}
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

export function SmallerPdfDialog({ onClose }: { onClose(): void }) {
  return (
    <Modal title="Make a PDF smaller" onClose={onClose}>
      <p>
        Save, choose PDF, then open Export size. It shows how large the file is as it is, and how
        large each choice makes it, worked out on this computer before anything is saved.
      </p>
      <p className="hint">
        Pictures: JPEG steps make photos and scans much smaller. Lossless keeps every pixel.
        Resolution: 150 dpi keeps text clear; 100 dpi makes small print hard to read. Black and
        white is the smallest for forms and signatures, but photos and pale colors are lost.
      </p>
      <p className="hint">
        Fit under a size: pick 1, 2, 5 or 10 MB, or type a number, and the best-looking choice under
        it is chosen. If none is small enough, it says so, and how small it can get. 1 MB here is
        1,000,000 bytes. The preview shows a part of the page as it is and as it will be saved, at
        100%.
      </p>
    </Modal>
  );
}

export function PagesHelpDialog({ onClose }: { onClose(): void }) {
  return (
    <Modal title="Working with pages" onClose={onClose}>
      <p>
        A PDF opens with all its pages in the list beside the picture, or under it on a phone. The
        large arrows at the left and right of the picture turn the page; on the last page the right
        one adds a new page. Click “Page 2 of 5” at the bottom for a list of the pages, click a page
        in the list, or press Page Up and Page Down. Each page keeps its own Undo.
      </p>
      <p className="hint">
        The Pages menu adds a blank page (as large as this one, Letter or A4), and duplicates,
        rotates, moves and deletes the page shown. Drag a page in the list to move it, or press Alt
        and Up or Down. Add pages from a file puts the pages of another PDF, or a picture, after the
        page shown. Undo takes each of these back.
      </p>
      <p className="hint">
        Save writes every page when it is a PDF or the project. Pages not drawn on stay exactly as
        they were. A picture save (PNG, JPEG and the others) is the current page only. A project
        opens again at the page it was saved on.
      </p>
    </Modal>
  );
}

export function AboutDialog({ onClose }: { onClose(): void }) {
  return (
    <Modal title={`About ${APP_NAME}`} onClose={onClose}>
      <p>A small paint program that runs in this browser.</p>
      <p className="hint about-version">{versionText(APP_VERSION, buildOfPage())}</p>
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
