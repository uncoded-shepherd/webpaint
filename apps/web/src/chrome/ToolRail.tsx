import type { PaintColour, PointerButton, ToolKind, ToolSettings } from '@app/engine';
import { TOOL_GROUPS, TOOL_INFO, colourToHex, leadingColumnPairs } from '@app/engine';
import type { Command } from '../commands/command.ts';
import { commandById } from '../commands/commands.ts';
import { useEditor } from '../editor.ts';
import { useAppState } from '../state/storeContext.ts';
import { IconButton } from './controls.tsx';
import type { IconName } from './icons.tsx';

interface RailButton {
  readonly key: string;
  readonly label: string;
  readonly hint: string;
  /** Its options hold more than the button shows: it gets the corner mark. */
  readonly hasChoices: boolean;
  readonly command: Command;
  icon(settings: ToolSettings): IconName;
  isArmed(settings: ToolSettings): boolean;
}

function buttonOf(kind: ToolKind): RailButton {
  const { displayName, shortcut, tip, choices } = TOOL_INFO[kind];
  return {
    key: kind,
    label: displayName,
    hint: [shortcut.toUpperCase(), tip, choices].filter(Boolean).join('. '),
    hasChoices: choices !== undefined,
    command: commandById(`tools.${kind}`),
    icon: ({ cloneMode }) => (kind === 'clone' && cloneMode === 'soften' ? 'soften' : kind),
    isArmed: ({ tool, shapeKind }) => tool === kind && !(kind === 'shape' && shapeKind === 'arrow'),
  };
}

/** The one shape a screenshot needs all the time. A button, not a tool: it arms Shapes with it. */
const ARROW: RailButton = {
  key: 'arrow',
  label: 'Arrow',
  hint: 'A',
  hasChoices: false,
  command: commandById('shape.arrow'),
  icon: () => 'arrow',
  isArmed: ({ tool, shapeKind }) => tool === 'shape' && shapeKind === 'arrow',
};

const RAIL: readonly (readonly RailButton[])[] = TOOL_GROUPS.map((group) =>
  group.flatMap((kind) => (kind === 'shape' ? [buttonOf(kind), ARROW] : [buttonOf(kind)])),
);

export function ToolRail() {
  const editor = useEditor();
  const edge = useAppState((state) => state.railEdge);
  const settings = useAppState((state) => state.settings);
  const isOptionsOpen = useAppState((state) => state.isOptionsOpen);

  return (
    <div className="rail" data-edge={edge}>
      <div className="tools" role="toolbar" aria-label="Tools" aria-orientation="vertical">
        {RAIL.map((group) => (
          <div key={group[0]!.key} className="tool-group">
            {group.map(({ key, label, hint, hasChoices, command, icon, isArmed }) => {
              const isPressed = isArmed(settings);
              const classes = [
                'tool',
                hasChoices && 'has-choices',
                isPressed && isOptionsOpen && 'is-open',
              ];
              return (
                <IconButton
                  key={key}
                  icon={icon(settings)}
                  label={label}
                  hint={hint}
                  isPressed={isPressed}
                  className={classes.filter(Boolean).join(' ')}
                  onClick={() => {
                    if (isPressed) editor.store.setOptionsOpen(!isOptionsOpen);
                    else editor.run(command);
                  }}
                />
              );
            })}
          </div>
        ))}
      </div>
      <ColourPair />
      <Palette count={edge === 'left' ? 7 : 14} />
    </div>
  );
}

/** Color 1 over Color 2. A click opens the picker for that one. */
function ColourPair() {
  const editor = useEditor();
  const { foreground, background } = useAppState((state) => state.colours);
  return (
    <div className="colour-pair" role="group" aria-label="Colors">
      <button
        type="button"
        className="well second"
        aria-label={`Color 2, ${nameOf(background)}`}
        title="Color 2: the right button, the eraser and fills"
        onClick={() => {
          editor.dialogs.pickColour('secondary');
        }}
      >
        <Swatch colour={background} />
      </button>
      <button
        type="button"
        className="well first"
        aria-label={`Color 1, ${nameOf(foreground)}`}
        title="Color 1: what the tools paint with"
        onClick={() => {
          editor.dialogs.pickColour('primary');
        }}
      >
        <Swatch colour={foreground} />
      </button>
      <IconButton
        icon="swap"
        label="Swap colors"
        hint="X"
        className="swap"
        onClick={() => {
          editor.run(commandById('color.swap'));
        }}
      />
    </div>
  );
}

export const nameOf = (colour: PaintColour): string =>
  colour.alpha === 0 ? 'transparent' : `#${colourToHex(colour)}`;

export function Swatch({ colour }: { readonly colour: PaintColour }) {
  return (
    <span className="swatch-face">
      <span style={{ backgroundColor: `#${colourToHex(colour)}` }} />
    </span>
  );
}

function Palette({ count }: { readonly count: number }) {
  const editor = useEditor();
  const palette = useAppState((state) => state.palette);
  return (
    <div className="palette" role="group" aria-label="Palette">
      {leadingColumnPairs(palette, count).map((colour, index) => (
        <SwatchButton
          // Two swatches of a loaded palette may be the same color.
          key={index}
          colour={colour}
          onPick={(button) => {
            setColour(editor, button, colour);
          }}
        />
      ))}
    </div>
  );
}

export function SwatchButton({
  colour,
  onPick,
}: {
  readonly colour: PaintColour;
  onPick(button: PointerButton): void;
}) {
  return (
    <button
      type="button"
      className="swatch"
      aria-label={nameOf(colour)}
      title={`${nameOf(colour)}. Right-click for Color 2`}
      onClick={(event) => {
        onPick(event.shiftKey ? 'secondary' : 'primary');
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        onPick('secondary');
      }}
    >
      <Swatch colour={colour} />
    </button>
  );
}

export function setColour(
  { store }: ReturnType<typeof useEditor>,
  button: PointerButton,
  colour: PaintColour,
): void {
  const { colours } = store.engine;
  store.setColours(
    button === 'primary' ? { ...colours, foreground: colour } : { ...colours, background: colour },
  );
}
