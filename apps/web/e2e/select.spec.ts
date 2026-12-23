import AxeBuilder from '@axe-core/playwright';
import type { AppPage, At } from './app.ts';
import { BLACK, RED, WHITE } from './app.ts';
import { expect, test } from './fixtures.ts';
import { picture } from './pictures.ts';

const BLUE = [0, 0, 255, 255];
const CLEAR = [0, 0, 0, 0];

/** White, 200 by 120, a red block from 20 to 60 and a blue one at the other end. */
async function openBlocks(app: AppPage) {
  await app.openFile({
    name: 'blocks.png',
    mimeType: 'image/png',
    buffer: await picture(app.page, {
      width: 200,
      height: 120,
      blocks: [
        { x: 20, y: 20, width: 40, height: 40, colour: 'rgb(255 0 0)' },
        { x: 120, y: 60, width: 40, height: 40, colour: 'rgb(0 0 255)' },
      ],
    }),
  });
  await expect.poll(() => app.size()).toEqual({ width: 200, height: 120 });
  await app.press('m');
}
const kind = (app: AppPage, name: string) =>
  app.page.locator('.options').getByRole('radio', { name, exact: true }).click();
const box = (app: AppPage, from: At, to: At) => app.drag([from, to]);

/** A picture from another app, in the page's paste or drop event. */
const hand = (app: AppPage, type: 'paste' | 'drop', base64: string, at: At = { x: 0, y: 0 }) =>
  app.page.evaluate(
    ({ type, base64, at }) => {
      const raw = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([raw], 'image.png', { type: 'image/png' }));
      const target = document.querySelector('.canvas')!;
      const event =
        type === 'paste'
          ? new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
          : new DragEvent('drop', {
              dataTransfer: data,
              bubbles: true,
              cancelable: true,
              clientX: at.x,
              clientY: at.y,
            });
      // Firefox gives a pasted event of a script an empty hand, whatever it was given.
      if (type === 'paste') Object.defineProperty(event, 'clipboardData', { value: data });
      target.dispatchEvent(event);
    },
    { type, base64, at },
  );
const green = async (app: AppPage, width: number, height: number) =>
  (await picture(app.page, { width, height, paper: 'rgb(0 255 0)', blocks: [] })).toString(
    'base64',
  );
const GREEN = [0, 255, 0, 255];

test('A marquee is lifted, moved, nudged and put down as one thing', async ({ app }) => {
  await openBlocks(app);
  await box(app, { x: 10, y: 10 }, { x: 70, y: 70 });
  await expect(app.page.getByTestId('region')).toHaveText(/^6[01] × 6[01]$/);
  expect(await app.undoDepth(), 'a marquee is no step').toBe(0);
  await expect(app.page, 'nor a change').not.toHaveTitle(/^• /);
  await box(app, { x: 40, y: 40 }, { x: 90, y: 40 });
  expect(await app.pixel(30, 30), 'Color 2 is left behind').toEqual(WHITE);
  expect(await app.shown({ x: 71, y: 30 })).toEqual(RED);
  expect(await app.shown({ x: 68, y: 30 })).toEqual(WHITE);
  await app.press('ArrowRight');
  await app.press('ArrowRight');
  await app.press('ArrowDown');
  await app.press('Enter');
  expect(await app.pixel(71, 30)).toEqual(WHITE);
  expect(await app.pixel(72, 30)).toEqual(RED);
  expect(await app.pixel(90, 20)).toEqual(WHITE);
  expect(await app.pixel(90, 21)).toEqual(RED);
  while ((await app.undoDepth()) > 0) await app.press('ControlOrMeta+z');
  expect(await app.pixel(30, 30)).toEqual(RED);
});

