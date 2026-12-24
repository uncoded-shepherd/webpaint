import type { ExportFormat, PdfCompression } from '@app/codecs';
import {
  FORMAT_INFO,
  PDF_RENDER_SCALE,
  STRAIGHT,
  fitUnder,
  iconSide,
  sizeInWords,
} from '@app/codecs';
import { Bitmap, colourToHex, scaled } from '@app/engine';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { commandById } from '../commands/commands.ts';
import { commandForKey } from '../commands/shortcuts.ts';
import { useEditor } from '../editor.ts';
import { codecs } from '../io/codecs.ts';
import { pictureCanvas, scaledPicture, scaledSize } from '../io/files.ts';
import { SAME_PAGE, lastPage, paperOf, rememberPage } from '../io/paper.ts';
import type { SaveKind } from '../io/saveKinds.ts';
import { KIND_INFO, MAIN_KINDS, MORE_KINDS, splitName } from '../io/saveKinds.ts';
import { useAppState } from '../state/storeContext.ts';
import { Choice, Slider, TOO_LARGE, wholeNumber } from './controls.tsx';
import { FitUnder, PdfExportSize, usePdfSizer, usePictureSize } from './ExportSize.tsx';
import { Modal } from './Modal.tsx';
import { PageOptions } from './PageOptions.tsx';

const SCALES = [0.25, 0.5, 1, 2, 3, 4] as const;
/** The longer side of the small picture on the page of a PDF. */
const THUMBNAIL = 320;

