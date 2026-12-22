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
}

/** One of a few, side by side. Radio buttons, drawn as one segmented strip. */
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
  return (
    <fieldset className="field">
      <legend className="field-head">{label}</legend>
      <div className={isWide ? 'choice choice-words' : 'choice'}>
        {options.map((option) => (
          <label key={option.value} className="choice-item" title={option.label}>
            <input
              type="radio"
              name={name}
              aria-label={option.label}
              checked={option.value === value}
              onChange={() => {
                onChange(option.value);
              }}
            />
            {option.icon ? <Icon name={option.icon} /> : <span>{option.label}</span>}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function Toggle({
  label,
  isOn,
  onChange,
}: {
  readonly label: string;
  readonly isOn: boolean;
  onChange(isOn: boolean): void;
}) {
  return (
    <label className="toggle">
      <input
        type="checkbox"
        checked={isOn}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
      <span>{label}</span>
    </label>
  );
}
