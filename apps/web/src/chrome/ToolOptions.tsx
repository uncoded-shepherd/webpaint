import type { BrushShape, SettingsPatch, ShapeKind, ToolKind, ToolSettings } from '@app/engine';
import {
  BRUSH_SHAPES,
  HIGHLIGHTER_INKS,
  PENCIL_SHAPES,
  SELECTION_KINDS,
  SELECTION_NAMES,
  SHAPE_KINDS,
  SHAPE_NAMES,
  SHAPE_STYLES,
  SHAPE_STYLE_NAMES,
  STROKE_DASHES,
  TOOL_INFO,
  USEFUL_TOLERANCE,
  coloursEqual,
  drawsOutline,
  isClosedShape,
  sizeKeyOf,
  sizeOf,
  sizeRange,
  sizeStops,
} from '@app/engine';
import { useId, useState } from 'react';
import { commandById } from '../commands/commands.ts';
import { useEditor } from '../editor.ts';
import { useAppState, useStore } from '../state/storeContext.ts';
import { TextOptions } from '../text/TextOptions.tsx';
import { Choice, Field, IconButton, Slider } from './controls.tsx';
import type { IconName } from './icons.tsx';
import { Icon } from './icons.tsx';
import { Swatch } from './ToolRail.tsx';

const percent = (value: number): string => `${Math.round(value * 100)}%`;
const pixels = (value: number): string => `${value} px`;

function useSettings(): [ToolSettings, (patch: SettingsPatch) => void] {
  const store = useStore();
  const settings = useAppState((state) => state.settings);
  return [settings, store.updateSettings];
}

/** What the armed tool can be told. Opens from its rail button. */
export function ToolOptions() {
  const tool = useAppState((state) => state.settings.tool);
  const isOpen = useAppState((state) => state.isOptionsOpen);
  return isOpen ? <Sheet key={tool} tool={tool} /> : null;
}

/**
 * Over the picture in a narrow window, and so folded there to the first control and
 * the hints until more is asked for. Next to it all of it shows.
 */
function Sheet({ tool }: { readonly tool: ToolKind }) {
  const store = useStore();
  const [isFolded, setFolded] = useState(true);
  const { displayName } = TOOL_INFO[tool];
  return (
    <section
      className="options"
      aria-label={`${displayName} options`}
      data-folded={isFolded || undefined}
    >
      <header>
        <h2>{displayName}</h2>
        <button
          type="button"
          className="fold"
          aria-expanded={!isFolded}
          onClick={() => {
            setFolded(!isFolded);
          }}
        >
          {isFolded ? 'More' : 'Less'}
        </button>
        <IconButton
          icon="close"
          label="Close options"
          onClick={() => {
            store.setOptionsOpen(false);
          }}
        />
      </header>
      <Panel tool={tool} />
    </section>
  );
}

function Panel({ tool }: { readonly tool: ToolKind }) {
  switch (tool) {
    case 'pencil':
      return <PencilOptions />;
    case 'brush':
      return <BrushOptions />;
    case 'spray':
      return <SprayOptions />;
    case 'highlighter':
      return <HighlighterOptions />;
    case 'eraser':
      return <EraserOptions />;
    case 'clone':
      return <CloneOptions />;
    case 'shape':
      return <ShapeOptions />;
    case 'badge':
      return <BadgeOptions />;
    case 'fill':
      return <FillOptions />;
    case 'eyedropper':
      return (
        <Hint>
          Click to load Color 1, or the right button for Color 2. Alt does it with any tool.
        </Hint>
      );
    case 'select':
      return <SelectOptions />;
    case 'pixelate':
      return <PixelateOptions />;
    case 'spotlight':
      return <SpotlightOptions />;
    case 'text':
      return <TextOptions />;
  }
}

function Hint({ children }: { readonly children: string }) {
  return <p className="hint">{children}</p>;
}

function Size({ label = 'Size' }: { readonly label?: string }) {
  const [settings, update] = useSettings();
  const { tool } = settings;
  const size = sizeOf(settings);
  const { min, max } = sizeRange(tool);
  const change = (value: number): void => {
    update({ [sizeKeyOf(tool)]: value });
  };
  return (
    <div className="size">
      <Slider label={label} value={size} min={min} max={max} show={pixels} onChange={change} />
      <div className="stops" role="group" aria-label={`${label} presets`}>
        {sizeStops(tool).map((stop) => (
          <button
            key={stop}
            type="button"
            className="stop"
            aria-label={pixels(stop)}
            title={pixels(stop)}
            aria-pressed={size === stop}
            onClick={() => {
              change(stop);
            }}
          >
            <span
              style={{ width: Math.min(18, stop * 0.6 + 2), height: Math.min(18, stop * 0.6 + 2) }}
            />
          </button>
        ))}
      </div>
    </div>
  );
}