function lookAt(picture: Bitmap): { hasClear: boolean; thumbnail: HTMLCanvasElement | null } {
  const small = scaledSize(
    picture,
    Math.min(1, THUMBNAIL / Math.max(picture.width, picture.height)),
  );
  const thumbnail = scaled(picture, small, 'smooth');
  return {
    hasClear: !picture.isOpaque(picture.bounds),
    thumbnail: thumbnail && pictureCanvas(thumbnail),
  };
}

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
  /** The side whose pixels were typed, for as long as nothing else sets the scale. */
  const [typedSide, setTypedSide] = useState<{ name: 'width' | 'height'; text: string } | null>(
    null,
  );
  const [quality, setQuality] = useState(90);
  const { source } = editor.files;
  // A page that came out of a PDF goes back as it was, unless it is told otherwise.
  const [pageChoice, setPageChoice] = useState(() => (source ? SAME_PAGE : lastPage()));
  const [isSideways, setSideways] = useState(size.width > size.height);
  // The dialog has the keyboard and the pointer: the picture does not change under it.
  const [rendered] = useState(() => editor.store.engine.renderedCanvas());
  const [{ hasClear, thumbnail }] = useState(() => lookAt(rendered));
  const [compression, setCompression] = useState<PdfCompression>(STRAIGHT);
  const background = useAppState((state) => state.colours.background);
  // What the encoder fills with is never see-through itself.
  const fill = colourToHex({ ...background, alpha: 1 });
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
  const typedPixels = typedSide ? wholeNumber(typedSide.text) : 1;
  const pixelsPerPoint = source?.renderScale ?? PDF_RENDER_SCALE;
  const { size: paperSize } = pageChoice;
  const paper = useMemo(
    () =>
      pageChoice.size === 'same'
        ? null
        : paperOf({ ...pageChoice, size: pageChoice.size }, isSideways, pixelsPerPoint),
    [pageChoice, isSideways, pixelsPerPoint],
  );
  const isPageWrong = kind === 'pdf' && paperSize !== 'same' && !paper;
  const cannotSave = isTooLarge || typedPixels === 0 || isPageWrong;
  const fileScale = format ? scale : 1;
  // What the file is written from, so that the sizes shown are the file's own.
  const sized = useMemo(
    () => (isTooLarge ? null : scaledPicture(rendered, fileScale)),
    [rendered, fileScale, isTooLarge],
  );
  const pdfInput = useMemo(
    () =>
      kind === 'pdf' && sized && !isPageWrong
        ? editor.files.pdfInput(sized, paper ?? undefined, fileScale)
        : null,
    [kind, sized, isPageWrong, paper, fileScale, editor],
  );
  const pdfSizer = usePdfSizer(pdfInput);
  const sizedKind = kind === 'png' || kind === 'jpeg' || kind === 'webp' ? kind : null;
  const pictureSize = usePictureSize(
    sizedKind && sized,
    sizedKind,
    background,
    sizedKind === 'png' ? 1 : quality / 100,
  );
  // More pixels make a page that came out of a PDF sharper, and a new one larger.
  const pageScale = (source ? 1 : scale) / pixelsPerPoint;
  const pixelField = (name: 'width' | 'height', label: string) => (
    <label>
      {label}
      <input
        type="text"
        inputMode="numeric"
        aria-label={`${label} in pixels`}
        aria-invalid={typedSide?.name === name && typedPixels === 0}
        maxLength={5}
        value={typedSide?.name === name ? typedSide.text : name === 'width' ? width : height}
        onChange={(event) => {
          const text = event.target.value;
          const pixels = wholeNumber(text);
          setTypedSide({ name, text });
          if (pixels > 0) setScale(pixels / size[name]);
        }}
      />
    </label>
  );
  const lineOf = (one: SaveKind): string => {
    const { line, clearLine } = KIND_INFO[one];
    const shown = hasClear ? clearLine : line;
    if (one === 'project') return page ? 'Every page, text editable, opens only here' : shown;
    if (one !== 'pdf') return page ? `Page ${page.index + 1} of ${page.count} only` : shown;
    if (source) {
      return page
        ? 'Every page: the ones not drawn on stay as they were'
        : 'Puts the page back into the file';
    }
    return page ? 'Every page, one after the other' : shown;
  };
  const kinds = [
    ...MAIN_KINDS.filter(isOffered),
    ...MORE_KINDS.filter((one) => one === kind || (showsMore && isOffered(one))),
  ];

  return (
    <Modal title="Save" className="save" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (cannotSave) return;
          onClose();
          if (kind === 'pdf' && !source) rememberPage(pageChoice);
          void editor.actions.files.save({
            kind,
            name: typed,
            scale: format ? scale : 1,
            quality: quality / 100,
            paper: (kind === 'pdf' && paper) || undefined,
            ...(kind === 'pdf' ? { compression } : {}),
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
        {hasClear && format && !format.supportsAlpha && (
          <p className="filled" role="status">
            <span className="swatch" aria-hidden="true">
              <span className="swatch-face">
                <span style={{ background: `#${fill}` }} />
              </span>
            </span>
            <span>
              {`The clear parts will be filled with Color 2 (${colourWords(fill)}). `}
              Picture (PNG) keeps them clear.
            </span>
          </p>
        )}
        {kind === 'pdf' && (
          <PageOptions
            choice={pageChoice}
            isSideways={isSideways}
            paper={paper}
            own={{ width: size.width * pageScale, height: size.height * pageScale }}
            isOpened={source !== null}
            picture={size}
            thumbnail={thumbnail}
            onChange={setPageChoice}
            onTurn={setSideways}
          />
        )}
        {kind === 'pdf' && page && (
          <p className="hint">
            {`Page and Scale apply to page ${page.index + 1}, the one shown. The other pages keep their own size.`}
          </p>
        )}
        {kind === 'pdf' && sized && (
          <PdfExportSize
            sizer={pdfSizer}
            original={sized}
            choice={compression}
            onChange={setCompression}
          />
        )}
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
                {format.supportsQuality && pictureSize.sizer && (
                  <FitUnder
                    disabled={false}
                    onFit={async (target) => {
                      const sizer = pictureSize.sizer!;
                      const steps = Array.from({ length: 19 }, (_, i) => 100 - 5 * i);
                      const fit = await fitUnder(target, steps, (q) => sizer.sizeFor(q / 100));
                      const { choice, size } = fit.found ?? fit.smallest;
                      setQuality(choice);
                      return fit.found
                        ? `Quality ${choice}%: ${sizeInWords(size)}.`
                        : `It cannot get under ${sizeInWords(target)}. The smallest is ${sizeInWords(size)}, at ${choice}%.`;
                    }}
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
                    setTypedSide(null);
                  }}
                />
                {kind !== 'pdf' && kind !== 'ico' && (
                  <div className="numbers">
                    {pixelField('width', 'Width')}
                    <span aria-hidden="true">×</span>
                    {pixelField('height', 'Height')}
                    <span>px</span>
                  </div>
                )}
              </>
            )}
          </div>
        )}
        {isTooLarge && (
          <p className="problem" role="alert">
            {TOO_LARGE}
          </p>
        )}
        <footer>
          <span className="hint">
            {kind === 'ico' ? `${side} × ${side}` : `${width} × ${height}`} px
            {pictureSize.text && <span className="size-number"> · {pictureSize.text}</span>}
          </span>
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="button primary"
            data-first={!hasKeys}
            disabled={cannotSave}
          >
            Save
          </button>
        </footer>
      </form>
    </Modal>
  );
}

const colourWords = (hex: string): string => {
  const name = { FFFFFF: 'white', '000000': 'black' }[hex.toUpperCase()];
  return name ?? `#${hex}`;
};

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
