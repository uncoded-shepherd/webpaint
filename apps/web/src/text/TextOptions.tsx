import type { TextAlignment, TextStyle } from '@app/engine';
import { COLOUR_BLACK, COLOUR_WHITE, coloursEqual } from '@app/engine';
import type { ReactNode } from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { Choice, Slider } from '../chrome/controls.tsx';
import { useEditor } from '../editor.ts';
import { useAppState, useStore } from '../state/storeContext.ts';
import { BUNDLED_FONTS, SYSTEM_FONTS } from './fonts.ts';

const SMALLEST = 8;
const LARGEST = 200;

const ALIGNMENTS = [
  { value: 'left', label: 'Left', icon: 'alignLeft' },
  { value: 'centre', label: 'Center', icon: 'alignCentre' },
  { value: 'right', label: 'Right', icon: 'alignRight' },
] as const satisfies readonly { value: TextAlignment; label: string; icon: string }[];

type Outline = 'none' | 'white' | 'black' | 'other';
const OUTLINES = [
  { value: 'none', label: 'None' },
  { value: 'white', label: 'White' },
  { value: 'black', label: 'Black' },
] as const;

function outlineOf({ haloColour, haloWidth }: TextStyle): Outline {
  if (!haloColour || haloWidth === 0) return 'none';
  if (coloursEqual(haloColour, COLOUR_WHITE)) return 'white';
  return coloursEqual(haloColour, COLOUR_BLACK) ? 'black' : 'other';
}

function withOutline(style: TextStyle, outline: Outline): TextStyle {
  const plain: { -readonly [K in keyof TextStyle]: TextStyle[K] } = { ...style };
  delete plain.haloColour;
  if (outline === 'none') return plain;
  return {
    ...plain,
    haloColour: outline === 'black' ? COLOUR_BLACK : COLOUR_WHITE,
    haloWidth: style.haloWidth || 0.08,
  };
}

/** What the text tool can be told. With a box open it applies to what is selected in it. */
export function TextOptions() {
  const store = useStore();
  const style = useAppState((state) => state.settings.textStyle);
  const { text } = useEditor();
  useEffect(() => {
    void text.fonts.loadAll();
  }, [text]);

  const update = (patch: Partial<TextStyle>): void => {
    store.updateSettings({ textStyle: { ...style, ...patch } });
  };
  return (
    <>
      <FontChoice
        name={style.fontName}
        onChange={(fontName) => {
          update({ fontName });
        }}
      />
      <Slider
        label="Size"
        value={style.pointSize}
        min={SMALLEST}
        // A large picture starts with letters past the usual end.
        max={Math.max(LARGEST, style.pointSize)}
        show={() => `${Math.round(style.pointSize * 10) / 10} px`}
        onChange={(pointSize) => {
          update({ pointSize });
        }}
      />
      <div className="button-row" role="group" aria-label="Style">
        <StyleButton
          label="Bold"
          isOn={style.isBold}
          onClick={() => {
            update({ isBold: !style.isBold });
          }}
        >
          <b>B</b>
        </StyleButton>
        <StyleButton
          label="Italic"
          isOn={style.isItalic}
          onClick={() => {
            update({ isItalic: !style.isItalic });
          }}
        >
          <i>I</i>
        </StyleButton>
        <StyleButton
          label="Underline"
          isOn={style.isUnderlined}
          onClick={() => {
            update({ isUnderlined: !style.isUnderlined });
          }}
        >
          <u>U</u>
        </StyleButton>
      </div>
      <Choice
        label="Alignment"
        value={style.alignment}
        options={ALIGNMENTS}
        onChange={(alignment) => {
          update({ alignment });
        }}
      />
      <Choice<Outline>
        label="Outline"
        value={outlineOf(style)}
        isWide
        options={OUTLINES}
        onChange={(outline) => {
          store.updateSettings({ textStyle: withOutline(style, outline) });
        }}
      />
      <p className="hint">Drag a box, or click, and type. Letters are in Color 1.</p>
    </>
  );
}

function StyleButton({
  label,
  isOn,
  onClick,
  children,
}: {
  readonly label: string;
  readonly isOn: boolean;
  onClick(): void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={label}
      title={label}
      aria-pressed={isOn}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function FontChoice({ name, onChange }: { readonly name: string; onChange(name: string): void }) {
  const id = useId();
  const { text, view } = useEditor();
  const [installed, setInstalled] = useState(text.fonts.installed);
  const [isRefused, setRefused] = useState(false);
  const byPointer = useRef(false);
  const included = Object.keys(BUNDLED_FONTS);
  const system = Object.keys(SYSTEM_FONTS);
  const isListed = [included, system, installed].some((names) => names.includes(name));

  const ask = async (): Promise<void> => {
    const isAllowed = await text.fonts.findInstalled();
    setRefused(!isAllowed);
    setInstalled(text.fonts.installed);
  };
  return (
    <>
      <div className="field">
        <label className="field-head" htmlFor={id}>
          Font
        </label>
        <select
          id={id}
          className="font-choice"
          value={name}
          onPointerDown={() => {
            byPointer.current = true;
          }}
          onKeyDown={() => {
            byPointer.current = false;
          }}
          onChange={(event) => {
            onChange(event.target.value);
            // Picked with the mouse, the next letter typed is for the picture again.
            if (byPointer.current) view.focus();
          }}
        >
          {/* A document may name a font that is not on this computer. */}
          {!isListed && <option value={name}>{name}</option>}
          <FontGroup label="Included" names={included} />
          <FontGroup label="System" names={system} />
          {installed.length > 0 && <FontGroup label="On this computer" names={installed} />}
        </select>
      </div>
      {window.queryLocalFonts && installed.length === 0 && (
        <button type="button" className="button" onClick={() => void ask()}>
          Show fonts on this computer
        </button>
      )}
      {isRefused && <p className="hint">The browser did not allow it.</p>}
    </>
  );
}

function FontGroup({
  label,
  names,
}: {
  readonly label: string;
  readonly names: readonly string[];
}) {
  return (
    <optgroup label={label}>
      {names.map((name) => (
        <option key={name} value={name}>
          {name}
        </option>
      ))}
    </optgroup>
  );
}