/** Smooth or hard, one setting for everything it applies to, like the size. */
function Edges() {
  const [{ smoothEdges }, update] = useSettings();
  return (
    <Choice
      label="Edges"
      value={smoothEdges ? 'smooth' : 'pixels'}
      options={[
        { value: 'smooth', label: 'Smooth', icon: 'smooth' },
        { value: 'pixels', label: 'Hard pixels', icon: 'pixels' },
      ]}
      onChange={(value) => {
        update({ smoothEdges: value === 'smooth' });
      }}
    />
  );
}

const TIP_NAMES: Readonly<Record<BrushShape, string>> = {
  round: 'Round',
  square: 'Square',
  soft: 'Soft',
  slash: 'Calligraphy, leaning right',
  backslash: 'Calligraphy, leaning left',
};

function Tips<T extends BrushShape>({
  tips,
  value,
  onChange,
}: {
  readonly tips: readonly T[];
  readonly value: T;
  onChange(tip: T): void;
}) {
  return (
    <Choice
      label="Tip"
      value={value}
      options={tips.map((tip) => ({ value: tip, label: TIP_NAMES[tip], icon: tip }))}
      onChange={onChange}
    />
  );
}

function PencilOptions() {
  const [{ pencilSize, pencilShape }, update] = useSettings();
  return (
    <>
      <Size />
      <Tips
        tips={PENCIL_SHAPES}
        value={pencilShape}
        onChange={(tip) => {
          update({ pencilShape: tip });
        }}
      />
      <Hint>
        {pencilSize === 1
          ? 'Hard pixels. At 1 px every tip draws the same: pick a larger size to see it.'
          : 'Hard pixels, with no smoothing. The brush has soft edges.'}
      </Hint>
    </>
  );
}

function BrushOptions() {
  const [{ brushSize, brushShape }, update] = useSettings();
  const isSlanted = brushShape === 'slash' || brushShape === 'backslash';
  return (
    <>
      <Size />
      <Tips
        tips={BRUSH_SHAPES}
        value={brushShape}
        onChange={(tip) => {
          update({ brushShape: tip });
        }}
      />
      {brushShape !== 'soft' && <Edges />}
      {isSlanted && brushSize < 6 && (
        <Hint>A slanted tip shows from about 6 px: pick a larger size.</Hint>
      )}
    </>
  );
}

function SprayOptions() {
  const [{ sprayDensity }, update] = useSettings();
  return (
    <>
      <Size />
      <Slider
        label="Flow"
        value={sprayDensity}
        min={0.02}
        max={0.6}
        step={0.02}
        show={percent}
        onChange={(value) => {
          update({ sprayDensity: value });
        }}
      />
      <Hint>Hold still and it goes on spraying.</Hint>
    </>
  );
}

function HighlighterOptions() {
  const [{ highlighterColour, highlighterOpacity }, update] = useSettings();
  const foreground = useAppState((state) => state.colours.foreground);
  return (
    <>
      <Size />
      <Field label="Ink">
        <div className="inks" role="group" aria-label="Ink">
          {HIGHLIGHTER_INKS.map(({ name, colour }) => (
            <button
              key={name}
              type="button"
              className="swatch"
              aria-label={name}
              title={name}
              aria-pressed={highlighterColour !== null && coloursEqual(highlighterColour, colour)}
              onClick={() => {
                update({ highlighterColour: colour });
              }}
            >
              <Swatch colour={colour} />
            </button>
          ))}
          <button
            type="button"
            className="ink-current"
            title="Follow Color 1"
            aria-pressed={highlighterColour === null}
            onClick={() => {
              update({ highlighterColour: null });
            }}
          >
            <span className="swatch" aria-hidden="true">
              <Swatch colour={foreground} />
            </span>
            Color 1
          </button>
        </div>
      </Field>
      <Slider
        label="Strength"
        value={highlighterOpacity}
        min={0.1}
        max={0.8}
        step={0.02}
        show={percent}
        onChange={(value) => {
          update({ highlighterOpacity: value });
        }}
      />
      <Edges />
    </>
  );
}

function EraserOptions() {
  const isClear = useAppState((state) => state.colours.background.alpha === 0);
  return (
    <>
      <Size />
      <Edges />
      <Hint>{isClear ? 'Erases to transparent.' : 'Erases to Color 2.'}</Hint>
    </>
  );
}

