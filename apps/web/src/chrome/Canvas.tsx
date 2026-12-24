import type { PointerEvent } from 'react';
import { useEffect, useRef } from 'react';
import { useEditor } from '../editor.ts';
import { useAppState } from '../state/storeContext.ts';
import { PageColumn } from './PageColumn.tsx';

/** The place the canvas is put into. After that React leaves it alone. */
export function Canvas() {
  const { view } = useEditor();
  const ref = useRef<HTMLDivElement>(null);
  const { width, height } = useAppState((state) => state.canvasSize);
  useEffect(() => {
    const stop = view.mount(ref.current!);
    view.focus();
    return stop;
  }, [view]);
  return (
    <div className="canvas-area">
      <PageColumn />
      <div
        ref={ref}
        className="canvas"
        tabIndex={0}
        role="application"
        aria-label={`Canvas, ${width} by ${height} pixels`}
      />
      <ScrollBar axis="x" />
      <ScrollBar axis="y" />
    </div>
  );
}

function ScrollBar({ axis }: { readonly axis: 'x' | 'y' }) {
  const { view } = useEditor();
  const track = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);
  const grip = useRef(0);

  useEffect(
    () =>
      view.onReadout(() => {
        const range = view.viewport.scrollRange(axis);
        track.current!.hidden = range === null;
        if (!range) return;
        const { style } = thumb.current!;
        const [start, length] = [`${range.start * 100}%`, `${range.length * 100}%`];
        if (axis === 'x') {
          style.left = start;
          style.width = length;
        } else {
          style.top = start;
          style.height = length;
        }
      }),
    [view, axis],
  );

  const share = (event: PointerEvent): number => {
    const box = track.current!.getBoundingClientRect();
    return axis === 'x'
      ? (event.clientX - box.left) / box.width
      : (event.clientY - box.top) / box.height;
  };
  return (
    // For the mouse. The keyboard has zoom and fit.
    <div
      ref={track}
      className={`scroll-bar scroll-${axis}`}
      aria-hidden="true"
      hidden
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        const { start, length } = view.viewport.scrollRange(axis)!;
        const at = share(event);
        // Off the thumb, jump there and carry on from its middle.
        const isOnThumb = at >= start && at <= start + length;
        grip.current = isOnThumb ? at - start : length / 2;
        view.scrollTo(axis, at - grip.current);
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        view.scrollTo(axis, share(event) - grip.current);
      }}
    >
      <div ref={thumb} />
    </div>
  );
}
