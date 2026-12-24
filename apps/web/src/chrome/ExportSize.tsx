import type { ExportFormat, PdfColour, PdfCompression, PictureCoding } from '@app/codecs';
import {
  FIT_LADDER,
  MEGABYTE,
  PDF_COLOURS,
  PDF_DPIS,
  PICTURE_CODINGS,
  STRAIGHT,
  fitUnder,
  isStraight,
  normalised,
  sizeInWords,
} from '@app/codecs';
import type { Bitmap, PaintColour } from '@app/engine';
import type { PointerEvent } from 'react';
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { PdfInput, SizeOf, Sizer } from '../io/exportSize.ts';
import { pdfSizer, pictureSizer } from '../io/exportSize.ts';
import { pictureCanvas } from '../io/files.ts';

// The Save dialog's "Export size": what the PDF comes to as it is, and smaller, each
// size written for real in a worker before anything is saved.

const CODING_WORDS: Readonly<Record<PictureCoding, readonly [string, string]>> = {
  lossless: ['Lossless', 'Every pixel kept. Largest for photos'],
  best: ['Best', 'Text stays sharp, photos look the same'],
  good: ['Good', 'Text stays sharp, photos lose a little'],
  small: ['Small', 'Text a little soft, photos get softer'],
  smallest: ['Smallest', 'Text soft, photos blotchy'],
};
const DPI_WORDS: Readonly<Record<number, string>> = {
  200: 'Fine print stays sharp',
  150: 'Text stays clear',
  100: 'Small print gets hard to read',
};
const COLOUR_WORDS: Readonly<Record<PdfColour, readonly [string, string]>> = {
  colour: ['Color', 'As it is'],
  gray: ['Gray', 'No color, all else stays'],
  bw: ['Black and white', 'Smallest for forms and signatures. Photos and pale colors are lost'],
};

export const choiceWords = ({ pictures, dpi, colour }: PdfCompression): string => {
  const parts = [
    colour === 'bw' ? null : `${CODING_WORDS[pictures][0]} pictures`,
    dpi === null ? null : `${dpi} dpi`,
    COLOUR_WORDS[colour][0].toLowerCase(),
  ];
  return parts.filter(Boolean).join(', ');
};

const sizeText = (size: SizeOf | null): string =>
  !size || size.state === 'working'
    ? 'Working…'
    : size.state === 'failed'
      ? 'Cannot'
      : sizeInWords(size.size);

function useSizer<C>(sizer: Sizer<C> | null): number {
  return useSyncExternalStore(sizer?.subscribe ?? noSubscribe, sizer?.getVersion ?? noVersion);
}
const noSubscribe = (): (() => void) => () => undefined;
const noVersion = (): number => 0;

/** The sizer for these arguments. Its worker ends with them, and with the dialog. */
export function usePdfSizer(input: PdfInput | null): ReturnType<typeof pdfSizer> | null {
  const sizer = useMemo(() => (input ? pdfSizer(input) : null), [input]);
  useEffect(
    () => () => {
      sizer?.stop();
    },
    [sizer],
  );
  return sizer;
}

/** The real size of a picture file at this quality, and its sizer for "Fit under a size". */
export function usePictureSize(
  image: Bitmap | null,
  kind: Exclude<ExportFormat, 'pdf'> | null,
  matte: PaintColour,
  quality: number,
): { sizer: Sizer<number> | null; text: string | null } {
  const sizer = useMemo(
    () => (image && kind ? pictureSizer(image, kind, matte) : null),
    [image, kind, matte],
  );
  useEffect(
    () => () => {
      sizer?.stop();
    },
    [sizer],
  );
  useSizer(sizer);
  useEffect(() => {
    if (!sizer) return;
    // A slider sends a value for each step it passes; only where it stops is written.
    const timer = setTimeout(() => {
      sizer.want([quality]);
    }, 150);
    return () => {
      clearTimeout(timer);
    };
  }, [sizer, quality]);
  if (!sizer) return { sizer: null, text: null };
  return { sizer, text: sizeText(sizer.sizeOf(quality)) };
}

