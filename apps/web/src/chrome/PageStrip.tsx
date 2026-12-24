import type { Bitmap, PixelSize } from '@app/engine';
import { toImageData } from '@app/engine';
import type { DragEvent, KeyboardEvent } from 'react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useEditor } from '../editor.ts';
import type { Page } from '../pages/pages.ts';
import { IconButton } from './controls.tsx';

const ROW_KEYS: Readonly<Record<string, number>> = {
  ArrowUp: -1,
  ArrowLeft: -1,
  ArrowDown: 1,
  ArrowRight: 1,
};

/**
 * Every page of the document, small, in order: a column beside the picture, a row under
 * it in a narrow window. A list box: arrows, Home and End go from page to page, Alt and
 * an arrow moves the page, and a page can be dragged to its place.
 */
export function PageStrip() {
  const editor = useEditor();
  const { files, thumbnails } = editor;
  const { pages } = files;
  useSyncExternalStore(
    (listener) => pages.subscribe(listener),
    () => pages.revision,
  );
  useSyncExternalStore(
    (listener) => thumbnails.subscribe(listener),
    () => thumbnails.revision,
  );
  const list = useRef<HTMLOListElement>(null);
  const [dragged, setDragged] = useState<Page | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const all = pages.pages;
  const chosen = pages.pending ?? pages.current;
  const at = all.indexOf(chosen);

  // The keyboard goes along with the page it chose.
  useEffect(() => {
    const box = list.current;
    if (!box) return;
    const option = box.children[at] as HTMLElement | undefined;
    if (box.contains(document.activeElement) && option !== document.activeElement) option?.focus();
    option?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [at, all.length]);

  if (all.length < 2) return null;

  const goTo = (index: number): void => {
    void files.goToPage(Math.max(0, Math.min(all.length - 1, index)));
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const step = ROW_KEYS[event.key];
    let to: number | null = step === undefined ? null : at + step;
    if (event.key === 'Home') to = 0;
    if (event.key === 'End') to = all.length - 1;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      editor.view.focus();
      return;
    }
    if (to === null) return;
    event.preventDefault();
    goTo(to);
  };
  const drop = (event: DragEvent, index: number): void => {
    event.preventDefault();
    event.stopPropagation();
    setDropAt(null);
    if (!dragged) return;
    // Taking its place: after a page further down, before one further up.
    void files.movePage(dragged, index);
    setDragged(null);
  };

  return (
    <aside className="page-strip" aria-label="Pages of the document">
      <div className="page-strip-head">
        <span>
          {at + 1} / {all.length}
        </span>
        <IconButton
          icon="plus"
          label="New page"
          onClick={() => {
            void files.addPage('same');
          }}
        />
      </div>
      <ol ref={list} role="listbox" aria-label="Pages" className="page-list" onKeyDown={onKey}>
        {all.map((page, index) => (
          <PageOption
            key={page.id}
            size={pages.sizeIn(page)}
            index={index}
            count={all.length}
            isChosen={page === chosen}
            isDropTarget={dropAt === index && dragged !== null && dragged !== page}
            picture={thumbnails.of(page)}
            onInView={(isInView) => {
              thumbnails.setInView(page, isInView);
            }}
            onChoose={() => {
              goTo(index);
            }}
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move';
              // Firefox drags nothing without data.
              event.dataTransfer.setData('text/plain', `Page ${index + 1}`);
              setDragged(page);
            }}
            onDragOver={(event) => {
              if (!dragged) return;
              event.preventDefault();
              event.stopPropagation();
              event.dataTransfer.dropEffect = 'move';
              setDropAt(index);
            }}
            onDrop={(event) => {
              drop(event, index);
            }}
            onDragEnd={() => {
              setDragged(null);
              setDropAt(null);
            }}
          />
        ))}
      </ol>
    </aside>
  );
}

/** The small picture of a page, in the shape of the page; empty until it is made. */
export function PagePicture({
  size,
  picture,
}: {
  readonly size: PixelSize;
  readonly picture: Bitmap | null;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const target = canvas.current;
    const context = target?.getContext('2d');
    if (!target || !context || !picture) return;
    target.width = picture.width;
    target.height = picture.height;
    const { data } = toImageData(picture);
    context.putImageData(new ImageData(data, picture.width, picture.height), 0, 0);
  }, [picture]);
  const { width, height } = size;
  return (
    <span className="page-thumb" style={{ aspectRatio: `${width} / ${height}` }}>
      <canvas ref={canvas} aria-hidden="true" hidden={!picture} />
    </span>
  );
}

function PageOption({
  size,
  index,
  count,
  isChosen,
  isDropTarget,
  picture,
  onInView,
  onChoose,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  readonly size: PixelSize;
  readonly index: number;
  readonly count: number;
  readonly isChosen: boolean;
  readonly isDropTarget: boolean;
  readonly picture: Bitmap | null;
  onInView(isInView: boolean): void;
  onChoose(): void;
  onDragStart(event: DragEvent): void;
  onDragOver(event: DragEvent): void;
  onDrop(event: DragEvent): void;
  onDragEnd(): void;
}) {
  const item = useRef<HTMLLIElement>(null);
  const seen = useRef(onInView);
  useEffect(() => {
    seen.current = onInView;
  });

  useEffect(() => {
    const element = item.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') {
      seen.current(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        seen.current(entry?.isIntersecting ?? false);
      },
      { rootMargin: '200px' },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      seen.current(false);
    };
  }, []);

  return (
    <li
      ref={item}
      role="option"
      aria-selected={isChosen}
      aria-label={`Page ${index + 1} of ${count}`}
      tabIndex={isChosen ? 0 : -1}
      className="page-option"
      data-drop={isDropTarget || undefined}
      draggable
      onClick={onChoose}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
    >
      <PagePicture size={size} picture={picture} />
      <span className="page-number" aria-hidden="true">
        {index + 1}
      </span>
    </li>
  );
}