test('Floating content is resized by its handles; Shift keeps its shape', async ({ app }) => {
  await openBlocks(app);
  await hand(app, 'paste', await green(app, 40, 20));
  await expect(app.page.getByTestId('region')).toHaveText('40 × 20');
  // Centered: from 80, 50 to 120, 70.
  expect(await app.shown({ x: 81, y: 51 })).toEqual(GREEN);
  expect(await app.shown({ x: 78, y: 51 })).toEqual(WHITE);
  await box(app, { x: 119, y: 69 }, { x: 149, y: 99 });
  await expect(app.page.getByTestId('region')).toHaveText(/^(69|70|71) × (49|50|51)$/);
  expect(await app.shown({ x: 140, y: 90 })).toEqual(GREEN);
  await app.press('Escape');
  expect(await app.shown({ x: 100, y: 60 }), 'Escape drops it').toEqual(WHITE);
  expect(await app.pixel(130, 70)).toEqual(BLUE);

  await hand(app, 'paste', await green(app, 40, 20));
  await expect(app.page.getByTestId('region')).toHaveText('40 × 20');
  await app.drag(
    [
      { x: 119, y: 69 },
      { x: 159, y: 74 },
    ],
    'left',
    'Shift',
  );
  const region = app.page.getByTestId('region');
  await expect(region).not.toHaveText('40 × 20');
  const [width, height] = (await region.textContent())!.split(' × ').map(Number) as [
    number,
    number,
  ];
  expect(width).toBeGreaterThan(45);
  expect(Math.abs(width - height * 2)).toBeLessThanOrEqual(1);
});

test('An ellipse and a lasso take only what is inside them', async ({ app }) => {
  await openBlocks(app);
  await kind(app, 'Oval (ellipse)');
  await box(app, { x: 20, y: 20 }, { x: 59, y: 59 });
  await app.press('Delete');
  expect(await app.pixel(40, 40)).toEqual(WHITE);
  expect(await app.pixel(21, 21), 'the corner is outside').toEqual(RED);
  await app.press('ControlOrMeta+z');
  await app.press('Escape');

  await kind(app, 'Lasso');
  await app.drag([
    { x: 20, y: 20 },
    { x: 59, y: 20 },
    { x: 20, y: 59 },
    { x: 20, y: 20 },
  ]);
  // The ants follow the mask: they run along the slope and not round the box.
  const ants = async (at: At) => {
    const place = await app.where(at);
    return app.page.evaluate(async ({ x, y }) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const layer = document.querySelector<HTMLCanvasElement>('.layer.overlay')!;
      const rect = layer.getBoundingClientRect();
      const dpr = devicePixelRatio;
      const { data } = layer
        .getContext('2d')!
        .getImageData((x - rect.left - 6) * dpr, (y - rect.top - 6) * dpr, 12 * dpr, 12 * dpr);
      return data.some((v, i) => i % 4 === 3 && v > 0);
    }, place);
  };
  await app.page.mouse.move(2, 2);
  expect(await ants({ x: 40, y: 39 }), 'on the slope').toBe(true);
  expect(await ants({ x: 55, y: 55 }), 'at the corner of the box').toBe(false);
  await app.press('Delete');
  expect(await app.pixel(25, 25)).toEqual(WHITE);
  expect(await app.pixel(55, 55)).toEqual(RED);
});

test('Magic wand picks by color; Shift adds, Alt takes away', async ({ app }) => {
  await openBlocks(app);
  await kind(app, 'Magic wand');
  const apply = app.page.locator('.options').getByRole('button', { name: 'Make transparent' });
  await expect(apply).toBeDisabled();
  await expect(apply).toHaveAccessibleDescription('Select an area first');
  await app.click({ x: 40, y: 40 });
  await app.click({ x: 140, y: 80 }, 'left', 'Shift');
  await apply.click();
  expect(await app.pixel(40, 40)).toEqual(CLEAR);
  expect(await app.pixel(140, 80)).toEqual(CLEAR);
  expect(await app.pixel(100, 10)).toEqual(WHITE);
  // Nothing on the layer, and a checkerboard below it.
  expect(await app.shown({ x: 40, y: 40 })).toEqual(CLEAR);

  await app.press('ControlOrMeta+z');
  await app.press('Escape');
  await app.click({ x: 40, y: 40 });
  await app.click({ x: 140, y: 80 }, 'left', 'Shift');
  await app.click({ x: 40, y: 40 }, 'left', 'Alt');
  await app.menu('Edit', 'Make transparent');
  expect(await app.pixel(40, 40), 'taken away').toEqual(RED);
  expect(await app.pixel(140, 80)).toEqual(CLEAR);
});

