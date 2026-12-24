import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { sizeText } from '../canvas/canvasResize.ts';
import type { ViewReadout } from '../canvas/canvasView.ts';
import { useEditor } from '../editor.ts';
import { OfflineNote } from '../pwa/OfflineNote.tsx';
import { useAppState } from '../state/storeContext.ts';
import { IconButton } from './controls.tsx';

const zoomText = (zoom: number): string =>
  `${zoom < 0.1 ? (zoom * 100).toFixed(1) : Math.round(zoom * 100)}%`;

/** As wide as a digit: page 9 takes the room of page 10. */
const FIGURE_SPACE = '\u2007';

export function StatusBar() {
  const editor = useEditor();
  const { width, height } = useAppState((state) => state.canvasSize);
  const page = useAppState((state) => state.page);
  // While a handle is moved, the size it would give.
  const sizeNow = useCallback(
    ({ resizeTo }: ViewReadout) => sizeText(resizeTo ?? { width, height }),
    [width, height],
  );
  return (
    <footer className="status-bar">
      {/* First, so that nothing that comes and goes can move them during a click. */}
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
            Page {String(page.index + 1).padStart(String(page.count).length, FIGURE_SPACE)} of{' '}
            {page.count}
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
      <Readout title="Size of the picture" testId="canvas-size" text={sizeNow} />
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
  title,
}: {
  text(readout: ViewReadout): string;
  readonly testId: string;
  readonly className?: string;
  readonly title?: string;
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
  return <span ref={ref} className={className} title={title} data-testid={testId} />;
}

/** Work that takes long enough to wonder about, and things to know in passing. */
function Busy() {
  const { dialogs } = useEditor();
  const [text, setText] = useState('');
  const hint = useSyncExternalStore(dialogs.subscribe, () => dialogs.getState().hint);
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
    <span className="busy" role="status" data-hint={(!text && hint) || undefined}>
      {text || hint}
    </span>
  );
}