export function PdfExportSize({
  sizer,
  original,
  choice,
  onChange,
}: {
  readonly sizer: ReturnType<typeof pdfSizer> | null;
  /** The picture of the page as it goes into the file, for the preview. */
  readonly original: Bitmap;
  readonly choice: PdfCompression;
  onChange(choice: PdfCompression): void;
}) {
  const [isOpen, setOpen] = useState(false);
  const id = useId();
  useSizer(sizer);
  const highest = sizer?.highestDpi() ?? Infinity;
  const change = (next: PdfCompression): void => {
    onChange(normalised(next, highest));
  };
  const isKnown = Number.isFinite(highest);
  const dpis = PDF_DPIS.filter((dpi) => dpi < highest - 0.5);
  const variants = useMemo(() => {
    const pictures = PICTURE_CODINGS.map((pictures) => ({ ...choice, pictures }));
    const dpiChoices = [null, ...PDF_DPIS].map((dpi) => ({ ...choice, dpi }));
    const colours = PDF_COLOURS.map((colour) => ({ ...choice, colour }));
    return { pictures, dpiChoices, colours };
  }, [choice]);

  // As it is first, for the line on the fold; then the chosen one with its picture;
  // then each one-step change of it, for the numbers beside the choices.
  useEffect(() => {
    if (!sizer) return;
    if (!isKnown) {
      sizer.want([STRAIGHT], isStraight(choice) && isOpen);
      return;
    }
    const around = isOpen
      ? [
          ...variants.pictures.filter(() => choice.colour !== 'bw'),
          ...variants.dpiChoices,
          ...variants.colours,
        ]
      : [];
    sizer.want([choice, STRAIGHT, ...around], isOpen);
  }, [sizer, isKnown, choice, isOpen, variants]);

  const straight = sizer?.sizeOf(STRAIGHT) ?? null;
  const chosen = sizer?.sizeOf(choice) ?? null;
  const details = sizer?.detailsOf(choice) ?? null;
  const progress = sizer?.progress();
  const foldLine = isStraight(choice)
    ? `${sizeText(straight)} as it is`
    : `${sizeText(chosen)}, ${choiceWords(choice)}`;

  const row = <T,>(
    group: string,
    value: T,
    isChosen: boolean,
    label: string,
    line: string,
    size: SizeOf | null,
    change: () => void,
    isOff = false,
  ) => (
    <label key={`${group}${String(value)}`} className="size-choice">
      <input
        type="radio"
        name={id + group}
        checked={isChosen}
        disabled={isOff}
        aria-describedby={`${id}${group}${String(value)}`}
        onChange={change}
      />
      <span>
        <strong>{label}</strong>
        <span id={`${id}${group}${String(value)}`}>{line}</span>
      </span>
      <span className="size-number">{isOff ? '' : sizeText(size)}</span>
    </label>
  );

  return (
    <div className="export-size">
      <button
        type="button"
        className="dialog-fold"
        aria-expanded={isOpen}
        onClick={() => {
          setOpen(!isOpen);
        }}
      >
        Export size
        <span className="fold-line">{foldLine}</span>
      </button>
      {isOpen && (
        <>
          <p className="size-straight">
            As it is: <strong>{sizeText(straight)}</strong>
          </p>
          <fieldset className="size-group" disabled={!isKnown}>
            <legend className="field-head">Pictures</legend>
            {choice.colour === 'bw' ? (
              <p className="hint">Black and white is always lossless.</p>
            ) : (
              variants.pictures.map((one) =>
                row(
                  'pictures',
                  one.pictures,
                  one.pictures === choice.pictures,
                  CODING_WORDS[one.pictures][0],
                  CODING_WORDS[one.pictures][1],
                  sizer?.sizeOf(one) ?? null,
                  () => {
                    change(one);
                  },
                ),
              )
            )}
          </fieldset>
          <fieldset className="size-group" disabled={!isKnown}>
            <legend className="field-head">Resolution</legend>
            {variants.dpiChoices.map((one) =>
              row(
                'dpi',
                one.dpi ?? 'keep',
                one.dpi === choice.dpi,
                one.dpi === null
                  ? `Keep${isKnown ? ` (${Math.round(highest)} dpi)` : ''}`
                  : `${one.dpi} dpi`,
                one.dpi === null
                  ? 'Every dot kept'
                  : dpis.includes(one.dpi)
                    ? DPI_WORDS[one.dpi]!
                    : 'The pictures are not this sharp',
                sizer?.sizeOf(one) ?? null,
                () => {
                  change(one);
                },
                one.dpi !== null && !dpis.includes(one.dpi),
              ),
            )}
          </fieldset>
          <fieldset className="size-group" disabled={!isKnown}>
            <legend className="field-head">Color</legend>
            {variants.colours.map((one) =>
              row(
                'colour',
                one.colour,
                one.colour === choice.colour,
                COLOUR_WORDS[one.colour][0],
                COLOUR_WORDS[one.colour][1],
                sizer?.sizeOf(one) ?? null,
                () => {
                  change(one);
                },
              ),
            )}
          </fieldset>
          <p
            className="size-result"
            role="status"
            data-bytes={chosen?.state === 'done' ? chosen.size : undefined}
            title={
              chosen?.state === 'done' ? `${chosen.size.toLocaleString('en-US')} bytes` : undefined
            }
          >
            {chosen?.state === 'failed'
              ? `This cannot be worked out on this device. ${chosen.message}`
              : `Saves as ${sizeText(chosen)}`}
            {progress && progress.total > 1 && chosen?.state === 'working'
              ? ` (page ${Math.min(progress.done + 1, progress.total)} of ${progress.total})`
              : ''}
          </p>
          {details && details.leftAsIs ? (
            <p className="hint">
              {details.leftAsIs === 1
                ? '1 picture on another page is of a kind that is left as it is.'
                : `${details.leftAsIs} pictures on other pages are of a kind that is left as they are.`}
            </p>
          ) : null}
          <FitUnder
            disabled={!sizer || !isKnown}
            onFit={async (target) => {
              if (!sizer) return '';
              const fit = await fitUnder(target, FIT_LADDER, (step) => sizer.sizeFor(step));
              if (fit.found) {
                change(fit.found.choice);
                return `Chose ${choiceWords(fit.found.choice)}: ${sizeInWords(fit.found.size)}.`;
              }
              change(fit.smallest.choice);
              return `It cannot get under ${sizeInWords(target)}. The smallest is ${sizeInWords(fit.smallest.size)}, with ${choiceWords(fit.smallest.choice)}.`;
            }}
          />
          <Preview original={original} shown={sizer?.previewOf(choice) ?? null} />
        </>
      )}
    </div>
  );
}

