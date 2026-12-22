import { Bitmap, PaintEngine, WHITE } from '@app/engine';
import { Profiler, act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.tsx';
import { Editor, EditorContext } from '../src/editor.ts';
import { createEditorStore } from '../src/state/editorStore.ts';
import { StoreContext } from '../src/state/storeContext.ts';

// jsdom has no canvas and no layout. The app has to draw into nothing here; the
// pixels are proven in e2e/drawing.
const blankContext = new Proxy(
  {},
  { get: (target, key) => Reflect.get(target, key) ?? (() => undefined), set: () => true },
);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'Path2D',
    class {
      rect() {}
      moveTo() {}
      lineTo() {}
      ellipse() {}
    },
  );
  vi.stubGlobal(
    'ImageData',
    class {
      constructor(
        readonly data: Uint8ClampedArray,
        readonly width: number,
        readonly height: number,
      ) {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(blankContext as never);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 200, 200),
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200);
});

async function mountApp() {
  const store = createEditorStore(
    new PaintEngine(new Bitmap(100, 100, WHITE), { settings: { tool: 'pencil' } }),
  );
  const editor = new Editor(store);
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  let renders = 0;
  await act(async () => {
    createRoot(host).render(
      <StoreContext value={store}>
        <EditorContext value={editor}>
          <Profiler id="app" onRender={() => (renders += 1)}>
            <App />
          </Profiler>
        </EditorContext>
      </StoreContext>,
    );
  });
  const canvas = host.querySelector<HTMLElement>('.canvas')!;
  const point = async (type: string, x: number, y: number, init: PointerEventInit = {}) => {
    await act(async () => {
      canvas.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 1,
          pointerType: 'mouse',
          bubbles: true,
          clientX: x,
          clientY: y,
          ...init,
        }),
      );
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
  };
  return {
    store,
    editor,
    host,
    point,
    rendersDuring: async (work: () => Promise<void>) => {
      const before = renders;
      await work();
      return renders - before;
    },
  };
}

describe('React and the pointer', () => {
  it('Moving the pointer renders nothing', async () => {
    const { point, rendersDuring, host } = await mountApp();
    const count = await rendersDuring(async () => {
      for (let i = 0; i < 20; i++) await point('pointermove', 60 + i, 80);
    });
    expect(count, 'the chrome hears of every pointer move').toBe(0);
    expect(host.querySelector('[data-testid=pointer]')?.textContent, 'yet the readout moves').toBe(
      '29, 30',
    );
  });

  it('A stroke renders when it starts and when it lands, not while it is drawn', async () => {
    const { point, rendersDuring, store } = await mountApp();
    await point('pointerdown', 60, 80, { button: 0, buttons: 1 });
    const during = await rendersDuring(async () => {
      for (let i = 0; i < 20; i++) await point('pointermove', 61 + i, 80, { buttons: 1 });
    });
    expect(during).toBe(0);
    const after = await rendersDuring(() => point('pointerup', 80, 80, { button: 0 }));
    expect(after, 'the count works: undo has to light up').toBeGreaterThan(0);
    expect(store.engine.undoStack.undoCount).toBe(1);
  });

  it('Zooming and panning render nothing', async () => {
    const { editor, rendersDuring, host } = await mountApp();
    const count = await rendersDuring(async () => {
      await act(async () => {
        editor.view.zoomIn();
        editor.view.panBy(10, 10);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
    });
    expect(count).toBe(0);
    expect(host.querySelector('[data-testid=zoom]')?.textContent).toBe('200%');
  });
});

describe('Select and the saved mark', () => {
  it('A press beside floating content lands it, which is a change', async () => {
    const { store, point } = await mountApp();
    await act(async () => {
      store.selectTool('select');
      store.noteChange(store.engine.paste(new Bitmap(10, 10, WHITE)));
      store.markSaved();
    });
    await point('pointerdown', 60, 60, { button: 0, buttons: 1 });
    await point('pointerup', 60, 60, { button: 0 });
    expect(store.engine.floating).toBeNull();
    expect(store.getState().isUnsaved).toBe(true);
  });

  it('A marquee alone is not a change', async () => {
    const { store, point } = await mountApp();
    await act(async () => {
      store.selectTool('select');
    });
    await point('pointerdown', 60, 60, { button: 0, buttons: 1 });
    await point('pointermove', 90, 90, { buttons: 1 });
    await point('pointerup', 90, 90, { button: 0 });
    expect(store.getState().hasSelection).toBe(true);
    expect(store.getState().isUnsaved).toBe(false);
  });
});
