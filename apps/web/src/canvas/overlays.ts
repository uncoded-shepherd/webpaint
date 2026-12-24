import type { PaintEngine, PixelPoint, PixelRect, PixelSize, Selection } from '@app/engine';
import { Brush, RECT_HANDLES, TOOL_INFO, nibOf, slantedNib } from '@app/engine';
import { ClosedAreaMarks } from './closedAreaMarks.ts';
import type { Edge } from './outline.ts';
import { selectionEdges } from './outline.ts';
import type { Viewport } from './viewport.ts';

/** Sizes on screen, in CSS pixels, whatever the zoom. */
export const HANDLE_SIZE = 8;
/** The grid shows once a pixel is clearly bigger than the line round it. */
export const PIXEL_GRID_ZOOM = 4;

const LIGHT = 'rgba(255,255,255,0.92)';
const DARK = 'rgba(0,0,0,0.85)';

export interface OverlayState {
  readonly pointer: PixelPoint | null;
  readonly showsRing: boolean;
  readonly showsPixelGrid: boolean;
  /** 0 to 8, moves the ants. */
  readonly antsPhase: number;
  /** A box being dragged out that the engine does not know about. */
  readonly draftBox: PixelRect | null;
  /** The canvas size a handle is being moved to: its outline. */
  readonly resizeTo: PixelSize | null;
}