const TARGETS = [1, 2, 5, 10] as const;

/** "Fit under a size": a few usual limits, or a number of MB. */
export function FitUnder({
  disabled,
  onFit,
}: {
  readonly disabled: boolean;
  onFit(target: number): Promise<string>;
}) {
  const [typed, setTyped] = useState('');
  const [said, setSaid] = useState('');
  const [isFitting, setFitting] = useState(false);
  const run = useRef(0);
  useEffect(
    () => () => {
      run.current++;
    },
    [],
  );
  const typedTarget = Number(typed.replace(',', '.'));
  const isTypedGood = typed.trim() !== '' && Number.isFinite(typedTarget) && typedTarget > 0;
  const fit = (megabytes: number): void => {
    const mine = ++run.current;
    setFitting(true);
    setSaid('Trying the choices…');
    onFit(Math.floor(megabytes * MEGABYTE)).then(
      (words) => {
        if (run.current !== mine) return;
        setSaid(words);
        setFitting(false);
      },
      (error: unknown) => {
        if (run.current !== mine) return;
        setSaid(error instanceof Error ? error.message : 'That did not work.');
        setFitting(false);
      },
    );
  };
  return (
    <fieldset className="fit-under" disabled={disabled || isFitting}>
      <legend className="field-head">Fit under a size</legend>
      <div className="fit-row">
        {TARGETS.map((mb) => (
          <button
            key={mb}
            type="button"
            className="button"
            onClick={() => {
              fit(mb);
            }}
          >
            {mb} MB
          </button>
        ))}
        <label className="fit-typed">
          <input
            type="text"
            inputMode="decimal"
            aria-label="Size in MB"
            placeholder="MB"
            maxLength={6}
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
            }}
            onKeyDown={(event) => {
              // Enter here fits, it does not save.
              if (event.key !== 'Enter') return;
              event.preventDefault();
              if (isTypedGood) fit(typedTarget);
            }}
          />
        </label>
        <button
          type="button"
          className="button"
          disabled={!isTypedGood}
          onClick={() => {
            fit(typedTarget);
          }}
        >
          Fit
        </button>
      </div>
      <p className="hint" role="status">
        {said}
      </p>
    </fieldset>
  );
}

const VIEW = { width: 168, height: 120 } as const;

