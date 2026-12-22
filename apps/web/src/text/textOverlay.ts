import type { PixelRect, TextLayout, TextSession } from '@app/engine';
import { RECT_HANDLES, caretAt, handleCentre, selectionRects } from '@app/engine';
import type { Viewport } from '../canvas/viewport.ts';

const HANDLE_SIZE = 8;
const SELECTION = 'rgba(38, 104, 240, 0.32)';
const LINE = 'rgba(38, 87, 208, 0.95)';

export interface TextOverlayState {
  readonly box: PixelRect;
  /** The line round the box, a little way off so that it touches no letter. */
  readonly frame: PixelRect;
  readonly session: TextSession;
  readonly layout: TextLayout;
}

/**
 * The caret, the selection and the handles, over the picture. The letters are not
 * here: they are the picture, drawn by the engine.
 */
export class TextOverlay {
  private readonly canvas = document.createElement('canvas');
  private readonly caret = document.createElement('div');
  private blinking: Animation | null = null;
  private caretKey = '';

  constructor(host: HTMLElement) {
    this.canvas.className = 'layer';
    this.caret.className = 'layer';
    this.caret.dataset.textCaret = '';
    const { style } = this.caret;
    style.background = '#111';
    // Seen on dark pictures as well.
    style.boxShadow = '0 0 0 0.5px rgba(255, 255, 255, 0.9)';
    for (const element of [this.canvas, this.caret]) {
      element.setAttribute('aria-hidden', 'true');
      host.append(element);
    }
  }

  remove(): void {
    this.blinking?.cancel();
    this.canvas.remove();
    this.caret.remove();
  }

  draw(viewport: Viewport, { box, frame, session, layout }: TextOverlayState): void {
    const { canvas } = this;
    const { width, height, dpr, scale, originX, originY } = viewport;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    canvas.style.width = `${width / dpr}px`;
    canvas.style.height = `${height / dpr}px`;
    const context = canvas.getContext('2d');
    if (!context) return;
    const deviceX = (x: number): number => Math.round(x * scale + originX);
    const deviceY = (y: number): number => Math.round(y * scale + originY);
    context.clearRect(0, 0, width, height);

    const { composition } = session;
    context.fillStyle = SELECTION;
    for (const rect of selectionRects(layout, session.from, session.to)) {
      const left = deviceX(box.x + rect.x);
      const top = deviceY(box.y + rect.y);
      const right = deviceX(box.x + rect.x + rect.width);
      const bottom = deviceY(box.y + rect.y + rect.height);
      context.fillRect(left, top, Math.max(1, right - left), bottom - top);
    }
    if (composition) {
      context.fillStyle = LINE;
      for (const rect of selectionRects(layout, composition.start, composition.end)) {
        const left = deviceX(box.x + rect.x);
        const right = deviceX(box.x + rect.x + rect.width);
        const thick = Math.max(1, Math.round(1.5 * dpr));
        context.fillRect(left, deviceY(box.y + rect.y + rect.height) - thick, right - left, thick);
      }
    }

    const left = deviceX(frame.x);
    const top = deviceY(frame.y);
    const right = deviceX(frame.x + frame.width);
    const bottom = deviceY(frame.y + frame.height);
    const line = Math.max(1, Math.round(dpr));
    context.lineWidth = line;
    context.strokeStyle = LINE;
    context.strokeRect(left + line / 2, top + line / 2, right - left - line, bottom - top - line);
    context.fillStyle = '#fff';
    const size = HANDLE_SIZE * dpr;
    for (const handle of RECT_HANDLES) {
      const centre = handleCentre(frame, handle);
      context.beginPath();
      context.roundRect(
        deviceX(centre.x) - size / 2,
        deviceY(centre.y) - size / 2,
        size,
        size,
        2 * dpr,
      );
      context.fill();
      context.stroke();
    }
    this.placeCaret(viewport, box, session, layout);
  }

  private placeCaret(
    { scale, dpr, originX, originY }: Viewport,
    box: PixelRect,
    session: TextSession,
    layout: TextLayout,
  ): void {
    const { style } = this.caret;
    const isShown = session.from === session.to;
    style.display = isShown ? 'block' : 'none';
    if (!isShown) return;
    const { x, baseline } = caretAt(layout, session.head);
    // As tall as what is typed next, not as the tallest letter in the line.
    const { ascent, descent } = layout.measurer.metrics(session.typingStyle);
    const top = Math.round((box.y + baseline - ascent) * scale + originY);
    const bottom = Math.round((box.y + baseline + descent) * scale + originY);
    const width = Math.max(1, Math.round(1.5 * dpr));
    const left = Math.round((box.x + x) * scale + originX - width / 2);
    style.width = `${width / dpr}px`;
    style.height = `${Math.max(1, bottom - top) / dpr}px`;
    style.transform = `translate(${left / dpr}px, ${top / dpr}px)`;
    const key = [left, top, bottom, session.text.length].join();
    if (key !== this.caretKey) {
      this.caretKey = key;
      this.blink();
    }
  }

  /** Lit for a moment after every move, so that it is never lost while typing. */
  private blink(): void {
    this.blinking?.cancel();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    this.blinking = this.caret.animate(
      [
        { opacity: 1, offset: 0 },
        { opacity: 1, offset: 0.5 },
        { opacity: 0, offset: 0.5 },
        { opacity: 0, offset: 1 },
      ],
      { duration: 1060, iterations: Infinity },
    );
  }
}