/** Draws what lies over the picture, in screen space: it never touches a document pixel. */
export class Overlay {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly marks = new ClosedAreaMarks();
  private outlined: Selection | null = null;
  private edges: Edge[] = [];

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly viewport: Viewport,
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser cannot draw on a canvas.');
    this.ctx = ctx;
  }

  draw(engine: PaintEngine, state: OverlayState): void {
    const { canvas, ctx, viewport } = this;
    if (canvas.width !== viewport.width || canvas.height !== viewport.height) {
      canvas.width = viewport.width;
      canvas.height = viewport.height;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    this.marks.draw(ctx, engine.closedAreas, viewport);
    const { snapGrid } = engine.settings;
    if (state.showsPixelGrid && viewport.zoom >= PIXEL_GRID_ZOOM) {
      this.grid(1, 'rgba(128,128,128,0.42)');
    }
    // Quiet lines, with every fourth one stronger so that they can be counted.
    if (snapGrid > 0 && snapGrid * viewport.zoom >= 3) {
      this.grid(snapGrid, 'rgba(47,98,217,0.2)');
      this.grid(snapGrid * 4, 'rgba(47,98,217,0.4)');
    }
    if (engine.floating) {
      this.ants(this.boxPath(engine.floating.frame), state.antsPhase);
      this.handles(engine.floating.frame);
    } else {
      this.marquee(engine, state.antsPhase);
    }
    if (state.draftBox) this.ants(this.boxPath(state.draftBox), 0);
    if (state.resizeTo) this.ants(this.boxPath({ x: 0, y: 0, ...state.resizeTo }), 0);
    if (engine.settings.tool === 'clone') this.cloneSource(engine, state.pointer);
    if (state.pointer && state.showsRing) this.ring(engine, state.pointer);
  }

  private deviceX(x: number): number {
    return Math.round(x * this.viewport.scale + this.viewport.originX);
  }
  private deviceY(y: number): number {
    return Math.round(y * this.viewport.scale + this.viewport.originY);
  }

  private grid(step: number, colour: string): void {
    const { ctx, viewport } = this;
    const { width, height } = viewport.canvasSize;
    const left = Math.max(0, this.deviceX(0));
    const right = Math.min(viewport.width, this.deviceX(width));
    const top = Math.max(0, this.deviceY(0));
    const bottom = Math.min(viewport.height, this.deviceY(height));
    ctx.fillStyle = colour;
    const first = (origin: number): number =>
      Math.max(step, Math.ceil(-origin / viewport.scale / step) * step);
    for (let x = first(viewport.originX); x < width; x += step) {
      const at = this.deviceX(x);
      if (at >= right) break;
      ctx.fillRect(at, top, 1, bottom - top);
    }
    for (let y = first(viewport.originY); y < height; y += step) {
      const at = this.deviceY(y);
      if (at >= bottom) break;
      ctx.fillRect(left, at, right - left, 1);
    }
  }

  private marquee(engine: PaintEngine, phase: number): void {
    const { selection, marqueeBox, lassoPath, settings } = engine;
    if (marqueeBox && settings.selectionKind === 'ellipse') {
      const left = this.deviceX(marqueeBox.x);
      const top = this.deviceY(marqueeBox.y);
      const rx = (this.deviceX(marqueeBox.x + marqueeBox.width) - left) / 2;
      const ry = (this.deviceY(marqueeBox.y + marqueeBox.height) - top) / 2;
      const path = new Path2D();
      path.ellipse(left + rx, top + ry, rx, ry, 0, 0, Math.PI * 2);
      this.ants(path, phase);
      return;
    }
    if (lassoPath.length > 1) {
      const path = new Path2D();
      for (const p of lassoPath) path.lineTo(this.deviceX(p.x + 0.5), this.deviceY(p.y + 0.5));
      this.ants(path, phase);
      return;
    }
    if (!selection) return;
    if (!selection.mask) {
      this.ants(this.boxPath(selection.bounds), phase);
      return;
    }
    if (selection !== this.outlined) {
      this.edges = selectionEdges(selection);
      this.outlined = selection;
    }
    const path = new Path2D();
    for (const { from, to } of this.edges) {
      path.moveTo(this.deviceX(from.x) + 0.5, this.deviceY(from.y) + 0.5);
      path.lineTo(this.deviceX(to.x) + 0.5, this.deviceY(to.y) + 0.5);
    }
    this.ants(path, phase);
  }

  private boxPath(r: PixelRect): Path2D {
    const left = this.deviceX(r.x) - 0.5;
    const top = this.deviceY(r.y) - 0.5;
    const path = new Path2D();
    path.rect(
      left,
      top,
      this.deviceX(r.x + r.width) + 0.5 - left,
      this.deviceY(r.y + r.height) + 0.5 - top,
    );
    return path;
  }

  /** A solid light line under a dashed dark one, so it shows on any tone. */
  private ants(path: Path2D, phase: number): void {
    const { ctx, viewport } = this;
    const { dpr } = viewport;
    ctx.setLineDash([]);
    ctx.lineWidth = 1.6 * dpr;
    ctx.strokeStyle = '#fff';
    ctx.stroke(path);
    ctx.lineWidth = dpr;
    ctx.strokeStyle = '#000';
    ctx.setLineDash([4 * dpr, 4 * dpr]);
    ctx.lineDashOffset = -phase * dpr;
    ctx.stroke(path);
    ctx.setLineDash([]);
  }

  handles(r: PixelRect): void {
    const { ctx, viewport } = this;
    const size = HANDLE_SIZE * viewport.dpr;
    const left = this.deviceX(r.x);
    const top = this.deviceY(r.y);
    const right = this.deviceX(r.x + r.width);
    const bottom = this.deviceY(r.y + r.height);
    // On a box this small they would hide what they resize.
    if (right - left < size * 3 || bottom - top < size * 3) return;
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = 'rgba(0,0,0,0.65)';
    ctx.lineWidth = viewport.dpr;
    for (const handle of RECT_HANDLES) {
      const name = handle.toLowerCase();
      const x = name.includes('left') ? left : name.includes('right') ? right : (left + right) / 2;
      const y = name.includes('top') ? top : name.includes('bottom') ? bottom : (top + bottom) / 2;
      ctx.beginPath();
      ctx.roundRect(x - size / 2, y - size / 2, size, size, 2 * viewport.dpr);
      ctx.fill();
      ctx.stroke();
    }
  }

  private cloneSource(engine: PaintEngine, pointer: PixelPoint | null): void {
    const { cloneSource, cloneOffset, settings } = engine;
    if (settings.cloneMode !== 'clone' || !cloneSource) return;
    const at =
      cloneOffset && pointer
        ? { x: pointer.x + cloneOffset.x, y: pointer.y + cloneOffset.y }
        : cloneSource;
    const { ctx, viewport } = this;
    const { dpr } = viewport;
    const x = this.deviceX(at.x + 0.5);
    const y = this.deviceY(at.y + 0.5);
    const cross = new Path2D();
    cross.moveTo(x - 7 * dpr, y);
    cross.lineTo(x + 7 * dpr, y);
    cross.moveTo(x, y - 7 * dpr);
    cross.lineTo(x, y + 7 * dpr);
    this.twoTone(ctx, cross);
  }

  /** The pixels the next stroke covers; once pixels are big, also the one under the pointer. */
  private ring(engine: PaintEngine, pointer: PixelPoint): void {
    const { ctx, viewport } = this;
    const { tool } = engine.settings;
    if (TOOL_INFO[tool].showsBrushPreview) {
      const nib = nibOf(engine.settings);
      const { x, y, width, height } = Brush.extentFor(nib.size);
      const left = this.deviceX(pointer.x + x);
      const top = this.deviceY(pointer.y + y);
      const w = this.deviceX(pointer.x + x + width) - left;
      const h = this.deviceY(pointer.y + y + height) - top;
      // Smaller than this it is noise; the crosshair says more.
      if (w >= 3 * viewport.dpr) {
        const path = new Path2D();
        if (nib.shape === 'square') path.rect(left + 0.5, top + 0.5, w - 1, h - 1);
        else if (nib.shape === 'slash' || nib.shape === 'backslash') {
          this.slantedRing(path, slantedNib(nib.shape, nib.size), left + w / 2, top + h / 2);
        } else {
          path.ellipse(left + w / 2, top + h / 2, (w - 1) / 2, (h - 1) / 2, 0, 0, Math.PI * 2);
        }
        this.twoTone(ctx, path);
      }
    }
    if (viewport.zoom >= PIXEL_GRID_ZOOM) {
      const left = this.deviceX(pointer.x);
      const top = this.deviceY(pointer.y);
      const cell = new Path2D();
      cell.rect(
        left + 0.5,
        top + 0.5,
        this.deviceX(pointer.x + 1) - left - 1,
        this.deviceY(pointer.y + 1) - top - 1,
      );
      this.twoTone(ctx, cell);
    }
  }

  /** The nib itself, turned: it touches the box of its size at two corners only. */
  private slantedRing(
    path: Path2D,
    { end, thickness }: ReturnType<typeof slantedNib>,
    x: number,
    y: number,
  ): void {
    const { scale } = this.viewport;
    // Across the nib, which is as long as it is high: half the thickness, each way.
    const side = (thickness / 2) * Math.SQRT1_2 * scale;
    const [ex, ey] = [end.x * scale, end.y * scale];
    const [sx, sy] = [side, end.y < 0 ? side : -side];
    path.moveTo(x - ex - sx, y - ey - sy);
    path.lineTo(x + ex - sx, y + ey - sy);
    path.lineTo(x + ex + sx, y + ey + sy);
    path.lineTo(x - ex + sx, y - ey + sy);
    path.closePath();
  }

  private twoTone(ctx: CanvasRenderingContext2D, path: Path2D): void {
    const { dpr } = this.viewport;
    ctx.strokeStyle = LIGHT;
    ctx.lineWidth = 2.5 * dpr;
    ctx.stroke(path);
    ctx.strokeStyle = DARK;
    ctx.lineWidth = dpr;
    ctx.stroke(path);
  }
}
