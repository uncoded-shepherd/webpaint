import type { ExportFormat } from '@app/codecs';
import { FORMAT_INFO, iconSide } from '@app/codecs';
import { Bitmap } from '@app/engine';
import { useEffect, useState } from 'react';
import { useEditor } from '../editor.ts';
import { codecs } from '../io/codecs.ts';
import { scaledSize } from '../io/files.ts';
import { useAppState } from '../state/storeContext.ts';
import { Choice, Slider } from './controls.tsx';
import { Modal } from './Modal.tsx';

const SCALES = [0.25, 0.5, 1, 2, 3, 4] as const;

/** What each format is for, in a line. */
const NOTES: Readonly<Record<ExportFormat, string>> = {
  png: 'Exact, with transparency. The safe choice.',
  jpeg: 'Small, for photos. Transparent parts become Color 2.',
  webp: 'Small, with transparency. For the web.',
  avif: 'Smallest. Older apps may not open it.',
  gif: '256 colors.',
  tiff: 'Exact, for print and layout apps.',
  bmp: 'Exact and large. Transparent parts become Color 2.',
  ico: 'A square icon, 256 px at most.',
  pdf: 'One page.',
};

export function ExportDialog({ onClose }: { onClose(): void }) {
  const editor = useEditor();
  const size = useAppState((state) => state.canvasSize);
  const [formats, setFormats] = useState<readonly ExportFormat[]>(['png']);
  const [format, setFormat] = useState<ExportFormat>('png');
  const [scale, setScale] = useState(1);
  const [quality, setQuality] = useState(90);

  useEffect(() => {
    let isOpen = true;
    void codecs.probeCapabilities([]).then(
      ({ encode }) => {
        if (isOpen) setFormats(encode);
      },
      // PNG is always there.
      () => undefined,
    );
    return () => {
      isOpen = false;
    };
  }, []);

  const { supportsQuality, displayName } = FORMAT_INFO[format];
  const { width, height } = scaledSize(size, scale);
  const side = iconSide({ width, height });
  const isTooLarge = !Bitmap.isSizeSupported(width, height);
  return (
    <Modal title="Export" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (isTooLarge) return;
          onClose();
          void editor.actions.files.exportImage({ format, scale, quality: quality / 100 });
        }}
      >
        <div className="export-formats">
          <Choice
            label="Format"
            isWide
            value={format}
            options={formats.map((value) => ({ value, label: FORMAT_INFO[value].displayName }))}
            onChange={(value) => {
              setFormat(value);
            }}
          />
        </div>
        <p className="hint">{NOTES[format]}</p>
        {supportsQuality && (
          <Slider
            label="Quality"
            value={quality}
            min={10}
            max={100}
            step={5}
            show={(value) => `${value}%`}
            onChange={setQuality}
          />
        )}
        <Choice
          label="Scale"
          isWide
          value={String(scale)}
          options={SCALES.map((value) => ({ value: String(value), label: `${value * 100}%` }))}
          onChange={(value) => {
            setScale(Number(value));
          }}
        />
        {isTooLarge && (
          <p className="problem" role="alert">
            Too large. A picture has about 33 million pixels at most.
          </p>
        )}
        <footer>
          <span className="hint">
            {format === 'ico' ? `${side} × ${side}` : `${width} × ${height}`} px
          </span>
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" data-first disabled={isTooLarge}>
            Download {displayName}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
