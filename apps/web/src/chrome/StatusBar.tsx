import { useEffect, useRef, useState } from 'react';
import type { ViewReadout } from '../canvas/canvasView.ts';
import { useEditor } from '../editor.ts';
import { OfflineNote } from '../pwa/OfflineNote.tsx';
import { useAppState } from '../state/storeContext.ts';
import { IconButton } from './controls.tsx';

const zoomText = (zoom: number): string =>
  `${zoom < 0.1 ? (zoom * 100).toFixed(1) : Math.round(zoom * 100)}%`;

export function StatusBar() {
  const editor = useEditor();
  const { width, height } = useAppState((state) => state.canvasSize);
  const page = useAppState((state) => state.page);
  return (
    <footer className="status-bar">
      <span title="Size of the picture" data-testid="canvas-size">
        {width} × {height} px
      </span>
      <Readout
        className="region"
        testId="region"
        text={({ region }) => (region ? `${region.width} × ${region.height}` : '')}
      />
      <Readout
        className="pointer"
        testId="pointer"
        text={({ pointer }) => (pointer ? `${pointer.x}, ${pointer.y}` : '')}
      />
      {page && (
        <div className="pages" role="group" aria-label="Pages">
          <IconButton
            icon="chevronLeft"
            label="Previous page"
            isDisabled={page.index === 0}
            onClick={() => {
              void editor.files.goToPage(page.index - 1);
            }}
          />
          <span>
            Page {page.index + 1} of {page.count}
          </span>
          <IconButton
            icon="chevronRight"
            label="Next page"
            isDisabled={page.index === page.count - 1}
            onClick={() => {
              void editor.files.goToPage(page.index + 1);
            }}
          />
        </div>
      )}
      <Busy />
      <OfflineNote />
      <div className="zoom" role="group" aria-label="Zoom">
        <IconButton
          icon="minus"
          label="Zoom out"
          onClick={() => {
            editor.view.zoomOut();
          }}
        />
        <button
          type="button"
          className="zoom-value"
          title="Actual size"
          onClick={() => {
            editor.view.zoomToActualSize();
          }}
        >
          <Readout testId="zoom" text={({ zoom }) => zoomText(zoom)} />
        </button>
        <IconButton
          icon="plus"
          label="Zoom in"
          onClick={() => {
            editor.view.zoomIn();
          }}
        />
        <IconButton
          icon="fit"
          label="Fit in window"
          onClick={() => {
            editor.view.zoomToFit();
          }}
        />
      </div>
    </footer>
  );
}

/** Follows the pointer and the zoom by writing to the page itself: React never hears of them. */
function Readout({
  text,
  testId,
  className,
}: {
  text(readout: ViewReadout): string;
  readonly testId: string;
  readonly className?: string;
}) {
  const { view } = useEditor();
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(
    () =>
      view.onReadout((readout) => {
        const next = text(readout);
        if (ref.current && ref.current.textContent !== next) ref.current.textContent = next;
      }),
    [view, text],
  );
  return <span ref={ref} className={className} data-testid={testId} />;
}

/** Only for work that takes long enough to wonder about. */
function Busy() {
  const { dialogs } = useEditor();
  const [text, setText] = useState('');
  useEffect(() => {
    let timer = 0;
    const stop = dialogs.subscribe(() => {
      clearTimeout(timer);
      const { busy } = dialogs.getState();
      if (busy) {
        timer = window.setTimeout(() => {
          setText(`${busy}…`);
        }, 150);
      } else {
        setText('');
      }
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [dialogs]);
  return (
    <span className="busy" role="status">
      {text}
    </span>
  );
}
