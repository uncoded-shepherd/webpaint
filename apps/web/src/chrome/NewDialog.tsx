import { Bitmap } from '@app/engine';
import { useId, useState } from 'react';
import { useEditor } from '../editor.ts';
import { NEW_CANVAS, rememberClear, startsClear } from '../io/newPicture.ts';
import { Modal } from './Modal.tsx';
import { PixelField, TOO_LARGE, Toggle, wholeNumber } from './controls.tsx';

export function NewDialog({ onClose }: { onClose(): void }) {
  const editor = useEditor();
  const [width, setWidth] = useState(String(NEW_CANVAS.width));
  const [height, setHeight] = useState(String(NEW_CANVAS.height));
  const [isClear, setIsClear] = useState(startsClear);
  const line = useId();

  const size = { width: wholeNumber(width), height: wholeNumber(height) };
  const isGiven = size.width > 0 && size.height > 0;
  const isTooLarge = isGiven && !Bitmap.isSizeSupported(size.width, size.height);

  return (
    <Modal title="New picture" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!isGiven || isTooLarge) return;
          onClose();
          rememberClear(isClear);
          editor.actions.files.newDocument({ ...size, isClear });
        }}
      >
        <div className="numbers">
          <PixelField label="Width" value={width} isFirst onChange={setWidth} />
          <span aria-hidden="true">×</span>
          <PixelField label="Height" value={height} onChange={setHeight} />
          <span>px</span>
        </div>
        {isTooLarge && (
          <p className="problem" role="alert">
            {TOO_LARGE}
          </p>
        )}
        <Toggle label="Clear background" describedBy={line} isOn={isClear} onChange={setIsClear} />
        <p className="hint" id={line}>
          Nothing behind what you draw: whatever the picture is put on shows through.
        </p>
        <footer>
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={!isGiven || isTooLarge}>
            Create
          </button>
        </footer>
      </form>
    </Modal>
  );
}
