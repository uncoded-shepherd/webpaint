import { clearClosedAreas, keepClosedAreas } from '../commands/image.ts';
import { useEditor } from '../editor.ts';
import { useAppState } from '../state/storeContext.ts';

/**
 * What Remove background left because it is fenced in. A shirt in a photo as well
 * as the inside of a letter: only the person knows, and does not have to answer.
 */
export function ClosedAreasBar() {
  const editor = useEditor();
  const count = useAppState((state) => state.closedAreas);
  if (count === 0) return null;
  const isOne = count === 1;
  return (
    <div className="selection-bar closed-areas" role="group" aria-label="Closed-in areas">
      <p role="status">
        {isOne
          ? '1 closed-in area has the background color too'
          : `${count} closed-in areas have the background color too`}
      </p>
      <div>
        <button
          type="button"
          className="button"
          onClick={() => {
            clearClosedAreas(editor);
          }}
        >
          {isOne ? 'Clear it too' : 'Clear them too'}
        </button>
        <button
          type="button"
          className="button primary"
          onClick={() => {
            keepClosedAreas(editor);
          }}
        >
          {isOne ? 'Keep it' : 'Keep them'}
        </button>
      </div>
    </div>
  );
}