function CloneOptions() {
  const [{ cloneMode, cloneOpacity, softenStrength, cloneSoftTip }, update] = useSettings();
  const hasSource = useAppState((state) => state.hasCloneSource);
  const isClone = cloneMode === 'clone';
  return (
    <>
      <Choice
        label="Mode"
        value={cloneMode}
        isWide
        options={[
          { value: 'clone', label: 'Clone' },
          { value: 'soften', label: 'Soften' },
        ]}
        onChange={(value) => {
          update({ cloneMode: value });
        }}
      />
      <Size />
      {isClone ? (
        <Slider
          label="Opacity"
          value={cloneOpacity}
          min={0.1}
          max={1}
          step={0.05}
          show={percent}
          onChange={(value) => {
            update({ cloneOpacity: value });
          }}
        />
      ) : (
        <Slider
          label="Strength"
          value={softenStrength}
          min={0.15}
          max={0.85}
          step={0.05}
          show={percent}
          onChange={(value) => {
            update({ softenStrength: value });
          }}
        />
      )}
      <Choice
        label="Edge"
        value={cloneSoftTip ? 'soft' : 'hard'}
        isWide
        options={[
          { value: 'soft', label: 'Soft' },
          { value: 'hard', label: 'Hard' },
        ]}
        onChange={(value) => {
          update({ cloneSoftTip: value === 'soft' });
        }}
      />
      {isClone && (
        <>
          <Hint>
            {hasSource
              ? 'Drag to paint from the source.'
              : 'Click the part to copy from. Then drag where it should go.'}
          </Hint>
          {hasSource && <ClearSource />}
        </>
      )}
    </>
  );
}

function ClearSource() {
  const { store, view } = useEditor();
  return (
    <button
      type="button"
      className="button"
      onClick={() => {
        store.engine.setCloneSource(null);
        store.noteVisualChange(null);
        view.refreshOverlay();
      }}
    >
      Pick a new source
    </button>
  );
}

const DASH_NAMES = { solid: 'Solid', dashed: 'Dashed', dotted: 'Dotted' } as const;
const hasCorners = (kind: ShapeKind): boolean => kind === 'roundedRectangle' || kind === 'callout';

function ShapeOptions() {
  const editor = useEditor();
  const [settings, update] = useSettings();
  const { shapeKind, shapeStyle, strokeDash, cornerRadius } = settings;
  const isClosed = isClosedShape(shapeKind);
  const hasLine = !isClosed || drawsOutline(shapeStyle);
  return (
    <>
      <fieldset className="field">
        <legend className="field-head">
          Shape <span className="field-value">{SHAPE_NAMES[shapeKind]}</span>
        </legend>
        <div className="choice shapes">
          {SHAPE_KINDS.map((kind) => (
            <label key={kind} className="choice-item" title={SHAPE_NAMES[kind]}>
              <input
                type="radio"
                name="shape"
                aria-label={SHAPE_NAMES[kind]}
                checked={kind === shapeKind}
                onChange={() => {
                  editor.run(commandById(`shape.${kind}`));
                }}
              />
              <Icon name={kind} />
            </label>
          ))}
        </div>
      </fieldset>
      {isClosed && (
        <Choice
          label="Style"
          value={shapeStyle}
          options={SHAPE_STYLES.map((value) => ({
            value,
            label: SHAPE_STYLE_NAMES[value],
            icon: value,
          }))}
          onChange={(value) => {
            update({ shapeStyle: value });
          }}
        />
      )}
      {hasLine && (
        <>
          <Size label="Line" />
          <Choice
            label="Line style"
            value={strokeDash}
            options={STROKE_DASHES.map((value) => ({
              value,
              label: DASH_NAMES[value],
              icon: value,
            }))}
            onChange={(value) => {
              update({ strokeDash: value });
            }}
          />
        </>
      )}
      {hasCorners(shapeKind) && (
        <Slider
          label="Corners"
          value={cornerRadius}
          min={0}
          max={48}
          show={pixels}
          onChange={(value) => {
            update({ cornerRadius: value });
          }}
        />
      )}
      <Edges />
      {shapeKind === 'curve' && <Hint>Drag the line, then drag again to bend it.</Hint>}
      {shapeKind === 'polygon' && (
        <Hint>Click each corner. Click the first one, or press Enter, to close it.</Hint>
      )}
    </>
  );
}