test('Invert and select all', async ({ app }) => {
  await openBlocks(app);
  await box(app, { x: 20, y: 20 }, { x: 60, y: 60 });
  await app.press('ControlOrMeta+Shift+i');
  await app.press('Delete');
  expect(await app.pixel(40, 40)).toEqual(RED);
  expect(await app.pixel(140, 80)).toEqual(WHITE);
  await app.press('ControlOrMeta+a');
  await app.press('Backspace');
  expect(await app.pixel(40, 40)).toEqual(WHITE);
});

test('Copy and paste go through the real clipboard', async ({ app, context, browserName }) => {
  if (browserName === 'chromium') {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  }
  await openBlocks(app);
  await box(app, { x: 20, y: 20 }, { x: 60, y: 60 });
  await app.press('ControlOrMeta+c');
  await app.page.waitForTimeout(500);
  await expect(app.page.getByRole('alert')).toBeEmpty();
  await app.press('Escape');
  await app.press('ControlOrMeta+v');
  // At the middle again, as nothing is selected.
  await expect.poll(() => app.shown({ x: 100, y: 60 })).toEqual(RED);
  await expect(app.page.getByTestId('region')).toHaveText(/^4[01] × 4[01]$/);
  expect(await app.size()).toEqual({ width: 200, height: 120 });
  await app.press('Escape');

  await box(app, { x: 20, y: 20 }, { x: 60, y: 60 });
  await app.press('ControlOrMeta+x');
  await expect.poll(() => app.pixel(40, 40), 'cut leaves Color 2').toEqual(WHITE);
});

test('Two fingers beside a pasted picture zoom and do not land it', async ({ app }) => {
  await openBlocks(app);
  await hand(app, 'paste', await green(app, 40, 40));
  await expect.poll(() => app.shown({ x: 100, y: 60 })).toEqual(GREEN);
  const fingers = async (...steps: readonly [type: string, id: number, x: number][]) => {
    const { x, y } = await app.where({ x: 0, y: 10 });
    await app.canvas.evaluate(
      (host, { steps, x, y }) => {
        for (const [type, pointerId, dx] of steps) {
          const place = { clientX: x + dx, clientY: y, bubbles: true, cancelable: true };
          host.dispatchEvent(new PointerEvent(type, { pointerId, pointerType: 'touch', ...place }));
        }
      },
      { steps, x, y },
    );
  };
  const steps = await app.undoDepth();
  await fingers(['pointerdown', 11, 10], ['pointerdown', 12, 30], ['pointermove', 12, 40]);
  await fingers(['pointerup', 12, 40], ['pointerup', 11, 10]);
  await expect(app.page.getByTestId('region')).toHaveText('40 × 40');
  expect(await app.undoDepth()).toBe(steps);
  await fingers(['pointerdown', 11, 10], ['pointerup', 11, 10]);
  expect(await app.undoDepth(), 'a tap lands it').toBe(steps + 1);
});

test('A pasted picture floats, and only Paste and fit makes room', async ({ app }) => {
  await openBlocks(app);
  await hand(app, 'paste', await green(app, 300, 40));
  await expect.poll(() => app.shown({ x: 100, y: 60 })).toEqual(GREEN);
  expect(await app.size()).toEqual({ width: 200, height: 120 });
  await app.press('Enter');
  expect(await app.size(), 'cut off at the edge').toEqual({ width: 200, height: 120 });
  await app.press('ControlOrMeta+z');

  const bytes = await green(app, 300, 40);
  await app.page.evaluate((base64) => {
    const raw = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const blob = new Blob([raw], { type: 'image/png' });
    // What another app has put there.
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        read: () =>
          Promise.resolve([{ types: ['image/png'], getType: () => Promise.resolve(blob) }]),
      },
    });
  }, bytes);
  await app.press('ControlOrMeta+Shift+v');
  await expect.poll(async () => (await app.size()).width).toBeGreaterThanOrEqual(300);
  await app.press('Enter');
  expect((await app.size()).width).toBeGreaterThanOrEqual(300);
});

