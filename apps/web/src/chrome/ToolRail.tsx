import type { PaintColour, PointerButton, ToolKind } from '@app/engine';
import { TOOL_GROUPS, TOOL_INFO, colourToHex, leadingColumnPairs } from '@app/engine';
import { commandById } from '../commands/commands.ts';
import { useEditor } from '../editor.ts';
import { useAppState } from '../state/storeContext.ts';
import { IconButton } from './controls.tsx';
import type { IconName } from './icons.tsx';

export function ToolRail() {
  const editor = useEditor();
  const edge = useAppState((state) => state.railEdge);
  const tool = useAppState((state) => state.settings.tool);
  const shapeKind = useAppState((state) => state.settings.shapeKind);
  const cloneMode = useAppState((state) => state.settings.cloneMode);
  const isOptionsOpen = useAppState((state) => state.isOptionsOpen);

  const iconOf = (kind: ToolKind): IconName =>
    kind === 'shape' ? shapeKind : kind === 'clone' && cloneMode === 'soften' ? 'soften' : kind;

  return (
    <div className="rail" data-edge={edge}>
      <div className="tools" role="toolbar" aria-label="Tools" aria-orientation="vertical">
        {TOOL_GROUPS.map((group) => (
          <div key={group[0]} className="tool-group">
            {group.map((kind) => {
              const { displayName, shortcut, tip } = TOOL_INFO[kind];
              return (
                <IconButton
                  key={kind}
                  icon={iconOf(kind)}
                  label={displayName}
                  hint={`${shortcut.toUpperCase()}${tip ? `. ${tip}` : ''}`}
                  isPressed={tool === kind}
                  className={tool === kind && isOptionsOpen ? 'tool is-open' : 'tool'}
                  onClick={() => {
                    if (tool === kind) editor.store.setOptionsOpen(!isOptionsOpen);
                    else editor.run(commandById(`tools.${kind}`));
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
