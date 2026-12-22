import type { ReactNode } from 'react';
import { useId } from 'react';
import type { IconName } from './icons.tsx';
import { Icon } from './icons.tsx';

// The few controls everything else is made of. Native inputs underneath, so that
// keys, focus and screen readers work as they do everywhere.

export function IconButton({
  icon,
  label,
  hint,
  isPressed,
  isDisabled = false,
  className = '',
  onClick,
}: {
  readonly icon: IconName;
  readonly label: string;
  /** Added to the tooltip: the shortcut, or a line of help. */
  readonly hint?: string | undefined;
  readonly isPressed?: boolean;
  readonly isDisabled?: boolean;
  readonly className?: string;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      className={`icon-button ${className}`}
      aria-label={label}
      title={hint ? `${label} (${hint})` : label}
      aria-pressed={isPressed}
      disabled={isDisabled}
      onClick={onClick}
    >
      <Icon name={icon} />
    </button>
  );
}

export function Field({
  label,
  value,
  children,
}: {
  readonly label: string;
  readonly value?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="field">
      <div className="field-head">
        <span>{label}</span>
        {value !== undefined && <span className="field-value">{value}</span>}
      </div>
      {children}
    </div>
  );
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  show = String,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  show?(value: number): string;
  onChange(value: number): void;
}) {
  const id = useId();
  return (
    <div className="field">
      <div className="field-head">
        <label htmlFor={id}>{label}</label>
        <output className="field-value" htmlFor={id}>
          {show(value)}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={Math.min(max, Math.max(min, value))}
        aria-valuetext={show(value)}
        onChange={(event) => {
          onChange(event.target.valueAsNumber);
        }}
      />
    </div>
  );
}

export interface Option<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly icon?: IconName;
  /** One short word below the icon, where an icon alone is easy to miss. */
  readonly word?: string;
}

/** A name that begins with the word on the button, for who says it to click it. */
const spokenName = ({ label, word }: Option<string>): string =>
  !word || label.toLowerCase().includes(word.toLowerCase())
    ? label
    : `${word} (${label.toLowerCase()})`;

/**
 * One of a few, side by side. Radio buttons, drawn as one segmented strip. Icons
 * do not say what they are, so the name of the chosen one stands beside the label.
 * That names it for the keyboard too, where the one with the focus is the chosen one.
 */
export function Choice<T extends string>({
  label,
  value,
  options,
  isWide = false,
  onChange,
}: {
  readonly label: string;
  readonly value: T;
  readonly options: readonly Option<T>[];
  /** Words need their own width; icons share a grid. */
  readonly isWide?: boolean;
  onChange(value: T): void;
}) {
  const name = useId();
  const chosen = options.find((option) => option.value === value);
  return (
    <fieldset className="field">
      <legend className="field-head">
        {label}
        {chosen?.icon && (
          // The radio button says it already to a screen reader.
          <span className="field-value" aria-hidden="true">
            {chosen.label}
          </span>
        )}
      </legend>
      <div className={isWide ? 'choice choice-words' : 'choice'}>
        {options.map((option) => (
          <label key={option.value} className="choice-item" title={option.label}>
            <input
              type="radio"
              name={name}
              aria-label={spokenName(option)}
              checked={option.value === value}
              onChange={() => {
                onChange(option.value);
              }}
            />
            {option.icon ? <Icon name={option.icon} /> : <span>{option.label}</span>}
            {option.word && <span className="choice-word">{option.word}</span>}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export const TOO_LARGE = 'Too large. A picture has about 33 million pixels at most.';
/** 0 for anything that is not a number of pixels. */
export const wholeNumber = (text: string): number =>
  /^\d{1,5}$/.test(text.trim()) ? Number(text) : 0;

/** A side of the picture, typed. */
export function PixelField({
  label,
  value,
  isFirst,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  /** Has the keyboard when the dialog opens. */
  readonly isFirst?: boolean;
  onChange(value: string): void;
}) {
  return (
    <label>
      {label}
      <input
        type="text"
        inputMode="numeric"
        value={value}
        data-first={isFirst}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </label>
  );
}

export function Toggle({
  label,
  isOn,
  describedBy,
  onChange,
}: {
  readonly label: string;
  readonly isOn: boolean;
  /** The id of the line that says what it means. */
  readonly describedBy?: string;
  onChange(isOn: boolean): void;
}) {
  return (
    <label className="toggle">
      <input
        type="checkbox"
        aria-describedby={describedBy}
        checked={isOn}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
      <span>{label}</span>
    </label>
  );
}