test("What another app copied is pasted with the browser's own key", async ({
  app,
  context,
  browserName,
}) => {
  // The real clipboard and the real key: `hand` above only makes the event.
  if (browserName === 'chromium') await context.grantPermissions(['clipboard-write']);
  await openBlocks(app);
  await app.page.evaluate(
    (base64) => {
      const raw = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const png = new Blob([raw], { type: 'image/png' });
      const copy = () =>
        void navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]).then(() => {
          document.body.dataset['copied'] = 'yes';
        });
      window.addEventListener('keydown', copy, { once: true });
    },
    await green(app, 40, 20),
  );
  await app.press('F9');
  await expect(app.page.locator('body')).toHaveAttribute('data-copied', 'yes');
  await app.press('ControlOrMeta+v');
  await expect(app.page.getByTestId('region')).toHaveText('40 × 20');
  expect(await app.shown({ x: 100, y: 60 })).toEqual(GREEN);
});

test('Pasting with no picture on the clipboard says so', async ({ app }) => {
  await app.page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/plain', 'words');
    document
      .querySelector('.canvas')!
      .dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
  });
  await expect(app.page.getByRole('alert')).toContainText('no picture on the clipboard');
});

test('A dropped picture lands under the pointer and makes room', async ({ app }) => {
  await openBlocks(app);
  await hand(app, 'drop', await green(app, 60, 60), await app.where({ x: 190, y: 60 }));
  await expect.poll(() => app.shown({ x: 185, y: 60 })).toEqual(GREEN);
  await app.press('Enter');
  const { width } = await app.size();
  expect(width, 'grown to the right').toBeGreaterThanOrEqual(218);
  expect(width).toBeLessThan(224);
});

test('Crop to the box, and to the shape of a lasso', async ({ app }) => {
  await openBlocks(app);
  await box(app, { x: 20, y: 20 }, { x: 60, y: 60 });
  await app.press('ControlOrMeta+k');
  const { width, height } = await app.size();
  expect(width).toBeLessThanOrEqual(41);
  expect(height).toBeLessThanOrEqual(41);
  expect(await app.pixel(0, 0)).toEqual(RED);
  await app.press('ControlOrMeta+z');
  expect(await app.size()).toEqual({ width: 200, height: 120 });

  await kind(app, 'Lasso');
  await app.drag([
    { x: 20, y: 20 },
    { x: 59, y: 20 },
    { x: 20, y: 59 },
    { x: 20, y: 20 },
  ]);
  await app.press('ControlOrMeta+k');
  expect(await app.pixel(3, 3)).toEqual(RED);
  expect(await app.pixel(36, 36)).toEqual(CLEAR);
  await app.press('ControlOrMeta+a');
  await app.press('ControlOrMeta+k');
  await expect(app.page.getByRole('alert')).toContainText('nothing to crop away');
});

test('Trim cuts the plain border, and says when there is none', async ({ app }) => {
  await openBlocks(app);
  await app.press('ControlOrMeta+Alt+k');
  expect(await app.size()).toEqual({ width: 140, height: 80 });
  expect(await app.pixel(0, 0)).toEqual(RED);
  await app.menu('Image', 'Clear image');
  await app.press('ControlOrMeta+Alt+k');
  await expect(app.page.getByRole('alert')).toContainText('nothing to trim');
  expect(await app.size()).toEqual({ width: 140, height: 80 });
});

test('Remove background clears the paper, and says when there is none', async ({ app }) => {
  await openBlocks(app);
  await app.menu('Image', 'Remove background');
  expect(await app.pixel(0, 0)).toEqual(CLEAR);
  expect(await app.pixel(40, 40)).toEqual(RED);
  await app.press('ControlOrMeta+z');
  await app.menu('Image', 'Clear image');
  await app.menu('Image', 'Remove background');
  await expect(app.page.getByRole('alert')).toContainText('no plain background');
  expect(await app.pixel(0, 0)).toEqual(WHITE);
});