/** Where on the page there is most to see: the signature or the writing, as a rule. */
function busiestPart(picture: Bitmap): { x: number; y: number } {
  const { width, height } = picture;
  let best = { x: width / 2, y: height / 2, ink: -1 };
  for (let top = 0; top < height; top += VIEW.height / 2) {
    for (let left = 0; left < width; left += VIEW.width / 2) {
      let ink = 0;
      for (let y = top; y < Math.min(height, top + VIEW.height); y += 3) {
        for (let x = left; x < Math.min(width, left + VIEW.width); x += 3) {
          const pixel = picture.pixelAt(x, y) ?? 0;
          const light = (pixel & 255) + ((pixel >>> 8) & 255) + ((pixel >>> 16) & 255);
          if (light < 384) ink++;
        }
      }
      if (ink > best.ink) best = { x: left + VIEW.width / 2, y: top + VIEW.height / 2, ink };
    }
  }
  return { x: best.x, y: best.y };
}

/**
 * The page as it is and as it will be saved, side by side at 100%: one pixel of the page
 * is one pixel of the screen. Drag either, or use the arrow keys, to see another part.
 */
function Preview({
  original,
  shown,
}: {
  readonly original: Bitmap;
  readonly shown: Bitmap | null;
}) {
  const left = useRef<HTMLCanvasElement>(null);
  const right = useRef<HTMLCanvasElement>(null);
  const [centre, setCentre] = useState(() => busiestPart(original));
  const from = useMemo(() => pictureCanvas(original), [original]);
  const to = useMemo(() => (shown ? pictureCanvas(shown) : null), [shown]);
  const drag = useRef<{ x: number; y: number } | null>(null);

  const clamp = (x: number, y: number) => ({
    x: Math.min(
      Math.max(x, VIEW.width / 2),
      Math.max(VIEW.width / 2, original.width - VIEW.width / 2),
    ),
    y: Math.min(
      Math.max(y, VIEW.height / 2),
      Math.max(VIEW.height / 2, original.height - VIEW.height / 2),
    ),
  });
  const { x, y } = clamp(centre.x, centre.y);

  useEffect(() => {
    const ratio = window.devicePixelRatio || 1;
    const sx = Math.round(x - VIEW.width / 2);
    const sy = Math.round(y - VIEW.height / 2);
    for (const [canvas, picture, factor] of [
      [left.current, from, 1],
      [right.current, to, shown ? shown.width / original.width : 1],
    ] as const) {
      if (!canvas) continue;
      canvas.width = Math.round(VIEW.width * ratio);
      canvas.height = Math.round(VIEW.height * ratio);
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      if (!picture) continue;
      // A reader smooths a picture that has fewer dots than the screen; the original
      // has as many, and is drawn dot for dot.
      context.imageSmoothingEnabled = factor !== 1;
      context.drawImage(
        picture,
        sx * factor,
        sy * factor,
        VIEW.width * factor,
        VIEW.height * factor,
        0,
        0,
        canvas.width,
        canvas.height,
      );
    }
  }, [x, y, from, to, shown, original]);

  const handlers = {
    onPointerDown: (event: PointerEvent<HTMLCanvasElement>) => {
      drag.current = { x: event.clientX, y: event.clientY };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event: PointerEvent<HTMLCanvasElement>) => {
      const last = drag.current;
      if (!last) return;
      drag.current = { x: event.clientX, y: event.clientY };
      setCentre(clamp(x - (event.clientX - last.x), y - (event.clientY - last.y)));
    },
    onPointerUp: () => {
      drag.current = null;
    },
    onPointerCancel: () => {
      drag.current = null;
    },
  };
  return (
    <div
      className="size-preview"
      role="group"
      aria-label="Preview at 100%"
      tabIndex={0}
      onKeyDown={(event) => {
        const steps: Record<string, readonly [number, number]> = {
          ArrowLeft: [-40, 0],
          ArrowRight: [40, 0],
          ArrowUp: [0, -40],
          ArrowDown: [0, 40],
        };
        const step = steps[event.key];
        if (!step) return;
        event.preventDefault();
        setCentre(clamp(x + step[0], y + step[1]));
      }}
    >
      <figure>
        <canvas ref={left} style={VIEW} aria-hidden="true" {...handlers} />
        <figcaption>Now</figcaption>
      </figure>
      <figure>
        <canvas ref={right} style={VIEW} aria-hidden="true" {...handlers} />
        <figcaption>{shown ? 'Saved' : 'Saved (working…)'}</figcaption>
      </figure>
      <p className="hint">Drag or use the arrow keys to see another part.</p>
    </div>
  );
}