function BadgeOptions() {
  const store = useStore();
  const next = useAppState((state) => state.nextBadgeNumber);
  const set = (number: number): void => {
    store.engine.setNextBadgeNumber(number);
    store.noteVisualChange(null);
  };
  return (
    <>
      <Field label="Next number">
        <div className="stepper">
          <IconButton
            icon="minus"
            label="Lower number"
            isDisabled={next <= 1}
            onClick={() => {
              set(next - 1);
            }}
          />
          <output aria-label="Next number">{next}</output>
          <IconButton
            icon="plus"
            label="Higher number"
            isDisabled={next >= 99}
            onClick={() => {
              set(next + 1);
            }}
          />
          <IconButton
            icon="restart"
            label="Start again at 1"
            isDisabled={next === 1}
            onClick={() => {
              set(1);
            }}
          />
        </div>
      </Field>
      <Size />
    </>
  );
}

function Match({ value, onChange }: { readonly value: number; onChange(value: number): void }) {
  return (
    <Slider
      label="Match"
      value={value}
      min={0}
      max={USEFUL_TOLERANCE}
      show={(match) => (match === 0 ? 'Exact' : String(match))}
      onChange={onChange}
    />
  );
}

function FillOptions() {
  const [{ fillTolerance }, update] = useSettings();
  return (
    <>
      <Match
        value={fillTolerance}
        onChange={(value) => {
          update({ fillTolerance: value });
        }}
      />
      <Hint>Higher fills more colors that are close to the one you click.</Hint>
    </>
  );
}

const SELECTION_ICONS = {
  rectangle: 'marqueeRectangle',
  ellipse: 'marqueeEllipse',
  lasso: 'lasso',
  instantAlpha: 'instantAlpha',
} as const satisfies Record<string, IconName>;
/** Short enough to stand below the icons, all four in one row. */
const SELECTION_WORDS = {
  rectangle: 'Box',
  ellipse: 'Oval',
  lasso: 'Lasso',
  instantAlpha: 'Wand',
} as const;
const SELECTION_HINTS = {
  rectangle: 'Drag a box. Drag inside it to move what it holds.',
  ellipse: 'Drag an oval. Hold Shift for a circle.',
  lasso: 'Draw round an area. It closes by itself.',
  instantAlpha:
    'Click a color to select all of it that touches. Shift adds, Alt takes away. Then Make transparent.',
} as const;

function SelectOptions() {
  const editor = useEditor();
  const [{ selectionKind, selectionTolerance }, update] = useSettings();
  const hasSelection = useAppState((state) => state.hasSelection && !state.hasFloating);
  const isWand = selectionKind === 'instantAlpha';
  const reasonId = useId();
  return (
    <>
      <Choice
        label="Mode"
        value={selectionKind}
        options={SELECTION_KINDS.map((value) => ({
          value,
          label: SELECTION_NAMES[value],
          icon: SELECTION_ICONS[value],
          word: SELECTION_WORDS[value],
        }))}
        onChange={(value) => {
          update({ selectionKind: value });
        }}
      />
      {isWand && (
        <Match
          value={selectionTolerance}
          onChange={(value) => {
            update({ selectionTolerance: value });
          }}
        />
      )}
      <Hint>{SELECTION_HINTS[selectionKind]}</Hint>
      {/* What the wand is for, so in its panel from the start, on a phone too. */}
      {(hasSelection || isWand) && (
        <div className={isWand ? 'button-row unfolded' : 'button-row'}>
          {(['edit.invertSelection', 'edit.makeTransparent'] as const).map((id) => (
            <button
              key={id}
              type="button"
              className="button"
              disabled={!hasSelection}
              aria-describedby={hasSelection ? undefined : reasonId}
              onClick={() => {
                editor.run(commandById(id));
              }}
            >
              {id === 'edit.invertSelection' ? 'Invert' : 'Make transparent'}
            </button>
          ))}
        </div>
      )}
      {isWand && !hasSelection && (
        <p className="hint" id={reasonId}>
          Select an area first
        </p>
      )}
    </>
  );
}

function PixelateOptions() {
  const [{ pixelateBlockSize }, update] = useSettings();
  return (
    <>
      <Slider
        label="Block"
        value={pixelateBlockSize}
        min={4}
        max={48}
        show={pixels}
        onChange={(value) => {
          update({ pixelateBlockSize: value });
        }}
      />
      <Hint>
        A mosaic, not secure redaction. For real secrets draw a filled rectangle over them.
      </Hint>
    </>
  );
}

function SpotlightOptions() {
  const [{ spotlightDim }, update] = useSettings();
  return (
    <>
      <Slider
        label="Dim"
        value={spotlightDim}
        min={0.1}
        max={0.9}
        step={0.05}
        show={percent}
        onChange={(value) => {
          update({ spotlightDim: value });
        }}
      />
      <Hint>Drag the part that matters. The rest gets darker.</Hint>
    </>
  );
}
