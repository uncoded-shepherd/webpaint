import { useState } from 'react';
import { rotateImage } from '../commands/image.ts';
import { useEditor } from '../editor.ts';
import { useAppState } from '../state/storeContext.ts';
import { Slider } from './controls.tsx';
import { Modal } from './Modal.tsx';

const signed = (degrees: number): string => (degrees > 0 ? `+${degrees}°` : `${degrees}°`);

/** How large the picture gets, so that the growth is no surprise. */
function rotatedSize(width: number, height: number, degrees: number): string {
  const angle = (Math.abs(degrees) * Math.PI) / 180;
  const w = Math.ceil(width * Math.cos(angle) + height * Math.sin(angle) - 1e-6);
  const h = Math.ceil(width * Math.sin(angle) + height * Math.cos(angle) - 1e-6);
  return `${w} × ${h} px`;
}

export function RotateDialog({ onClose }: { onClose(): void }) {
  const editor = useEditor();
  const { width, height } = useAppState((state) => state.canvasSize);
  const hasText = useAppState((state) => state.hasText);
  const [degrees, setDegrees] = useState(0);
  return (
    <Modal title="Rotate by degrees" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (degrees === 0) return;
          onClose();
          rotateImage(editor, degrees);
        }}
      >
        <p className="hint">The canvas grows to fit the corners. New space gets Color 2.</p>
        {hasText && (
          <p className="hint">Text becomes part of the picture. Undo makes it editable again.</p>
        )}
        <Slider
          label="Angle, clockwise"
          value={degrees}
          min={-45}
          max={45}
          step={0.5}
          show={signed}
          onChange={setDegrees}
        />
        <div className="button-row" role="group" aria-label="Angles">
          {[-45, -5, -1, 0, 1, 5, 45].map((stop) => (
            <button
              key={stop}
              type="button"
              className="button"
              aria-pressed={degrees === stop}
              onClick={() => {
                setDegrees(stop);
              }}
            >
              {signed(stop)}
            </button>
          ))}
        </div>
        <footer>
          <span className="hint">{rotatedSize(width, height, degrees)}</span>
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={degrees === 0}>
            Rotate
          </button>
        </footer>
      </form>
    </Modal>
  );
}
