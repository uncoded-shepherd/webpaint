import type { Hsb, PaintColour, PointerButton } from '@app/engine';
import {
  COLOUR_CLEAR,
  colourForButton,
  colourFromHex,
  colourFromHsb,
  colourToHex,
  colourToHsb,
  coloursEqual,
  paintColour,
} from '@app/engine';
import type { KeyboardEvent, PointerEvent } from 'react';
import { useRef, useState } from 'react';
import { useEditor } from '../editor.ts';
import { useAppState } from '../state/storeContext.ts';
import { Choice, Field, IconButton, Slider } from './controls.tsx';
import { Swatch, SwatchButton, nameOf, setColour } from './ToolRail.tsx';

/** Chrome and Edge only, and in no type library. */
interface EyeDropperApi {
  new (): { open(): Promise<{ readonly sRGBHex: string }> };
}
const ScreenPicker = (window as { EyeDropper?: EyeDropperApi }).EyeDropper;

const clamp1 = (value: number): number => Math.min(1, Math.max(0, value));

/** Mix a color by hue, or type it. A panel, not a dialog: the canvas stays in use. */
export function ColourPicker({ picking }: { readonly picking: PointerButton }) {
  const editor = useEditor();
  const { store, dialogs } = editor;
  const colour = useAppState((state) => colourForButton(state.colours, picking));
  const recent = useAppState((state) => state.recentColours);
  // Gray has no hue and black no saturation, so the mix is kept beside the color
  // it gave. Another color from elsewhere replaces it.
  const [mix, setMix] = useState<{ hsb: Hsb; gave: PaintColour } | null>(null);
  const hsb = mix && coloursEqual(mix.gave, colour) ? mix.hsb : colourToHsb(colour);

  const set = (next: PaintColour): void => {
    setColour(editor, picking, next);
  };
  const setHsb = (patch: Partial<Hsb>): void => {
    const next = { ...hsb, ...patch };
    // A clear color has nothing to see. Mixing one means wanting to see it.
    const gave = colourFromHsb(
      next.hue,
      next.saturation,
      next.brightness,
      colour.alpha === 0 ? 1 : colour.alpha,
    );
    setMix({ hsb: next, gave });
    set(gave);
  };
  const remember = (): void => {
    store.rememberColour(picking);
  };

  return (
    <section className="picker" aria-label="Colors">
      <header>
        <h2>Colors</h2>
        <IconButton
          icon="close"
          label="Close colors"
          onClick={() => {
            dialogs.close();
          }}
        />
      </header>
      <Choice
        label="Change"
        value={picking}
        isWide
        options={[
          { value: 'primary', label: 'Color 1' },
          { value: 'secondary', label: 'Color 2' },
        ]}
        onChange={(value) => {
          dialogs.pickColour(value);
        }}
      />
      <MixField hsb={hsb} onChange={setHsb} onDone={remember} />
      <div className="hue" onPointerUp={remember} onKeyUp={remember}>
        <Slider
          label="Hue"
          value={Math.round(hsb.hue)}
          min={0}
          max={360}
          show={(degrees) => `${degrees}°`}
          onChange={(degrees) => {
            setHsb({ hue: degrees });
          }}
        />
      </div>
      <div onPointerUp={remember} onKeyUp={remember}>
        <Slider
          label="Opacity"
          value={Math.round(colour.alpha * 100)}
          min={0}
          max={100}
          show={(value) => `${value}%`}
          onChange={(value) => {
            const next = paintColour(colour.red, colour.green, colour.blue, value / 100);
            setMix({ hsb, gave: next });
            set(next);
          }}
        />
      </div>
      <div className="hex-row">
        <span className="swatch current" aria-hidden="true">
          <Swatch colour={colour} />
        </span>
        <HexField
          key={`${picking} ${colourToHex(colour)}`}
          colour={colour}
          onChange={(next) => {
            set(next);
            remember();
          }}
        />
        <button
          type="button"
          className="button"
          title="No color: erases and fills through to transparent"
          onClick={() => {
            set(COLOUR_CLEAR);
          }}
        >
          Clear
        </button>
      </div>
      {ScreenPicker && (
        <button
          type="button"
          className="button"
          onClick={() => {
            void new ScreenPicker().open().then(
              ({ sRGBHex }) => {
                const next = colourFromHex(sRGBHex);
                if (next) set(next);
                remember();
              },
              // Escape. Nothing was picked.
              () => undefined,
            );
          }}
        >
          Pick from screen
        </button>
      )}
      {recent.length > 0 && (
        <Field label="Recent">
          <div className="recent" role="group" aria-label="Recent colors">
            {recent.map((other) => (
              <SwatchButton
                key={nameOf(other)}
                colour={other}
                onPick={(button) => {
                  setColour(editor, button, other);
                }}
              />
            ))}
          </div>
        </Field>
      )}
    </section>
  );
}

function MixField({
  hsb,
  onChange,
  onDone,
}: {
  readonly hsb: Hsb;
  onChange(patch: Partial<Hsb>): void;
  onDone(): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const pick = (event: PointerEvent): void => {
    const box = ref.current!.getBoundingClientRect();
    onChange({
      saturation: clamp1((event.clientX - box.left) / box.width),
      brightness: clamp1(1 - (event.clientY - box.top) / box.height),
    });
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    const by = event.shiftKey ? 0.1 : 0.01;
    const { saturation, brightness } = hsb;
    const moves: Record<string, Partial<Hsb>> = {
      ArrowLeft: { saturation: clamp1(saturation - by) },
      ArrowRight: { saturation: clamp1(saturation + by) },
      ArrowUp: { brightness: clamp1(brightness + by) },
      ArrowDown: { brightness: clamp1(brightness - by) },
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    event.stopPropagation();
    onChange(move);
  };
  const saturation = Math.round(hsb.saturation * 100);
  const brightness = Math.round(hsb.brightness * 100);
  return (
    <div
      ref={ref}
      className="mix"
      role="slider"
      tabIndex={0}
      aria-label="Saturation and brightness"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={saturation}
      aria-valuetext={`Saturation ${saturation}%, brightness ${brightness}%`}
      style={{ backgroundColor: `hsl(${hsb.hue} 100% 50%)` }}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        pick(event);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) pick(event);
      }}
      onPointerUp={onDone}
      onKeyDown={onKeyDown}
      onKeyUp={onDone}
    >
      <span className="mix-mark" style={{ left: `${saturation}%`, top: `${100 - brightness}%` }} />
    </div>
  );
}

function HexField({
  colour,
  onChange,
}: {
  readonly colour: PaintColour;
  onChange(colour: PaintColour): void;
}) {
  const [text, setText] = useState(colourToHex(colour));
  const typed = colourFromHex(text);
  const apply = (): void => {
    if (typed && !coloursEqual(typed, colour)) onChange(typed);
  };
  return (
    <label className="hex">
      <span>Hex</span>
      <input
        type="text"
        value={text}
        spellCheck={false}
        autoComplete="off"
        maxLength={9}
        aria-invalid={typed === null}
        onChange={(event) => {
          setText(event.target.value);
        }}
        onBlur={apply}
        onKeyDown={(event) => {
          if (event.key === 'Enter') apply();
        }}
      />
    </label>
  );
}
