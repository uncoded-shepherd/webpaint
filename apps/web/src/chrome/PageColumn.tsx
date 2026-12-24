import type { Bitmap } from '@app/engine';
import { toImageData } from '@app/engine';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useEditor } from '../editor.ts';
import type { Page } from '../pages/pages.ts';
import type { PageViewMode } from '../pages/pageView.ts';
import { isAllPagesOffered } from '../pages/pageView.ts';

/**
 * A trial: the other pages above and below the one worked on, as pictures, behind
 * the canvas. The page worked on is the canvas itself; the column moves with it.
 */
export function PageColumn() {
  const editor = useEditor();
  const { pageView, files, thumbnails, view } = editor;
  const { pages } = files;
  const mode = useSyncExternalStore(
    (listener) => pageView.subscribe(listener),
    () => pageView.mode,
  );
  const revision = useSyncExternalStore(
    (listener) => pages.subscribe(listener),
    () => pages.revision,
  );
  const pictures = useSyncExternalStore(
    (listener) => thumbnails.subscribe(listener),
    () => thumbnails.revision,
  );
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (mode !== 'all') return;
    return view.onReadout(() => {
      const element = box.current;
      if (!element) return;
      const { x, y } = pageView.columnOrigin;
      const { dpr, zoom } = view.viewport;
      element.style.transform = `translate(${x / dpr}px, ${y / dpr}px) scale(${zoom})`;
    });
  }, [mode, view, pageView]);

  if (mode !== 'all' || !isAllPagesOffered()) return null;
  const column = pageView.column();
  const shown = pages.current;
  return (
    <div
      ref={box}
      className="page-column"
      aria-hidden="true"
      style={{ width: column.width, height: column.height }}
    >
      {pages.pages.map((page, index) => {
        const slot = column.slots[index]!;
        return (
          <div
            key={page.id}
            className="column-page"
            data-shown={page === shown || undefined}
            style={{ left: slot.x, top: slot.y, width: slot.width, height: slot.height }}
          >
            {page !== shown && <ColumnPicture page={page} revision={revision + pictures * 1e6} />}
          </div>
        );
      })}
    </div>
  );
}

function ColumnPicture({ page, revision }: { readonly page: Page; readonly revision: number }) {
  const { files, thumbnails } = useEditor();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    // Held pages at their size; the others as their small picture, until they are held.
    const picture: Bitmap | null = files.pages.rendered(page) ?? thumbnails.of(page);
    const target = canvas.current;
    const context = target?.getContext('2d');
    if (!target || !context || !picture) return;
    target.width = picture.width;
    target.height = picture.height;
    const { data } = toImageData(picture);
    context.putImageData(new ImageData(data, picture.width, picture.height), 0, 0);
  }, [files, thumbnails, page, revision]);
  return <canvas ref={canvas} />;
}

/** "One page" or "All pages": only offered while the trial is switched on. */
export function PageViewChoice() {
  const { pageView } = useEditor();
  const mode = useSyncExternalStore(
    (listener) => pageView.subscribe(listener),
    () => pageView.mode,
  );
  if (!isAllPagesOffered()) return null;
  const option = (value: PageViewMode, label: string) => (
    <label className="page-view-option">
      <input
        type="radio"
        name="page-view"
        value={value}
        checked={mode === value}
        onChange={() => {
          pageView.setMode(value);
        }}
      />
      {label}
    </label>
  );
  return (
    <div className="page-view" role="radiogroup" aria-label="Pages shown">
      {option('one', 'One page')}
      {option('all', 'All pages')}
    </div>
  );
}