/** Two red frames on white, with white inside, after Remove background. */
async function openFrames(app: AppPage) {
  const frame = (x: number) => [
    { x, y: 20, width: 60, height: 60, colour: 'rgb(255 0 0)' },
    { x: x + 10, y: 30, width: 40, height: 40, colour: '#fff' },
  ];
  await app.openFile({
    name: 'frames.png',
    mimeType: 'image/png',
    buffer: await picture(app.page, {
      width: 200,
      height: 120,
      blocks: [...frame(20), ...frame(120)],
    }),
  });
  await expect.poll(() => app.size()).toEqual({ width: 200, height: 120 });
  await app.menu('Image', 'Remove background');
}
const areas = (app: AppPage) => app.page.getByRole('group', { name: 'Closed-in areas' });
/** What lies over the picture at the middle of a canvas pixel. */
const marked = async (app: AppPage, at: At): Promise<boolean> => {
  await app.frame();
  const place = await app.where(at);
  return app.page.evaluate(({ x, y }) => {
    const layer = document.querySelector<HTMLCanvasElement>('.layer.overlay')!;
    const box = layer.getBoundingClientRect();
    const dpr = window.devicePixelRatio;
    const { data } = layer
      .getContext('2d')!
      .getImageData(Math.floor((x - box.left) * dpr), Math.floor((y - box.top) * dpr), 1, 1);
    return data[3]! > 0;
  }, place);
};

test('Remove background asks about closed-in areas, and clears them in the same step', async ({
  app,
}) => {
  await openFrames(app);
  await expect(areas(app).getByRole('status')).toHaveText(
    '2 closed-in areas have the background color too',
  );
  expect(await app.pixel(50, 50)).toEqual(WHITE);
  expect(await marked(app, { x: 50, y: 50 })).toBe(true);
  expect(await marked(app, { x: 25, y: 25 })).toBe(false);
  expect(await marked(app, { x: 100, y: 5 })).toBe(false);
  await areas(app).getByRole('button', { name: 'Clear them too' }).click();
  await expect(areas(app)).toBeHidden();
  expect(await app.pixel(50, 50)).toEqual(CLEAR);
  expect(await app.pixel(150, 50)).toEqual(CLEAR);
  expect(await app.pixel(25, 25)).toEqual(RED);
  expect(await app.undoDepth()).toBe(1);
  await app.press('ControlOrMeta+z');
  expect(await app.pixel(50, 50)).toEqual(WHITE);
  expect(await app.pixel(1, 1)).toEqual(WHITE);
});

test('A tap on a marked area clears that one; a drag there is a stroke', async ({ app }) => {
  await openFrames(app);
  await app.press('p');
  await app.click({ x: 50, y: 50 });
  expect(await app.pixel(50, 50)).toEqual(CLEAR);
  expect(await app.pixel(150, 50)).toEqual(WHITE);
  expect(await app.undoDepth()).toBe(1);
  await expect(areas(app).getByRole('status')).toHaveText(
    '1 closed-in area has the background color too',
  );
  // An area that is gone is a place to draw like any other, and so is a drag.
  await app.drag([
    { x: 140, y: 50 },
    { x: 160, y: 50 },
  ]);
  expect(await app.pixel(150, 50)).toEqual(BLACK);
  expect(await app.pixel(150, 60)).toEqual(WHITE);
  await expect(areas(app)).toBeHidden();
  expect(await app.undoDepth()).toBe(2);
});

