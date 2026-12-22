import type { Scaling } from '@app/engine';
import { Bitmap } from '@app/engine';
import { useState } from 'react';
import { resizeCanvas, resizeImage } from '../commands/image.ts';
import { useEditor } from '../editor.ts';
import { scaledSize } from '../io/files.ts';
import { useAppState } from '../state/storeContext.ts';
import { Choice, Toggle } from './controls.tsx';
import { Modal } from './Modal.tsx';

type Mode = 'image' | 'canvas';

const wholeNumber = (text: string): number => (/^\d{1,5}$/.test(text.trim()) ? Number(text) : 0);

export function ImageSizeDialog({ onClose }: { onClose(): void }) {
  const hasText = useAppState((state) => state.hasText);
  const editor = useEditor();
  const current = useAppState((state) => state.canvasSize);
  const [mode, setMode] = useState<Mode>('image');
  const [width, setWidth] = useState(String(current.width));
  const [height, setHeight] = useState(String(current.height));
  const [keepsShape, setKeepsShape] = useState(true);
  const [scaling, setScaling] = useState<Scaling>('smooth');

  const size = { width: wholeNumber(width), height: wholeNumber(height) };
  const isTooLarge =
    size.width > 0 && size.height > 0 && !Bitmap.isSizeSupported(size.width, size.height);
  const isChanged = size.width !== current.width || size.height !== current.height;
  const isValid = size.width > 0 && size.height > 0 && !isTooLarge && isChanged;
  const isLinked = keepsShape && mode === 'image';
  const show = (next: { width: number; height: number }): void => {
    setWidth(String(next.width));
    setHeight(String(next.height));
  };
  const follow = (value: string, from: number, to: number): string =>
    String(Math.max(1, Math.round((wholeNumber(value) / from) * to)));

  return (
    <Modal title="Image size" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!isValid) return;
          onClose();
          if (mode === 'image') resizeImage(editor, size, scaling);
          else resizeCanvas(editor, size);
        }}
      >
        <Choice
          label="Change"
          isWide
          value={mode}
          options={[
            { value: 'image', label: 'The picture' },
            { value: 'canvas', label: 'The canvas' },
          ]}
          onChange={(next) => {
            setMode(next);
            show(current);
          }}
        />
        <p className="hint">
          {mode === 'image'
            ? 'Scales everything in the picture.'
            : 'Changes the room round the picture. New space gets Color 2.'}
        </p>
        <div className="numbers">
          <label>
            Width
            <input
              type="text"
              inputMode="numeric"
              value={width}
              data-first
              onChange={(event) => {
                setWidth(event.target.value);
                if (isLinked && wholeNumber(event.target.value) > 0) {
                  setHeight(follow(event.target.value, current.width, current.height));
                }
              }}
            />
          </label>
          <span aria-hidden="true">×</span>
          <label>
            Height
            <input
              type="text"
              inputMode="numeric"
              value={height}
              onChange={(event) => {
                setHeight(event.target.value);
                if (isLinked && wholeNumber(event.target.value) > 0) {
                  setWidth(follow(event.target.value, current.height, current.width));
                }
              }}
            />
          </label>
          <span>px</span>
        </div>
        {isTooLarge && (
          <p className="problem" role="alert">
            Too large. A picture has about 33 million pixels at most.
          </p>
        )}
        {mode === 'image' && (
          <>
            <Toggle label="Keep the proportions" isOn={keepsShape} onChange={setKeepsShape} />
            <div className="button-row" role="group" aria-label="Percent">
              {[25, 50, 100, 200].map((percent) => (
                <button
                  key={percent}
                  type="button"
                  className="button"
                  onClick={() => {
                    show(scaledSize(current, percent / 100));
                  }}
                >
                  {percent}%
                </button>
              ))}
            </div>
            <Choice
              label="Pixels"
              isWide
              value={scaling}
              options={[
                { value: 'smooth', label: 'Smooth, for photos' },
                { value: 'nearest', label: 'Hard, for pixel art' },
              ]}
              onChange={(value) => {
                setScaling(value);
              }}
            />
          </>
        )}
        {hasText && (
          <p className="hint">Text becomes part of the picture. Undo makes it editable again.</p>
        )}
        <footer>
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={!isValid}>
            Apply
          </button>
        </footer>
      </form>
    </Modal>
  );
}
