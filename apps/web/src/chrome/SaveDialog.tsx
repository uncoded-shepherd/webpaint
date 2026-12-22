import type { ExportFormat } from '@app/codecs';
import { FORMAT_INFO, iconSide } from '@app/codecs';
import { Bitmap } from '@app/engine';
import { useEffect, useId, useRef, useState } from 'react';
import { commandById } from '../commands/commands.ts';
import { commandForKey } from '../commands/shortcuts.ts';
import { useEditor } from '../editor.ts';
import { codecs } from '../io/codecs.ts';
import { scaledSize } from '../io/files.ts';
import type { SaveKind } from '../io/saveKinds.ts';
import { KIND_INFO, MAIN_KINDS, MORE_KINDS, splitName } from '../io/saveKinds.ts';
import { useAppState } from '../state/storeContext.ts';
import { Choice, Slider } from './controls.tsx';
import { Modal } from './Modal.tsx';

const SCALES = [0.25, 0.5, 1, 2, 3, 4] as const;

export function SaveDialog({
  startsWithOptions,
  onClose,
}: {
  readonly startsWithOptions: boolean;
  onClose(): void;
}) {
  const editor = useEditor();
  const size = useAppState((state) => state.canvasSize);
  const documentName = useAppState((state) => state.documentName);
  const page = useAppState((state) => state.page);
  const [typed, setTyped] = useState(() => splitName(documentName).stem);
  const [picked, setPicked] = useState<SaveKind>(() => editor.files.kind);
  /** What this browser can write. `null` until it has said. */
  const [formats, setFormats] = useState<readonly ExportFormat[] | null>(null);
  const [showsMore, setShowsMore] = useState(false);
  const [showsOptions, setShowsOptions] = useState(startsWithOptions);
  const [scale, setScale] = useState(1);
  const [quality, setQuality] = useState(90);
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  // Fingers get the button: a keyboard over half the screen would hide the choice.
  const [hasKeys] = useState(() => !matchMedia('(pointer: coarse)').matches);

  useEffect(() => {
    let isOpen = true;
    void codecs.probeCapabilities([]).then(
      ({ encode }) => {
        if (isOpen) setFormats(encode);
      },
      () => undefined,
    );
    return () => {
      isOpen = false;
    };
  }, []);
  useEffect(() => {
    if (document.activeElement === field.current) field.current?.select();
    // Once more Mod+S, and the browser would offer to save the page itself.
    const saves = [commandById('file.save'), commandById('file.export')];
    const onKey = (event: KeyboardEvent): void => {
      if (commandForKey(saves, event, editor.platform)) event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [editor]);

  const isOffered = (kind: SaveKind): boolean =>
    kind === 'project' || (formats ? formats.includes(kind) : MAIN_KINDS.includes(kind));
  const name = splitName(typed);
  // An ending that is typed is a choice as well.
  const hasEnding = name.kind !== null && isOffered(name.kind);
  const kind = hasEnding ? name.kind! : picked;
  const pick = (next: SaveKind): void => {
    setPicked(next);
    if (hasEnding) setTyped(name.stem);
  };

  const format = kind === 'project' ? null : FORMAT_INFO[kind];
  const { width, height } = scaledSize(size, format ? scale : 1);
  const side = iconSide({ width, height });
  const isTooLarge = !Bitmap.isSizeSupported(width, height);
  const lineOf = (one: SaveKind): string => {
    if (one !== 'pdf' || !editor.files.source) return KIND_INFO[one].line;
    return page
      ? 'Puts this page back, and keeps the others as they were'
      : 'Puts the page back into the file';
  };
  const kinds = [
    ...MAIN_KINDS.filter(isOffered),
    ...MORE_KINDS.filter((one) => one === kind || (showsMore && isOffered(one))),
  ];

  return (
    <Modal title="Save" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (isTooLarge) return;
          onClose();
          void editor.actions.files.save({
            kind,
            name: typed,
            scale: format ? scale : 1,
            quality: quality / 100,
          });
        }}
      >
        <label className="field">
          <span className="field-head">File name</span>
          <span className="file-name">
            {/* As wide as the name, so that the ending stands right behind it. */}
            <span className="file-stem">
              <span aria-hidden="true">{typed || 'Untitled'}</span>
              <input
                ref={field}
                type="text"
                aria-label="File name"
                aria-describedby={`${id}ending`}
                value={typed}
                placeholder="Untitled"
                maxLength={120}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                enterKeyHint="done"
                data-first={hasKeys}
                onChange={(event) => {
                  setTyped(event.target.value);
                }}
              />
            </span>
            <span id={`${id}ending`} className="file-ending">
              {hasEnding ? '' : KIND_INFO[kind].ending}
            </span>
          </span>
        </label>
        <fieldset className="field">
          <legend className="field-head">Kind</legend>
          {kinds.map((one) => (
            <label key={one} className="kind">
              <input
                type="radio"
                name={id}
                aria-label={KIND_INFO[one].label}
                aria-describedby={id + one}
                checked={one === kind}
                onChange={() => {
                  pick(one);
                }}
              />
              <span>
                <strong>{KIND_INFO[one].label}</strong>
                <span id={id + one}>{lineOf(one)}</span>
              </span>
            </label>
          ))}
          <Fold label="More kinds" isOpen={showsMore} onChange={setShowsMore} />
        </fieldset>
        {format && (
          <div className="save-options">
            <Fold label="Options" isOpen={showsOptions} onChange={setShowsOptions} />
            {showsOptions && (
              <>
                {format.supportsQuality && (
                  <Slider
                    label="Quality"
                    value={quality}
                    min={10}
                    max={100}
                    step={5}
                    show={(value) => `${value}%`}
                    onChange={setQuality}
                  />
                )}
                <Choice
                  label="Scale"
                  isWide
                  value={String(scale)}
                  options={SCALES.map((value) => ({
                    value: String(value),
                    label: `${value * 100}%`,
                  }))}
                  onChange={(value) => {
                    setScale(Number(value));
                  }}
                />
                {!format.supportsAlpha && <p className="hint">Transparent parts become Color 2.</p>}
              </>
            )}
          </div>
        )}
        {isTooLarge && (
          <p className="problem" role="alert">
            Too large. A picture has about 33 million pixels at most.
          </p>
        )}
        <footer>
          <span className="hint">
            {kind === 'ico' ? `${side} × ${side}` : `${width} × ${height}`} px
          </span>
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="button primary"
            data-first={!hasKeys}
            disabled={isTooLarge}
          >
            Save
          </button>
        </footer>
      </form>
    </Modal>
  );
}

/** Shows more of the dialog, or less. */
function Fold({
  label,
  isOpen,
  onChange,
}: {
  readonly label: string;
  readonly isOpen: boolean;
  onChange(isOpen: boolean): void;
}) {
  return (
    <button
      type="button"
      className="dialog-fold"
      aria-expanded={isOpen}
      onClick={() => {
        onChange(!isOpen);
      }}
    >
      {label}
    </button>
  );
}