test('Closed-in areas are kept by the button, Escape, undo and the next edit', async ({ app }) => {
  await openFrames(app);
  const after = await app.page.evaluate(() => window.__webpaintTest!.fingerprint());
  await areas(app).getByRole('button', { name: 'Keep them' }).click();
  await expect(areas(app)).toBeHidden();
  expect(await marked(app, { x: 50, y: 50 })).toBe(false);
  const again = async () => {
    await app.press('ControlOrMeta+z');
    await app.menu('Image', 'Remove background');
    await expect(areas(app)).toBeVisible();
  };
  await again();
  await app.press('Escape');
  await expect(areas(app)).toBeHidden();
  expect(await app.page.evaluate(() => window.__webpaintTest!.fingerprint())).toBe(after);
  await again();
  await app.press('ControlOrMeta+z');
  await expect(areas(app)).toBeHidden();
  await app.menu('Image', 'Remove background');
  await app.menu('Image', 'Invert colors');
  await expect(areas(app)).toBeHidden();
});

test('On a phone the panel fits, clear of the options, and a finger hits a small area', async ({
  app,
}) => {
  await openFrames(app);
  await app.press('ControlOrMeta+z');
  await app.page.setViewportSize({ width: 390, height: 844 });
  // The page learns of its new width a frame later, and folds them then.
  await expect(app.page.locator('.options')).toBeHidden();
  await app.press('b');
  await expect(app.page.locator('.options')).toBeVisible();
  await app.page.getByRole('menuitem', { name: 'Menu', exact: true }).click();
  const all = app.page.getByRole('menu').first();
  await all.getByText('Image', { exact: true }).click();
  await app.page.getByText('Remove background', { exact: true }).click();
  await expect(areas(app)).toBeVisible();
  await expect(app.page.locator('.options')).toBeHidden();
  const { x, y, width, height } = (await areas(app).boundingBox())!;
  expect(x).toBeGreaterThanOrEqual(0);
  expect(x + width).toBeLessThanOrEqual(390);
  const { violations } = await new AxeBuilder({ page: app.page }).analyze();
  expect(violations).toEqual([]);
  for (const button of await areas(app).getByRole('button').all()) {
    const box = (await button.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(36);
    expect(box.y + box.height).toBeLessThanOrEqual(y + height);
  }
  // Eight pixels beside the area is still a finger on it.
  const edge = await app.where({ x: 30, y: 50 });
  await app.canvas.evaluate((host, at) => {
    for (const type of ['pointerdown', 'pointerup']) {
      host.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 7,
          pointerType: 'touch',
          isPrimary: true,
          clientX: at.x - 8,
          clientY: at.y,
          bubbles: true,
          cancelable: true,
        }),
      );
    }
  }, edge);
  expect(await app.pixel(50, 50)).toEqual(CLEAR);
  expect(await app.pixel(150, 50)).toEqual(WHITE);
});

test('Snap to grid pulls a marquee onto the grid', async ({ app }) => {
  await openBlocks(app);
  await app.press('ControlOrMeta+a');
  await app.press('Delete');
  await app.press('Escape');
  await app.page.getByRole('button', { name: '#ff0000' }).click({ button: 'right' });
  const corners = async () => {
    await box(app, { x: 18, y: 18 }, { x: 46, y: 46 });
    await app.press('Delete');
    await app.press('Escape');
    const out = [];
    for (const n of [15, 16, 17, 18, 47, 48])
      out.push((await app.pixel(n, 30))!.join() === RED.join());
    await app.press('ControlOrMeta+z');
    return out;
  };
  expect((await corners()).slice(0, 4), 'off').toEqual([false, false, false, true]);
  await app.press("ControlOrMeta+Shift+'");
  expect(await corners(), 'on, 16 px').toEqual([false, true, true, true, true, false]);
});

