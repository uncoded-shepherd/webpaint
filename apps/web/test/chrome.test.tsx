import { Bitmap, PaintEngine, SHAPE_KINDS, SHAPE_NAMES, WHITE } from '@app/engine';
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

const buttons = (host: HTMLElement) => [
  ...host.querySelectorAll<HTMLButtonElement>('.tools button'),
];
const named = (host: HTMLElement, name: string) =>
  buttons(host).find((button) => button.getAttribute('aria-label') === name)!;

describe('The rail', () => {
  const click = (button: HTMLElement) =>
    act(async () => {
      button.click();
    });

  it('Has at most 15 buttons, in groups of at most 6, with Arrow beside Shapes', async () => {
    const { host } = await mountApp();
    expect(buttons(host).length).toBeLessThanOrEqual(15);
    for (const group of host.querySelectorAll('.tool-group')) {
      expect(group.children.length).toBeLessThanOrEqual(6);
    }
    expect(named(host, 'Shapes').nextElementSibling).toBe(named(host, 'Arrow'));
  });

  it('Shapes wears one icon whatever was drawn last, and shows all 15 at the first click', async () => {
    const { host, editor } = await mountApp();
    const face = () => named(host, 'Shapes').innerHTML;
    const before = face();
    act(() => {
      editor.store.setOptionsOpen(false);
    });
    await click(named(host, 'Shapes'));
    const shapes = [...host.querySelectorAll<HTMLInputElement>('.shapes input')];
    expect(shapes.map((input) => input.getAttribute('aria-label'))).toEqual(
      SHAPE_KINDS.map((kind) => SHAPE_NAMES[kind]),
    );
    for (const input of shapes) {
      const name = input.getAttribute('aria-label');
      expect(input.closest('label')?.title).toBe(name);
      await click(input);
      expect(input.checked, 'the one in use is marked').toBe(true);
      expect(face(), String(name)).toBe(before);
      expect(named(host, 'Arrow').getAttribute('aria-pressed')).toBe(String(name === 'Arrow'));
      expect(named(host, 'Shapes').getAttribute('aria-pressed')).toBe(String(name !== 'Arrow'));
    }
  });

  it('A tool with more behind it has a corner mark, and its tooltip says what', async () => {
    const { host } = await mountApp();
    const marked = buttons(host).filter((button) => button.classList.contains('has-choices'));
    expect(marked.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Pencil',
      'Brush',
      'Highlighter',
      'Clone',
      'Shapes',
      'Select',
    ]);
    for (const button of marked) expect(button.title).toMatch(/(: .+, |Also: )/);
    expect(named(host, 'Shapes').title).toMatch(/^Shapes \(U\. 15 shapes/);
    expect(named(host, 'Spray can').title).toMatch(/^Spray can \(Y\./);
    expect(named(host, 'Arrow').title).toBe('Arrow (A)');
  });
});

describe('Icons say what they are', () => {
  const press = (key: string) =>
    act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
  const heads = (host: HTMLElement) =>
    [...host.querySelectorAll('.options legend')].map((legend) =>
      [...legend.childNodes].map(({ textContent }) => textContent),
    );

  it('A row of icons names the chosen one beside its label, a row of words does not', async () => {
    const { host, store } = await mountApp();
    await act(async () => {
      store.selectTool('brush');
      store.updateSettings({ brushShape: 'slash', smoothEdges: false });
    });
    expect(heads(host)).toEqual([
      ['Tip', 'Calligraphy, leaning right'],
      ['Edges', 'Hard pixels'],
    ]);
    await act(async () => {
      store.selectTool('clone');
    });
    expect(heads(host)).toEqual([['Mode'], ['Edge']]);
  });

  it('The modes of Select have a word below the icon and a name that has the word', async () => {
    const { host, store } = await mountApp();
    await act(async () => {
      store.selectTool('select');
      store.updateSettings({ selectionKind: 'instantAlpha' });
    });
    expect(heads(host)).toEqual([['Mode', 'Magic wand']]);
    const modes = [...host.querySelectorAll('.options .choice-item')];
    expect(modes.map((mode) => mode.textContent)).toEqual(['Box', 'Oval', 'Lasso', 'Wand']);
    expect(
      modes.map((mode) => [
        mode.getAttribute('title'),
        mode.querySelector('input')!.getAttribute('aria-label'),
      ]),
    ).toEqual([
      ['Rectangle', 'Box (rectangle)'],
      ['Ellipse', 'Oval (ellipse)'],
      ['Lasso', 'Lasso'],
      ['Magic wand', 'Magic wand'],
    ]);
  });

  it('Make transparent waits in the panel of the wand and says for what', async () => {
    const { host, store } = await mountApp();
    const button = () =>
      [...host.querySelectorAll<HTMLButtonElement>('.options .button')].find(
        ({ textContent }) => textContent === 'Make transparent',
      );
    await act(async () => {
      store.selectTool('select');
    });
    expect(button(), 'a box says nothing of colors').toBeUndefined();
    await act(async () => {
      store.updateSettings({ selectionKind: 'instantAlpha' });
    });
    expect(button()!.disabled).toBe(true);
    const reason = document.getElementById(button()!.getAttribute('aria-describedby')!);
    expect(reason?.textContent).toBe('Select an area first');
    await act(async () => {
      store.noteVisualChange(store.engine.selectInstantAlpha({ x: 5, y: 5 }));
    });
    expect(button()!.disabled).toBe(false);
    expect(host.textContent).not.toContain('Select an area first');
    await act(async () => {
      button()!.click();
    });
    expect(store.engine.canvas.data[3], 'clear').toBe(0);
  });

  it('A key that arms another tool names it for a moment, a click does not', async () => {
    const { host } = await mountApp();
    const wait = (ms: number) =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
      });
    const note = host.querySelector('.tool-note')!;
    expect(note.getAttribute('role')).toBe('status');
    const heard: string[] = [];
    const watch = new MutationObserver(() => {
      if (note.textContent) heard.push(note.textContent);
    });
    watch.observe(note, { childList: true, characterData: true, subtree: true });
    await press('m');
    expect(note.textContent).toBe('Select: Rectangle');
    await press('m');
    await wait(800);
    expect(note.textContent, 'long enough to read').toBe('Select: Rectangle');
    await wait(700);
    expect(note.textContent).toBe('');
    expect(heard, 'said once').toEqual(['Select: Rectangle']);

    for (const [key, name] of [
      ['u', 'Shapes: Rectangle'],
      ['a', 'Arrow'],
      ['f', 'Soften'],
      ['c', 'Clone'],
      ['y', 'Spray can'],
    ] as const) {
      await press(key);
      expect(note.textContent).toBe(name);
    }
    await wait(1500);
    await act(async () => {
      named(host, 'Pencil').click();
    });
    expect(note.textContent).toBe('');
    await press('x');
    expect(note.textContent, 'not a tool').toBe('');
    watch.disconnect();
  });
});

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