test('Flip, rotate and resize', async ({ app }) => {
  await openBlocks(app);
  await app.menu('Image', 'Flip horizontal');
  expect(await app.pixel(160, 40)).toEqual(RED);
  await app.menu('Image', 'Flip vertical');
  expect(await app.pixel(160, 80)).toEqual(RED);
  await app.menu('Image', 'Rotate 180°');
  expect(await app.pixel(40, 40)).toEqual(RED);
  await app.press('ControlOrMeta+]');
  expect(await app.size()).toEqual({ width: 120, height: 200 });
  expect(await app.pixel(80, 40), 'the top left goes to the top right').toEqual(RED);
  await app.press('ControlOrMeta+[');
  expect(await app.pixel(40, 40)).toEqual(RED);
  expect(await app.undoDepth()).toBe(5);

  await app.press('ControlOrMeta+Alt+r');
  const dialog = app.page.getByRole('dialog', { name: 'Image size' });
  await dialog.getByRole('textbox', { name: 'Width' }).fill('100');
  await dialog.getByRole('button', { name: 'Apply' }).click();
  expect(await app.size()).toEqual({ width: 100, height: 60 });
  expect(await app.pixel(20, 20)).toEqual(RED);
  expect(await app.undoDepth()).toBe(6);
});

test('A signature is drawn, kept, put on the page in Color 1 and deleted', async ({ app }) => {
  const { page } = app;
  await openBlocks(app);
  await page.getByRole('button', { name: '#0000ff' }).click();
  await app.press('ControlOrMeta+Alt+s');
  const dialog = page.getByRole('dialog', { name: 'Signature' });
  const pad = (await dialog.getByRole('img', { name: 'Sign here' }).boundingBox())!;
  await page.mouse.move(pad.x + 40, pad.y + 100);
  await page.mouse.down();
  for (let i = 1; i <= 20; i += 1) {
    await page.mouse.move(pad.x + 40 + i * 15, pad.y + 75 + 40 * Math.sin(i));
  }
  await page.mouse.up();
  await dialog.getByRole('checkbox', { name: 'Keep it in this browser for next time' }).check();
  await dialog.getByRole('button', { name: 'Insert', exact: true }).click();
  await expect(dialog).toBeHidden();
  const region = page.getByTestId('region');
  await expect(region).toHaveText(/ × /);
  const [width] = (await region.textContent())!.split(' × ').map(Number) as [number];
  expect(width, 'at most 40% of the canvas').toBeLessThanOrEqual(80);
  expect(await app.size(), 'and it never makes the page larger').toEqual({
    width: 200,
    height: 120,
  });
  await app.press('Enter');
  expect(await app.undoDepth()).toBe(1);

  await app.press('ControlOrMeta+Alt+s');
  await expect(dialog.getByRole('button', { name: 'Insert signature 1' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Delete signature 1' }).click();
  await app.press('Escape');
  await app.press('ControlOrMeta+Alt+s');
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(300);
  await expect(dialog.getByRole('button', { name: 'Insert signature 1' })).toHaveCount(0);

  // A photo with nothing on it.
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Import image…' }).click();
  await (
    await chooser
  ).setFiles({
    name: 'blank.png',
    mimeType: 'image/png',
    buffer: await picture(page, { width: 100, height: 60, blocks: [] }),
  });
  await expect(dialog.getByRole('alert')).toContainText('No signature found');
});

test('A signature that is still being kept is in the list when the dialog opens', async ({
  app,
}) => {
  const { page } = app;
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage as (...args: unknown[]) => void;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest) {
      const isSlow = (message as { call?: string }).call === 'encodeImage';
      setTimeout(() => post.call(this, message, ...rest), isSlow ? 1500 : 0);
    };
  });
  await page.reload();
  await app.open();
  await app.press('ControlOrMeta+Alt+s');
  const dialog = page.getByRole('dialog', { name: 'Signature' });
  const pad = (await dialog.getByRole('img', { name: 'Sign here' }).boundingBox())!;
  await page.mouse.move(pad.x + 40, pad.y + 60);
  await page.mouse.down();
  await page.mouse.move(pad.x + 200, pad.y + 100, { steps: 5 });
  await page.mouse.up();
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Insert', exact: true }).click();
  await app.press('Enter');
  await app.press('ControlOrMeta+Alt+s');
  await expect(dialog.getByRole('button', { name: 'Insert signature 1' })).toBeVisible();
});

test('A paste goes to the corner of the selection, or to the middle', async ({ app }) => {
  await openBlocks(app);
  await box(app, { x: 100, y: 40 }, { x: 180, y: 100 });
  await hand(app, 'paste', await green(app, 20, 10));
  await expect(app.page.getByTestId('region')).toHaveText('20 × 10');
  expect(await app.shown({ x: 102, y: 42 })).toEqual(GREEN);
  expect(await app.shown({ x: 125, y: 45 })).toEqual(WHITE);
  await app.press('Escape');
  await hand(app, 'paste', await green(app, 20, 10));
  await expect(app.page.getByTestId('region')).toHaveText('20 × 10');
  expect(await app.shown({ x: 92, y: 57 }), '200 × 120 has its middle at 100, 60').toEqual(GREEN);
});

test('Mod, Alt and C copies all of it, whatever is selected', async ({
  app,
  context,
  browserName,
}) => {
  if (browserName === 'chromium') await context.grantPermissions(['clipboard-write']);
  await openBlocks(app);
  await box(app, { x: 20, y: 20 }, { x: 60, y: 60 });
  await app.press('ControlOrMeta+Alt+c');
  await app.page.waitForTimeout(500);
  await expect(app.page.getByRole('alert')).toBeEmpty();
  await app.press('Escape');
  await app.press('ControlOrMeta+v');
  await expect(app.page.getByTestId('region')).toHaveText('200 × 120');
});

test('A drop at the edge or beside the picture still lands on it', async ({ app }) => {
  await openBlocks(app);
  const { x, y } = await app.where({ x: 199, y: 119 });
  await hand(app, 'drop', await green(app, 30, 30), { x: x + 150, y: y + 60 });
  await expect(app.page.getByTestId('region')).toHaveText('30 × 30');
  await app.press('Enter');
  const { width, height } = await app.size();
  let found = 0;
  for (let px = 5; px < width; px += 10) {
    for (let py = 5; py < height; py += 10) {
      if ((await app.pixel(px, py))!.join() === GREEN.join()) found += 1;
    }
  }
  expect(found).toBeGreaterThan(3);
});

test('The signature dialog: three ways in, a photo, and ink that can be seen', async ({ app }) => {
  const { page } = app;
  await openBlocks(app);
  const dialog = page.getByRole('dialog', { name: 'Signature' });
  const importPhoto = async (paper: string, ink: string, wide = 120, high = 10) => {
    const chooser = page.waitForEvent('filechooser');
    await dialog.getByRole('button', { name: 'Import image…' }).click();
    await (
      await chooser
    ).setFiles({
      name: 'photo.png',
      mimeType: 'image/png',
      buffer: await picture(page, {
        width: 200,
        height: 80,
        paper,
        blocks: [{ x: 10, y: 5, width: wide, height: high, colour: ink }],
      }),
    });
  };
  await app.menu('Tools', 'Signature…');
  await importPhoto('rgb(240 240 240)', 'rgb(20 20 20)', 180, 70);
  await expect(dialog.getByRole('alert')).toContainText('Most of that picture is dark');
  await app.press('Escape');

  // White ink is no ink on paper.
  await page.getByRole('button', { name: '#FFFFFF', exact: true }).click();
  await page.getByRole('button', { name: 'Signature', exact: true }).click();
  await dialog.getByRole('checkbox', { name: 'Keep it in this browser for next time' }).check();
  await importPhoto('rgb(240 240 240)', 'rgb(30 30 60)');
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('region')).toHaveText(/ × /);
  await app.press('Enter');
  let black = 0;
  for (let x = 100; x < 200; x += 4) {
    for (let y = 100; y < 120; y += 1) {
      if ((await app.pixel(x, y))!.join() === BLACK.join()) black += 1;
    }
  }
  expect(black).toBeGreaterThan(5);

  // Kept in the browser, for another day.
  await app.save('project');
  await app.open();
  await app.press('ControlOrMeta+Alt+s');
  const kept = dialog.getByRole('button', { name: 'Insert signature 1' });
  await expect(kept).toBeVisible();
  await kept.click();
  await expect(page.getByTestId('region')).toHaveText(/ × /);
});
