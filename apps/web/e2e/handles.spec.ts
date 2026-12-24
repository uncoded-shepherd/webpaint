import type { AppPage } from './app.ts';
import { BLACK, RED, WHITE } from './app.ts';
import { expect, test } from './fixtures.ts';

const BLUE: readonly [number, number, number, number] = [0, 0, 255, 255];
const NAMES = {
  right: 'Resize canvas: right edge',
  bottom: 'Resize canvas: bottom edge',
  corner: 'Resize canvas: bottom right corner',
} as const;
type Which = keyof typeof NAMES;

const handle = (app: AppPage, which: Which) =>
  app.page.getByRole('button', { name: NAMES[which], exact: true });

/** A new picture of this size at a zoom, Color 1 red and Color 2 blue. */
async function start(
  app: AppPage,
  width: number,
  height: number,
  zoomKeys: string[] = [],
  isPhone = false,
) {
  const { page } = app;
  await app.press('Alt+n');
  const dialog = page.getByRole('dialog', { name: 'New picture' });
  await dialog.getByRole('textbox', { name: 'Width' }).fill(String(width));
  await dialog.getByRole('textbox', { name: 'Height' }).fill(String(height));
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect.poll(() => app.size()).toEqual({ width, height });
  // A phone keeps the palette in a panel: there the colors stay black and white.
  if (!isPhone) {
    await page.getByRole('button', { name: '#ff0000' }).click();
    await page.getByRole('button', { name: '#0000ff' }).click({ button: 'right' });
  }
  await app.press('p');
  await app.press('ControlOrMeta+0');
  for (const key of zoomKeys) await app.press(key);
  await app.frame();
}

/** The middle of a handle, in the window. */
async function middleOf(app: AppPage, which: Which) {
  await app.frame();
  const box = (await handle(app, which).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Drag a handle by window pixels. `during` runs before the button is let go. */
async function pull(
  app: AppPage,
  which: Which,
  dx: number,
  dy: number,
  { shift = false, during }: { shift?: boolean; during?: () => Promise<void> } = {},
) {
  const { mouse, keyboard } = app.page;
  const at = await middleOf(app, which);
  await mouse.move(at.x, at.y);
  if (shift) await keyboard.down('Shift');
  await mouse.down();
  await mouse.move(at.x + dx / 2, at.y + dy / 2);
  await mouse.move(at.x + dx, at.y + dy);
  await during?.();
  await mouse.up();
  if (shift) await keyboard.up('Shift');
}

/** Each handle lies wholly beside the picture, and is big enough to hit. */
async function besideThePicture(app: AppPage, least: number) {
  await app.frame();
  const sheet = (await app.page.locator('.sheet').boundingBox())!;
  const right = sheet.x + sheet.width;
  const bottom = sheet.y + sheet.height;
  for (const which of ['right', 'bottom', 'corner'] as const) {
    const box = (await handle(app, which).boundingBox())!;
    expect(box.width, which).toBeGreaterThanOrEqual(least);
    expect(box.height, which).toBeGreaterThanOrEqual(least);
    const isBeside = box.x >= right - 0.5 || box.y >= bottom - 0.5;
    expect(isBeside, `${which} is off the picture`).toBe(true);
    if (which !== 'bottom') expect(box.x, which).toBeGreaterThanOrEqual(right - 0.5);
    if (which !== 'right') expect(box.y, which).toBeGreaterThanOrEqual(bottom - 0.5);
  }
}

const sizeShown = (app: AppPage) => app.page.getByTestId('canvas-size');

test('The corner makes the canvas bigger in one step, the old pixels in place and the new room in Color 2', async ({
  app,
}) => {
  await start(app, 400, 300);
  await besideThePicture(app, 24);
  for (const at of [
    { x: 0, y: 0 },
    { x: 399, y: 299 },
  ]) {
    await app.click(at);
  }
  const steps = await app.undoDepth();
  await pull(app, 'corner', 100, 50, {
    during: async () => {
      await expect(sizeShown(app), 'the size under the pointer').toHaveText('500 × 350 px');
      expect(await app.size(), 'nothing changes before the release').toEqual({
        width: 400,
        height: 300,
      });
    },
  });
  expect(await app.size()).toEqual({ width: 500, height: 350 });
  await expect(sizeShown(app)).toHaveText('500 × 350 px');
  expect(await app.undoDepth()).toBe(steps + 1);
  expect(await app.pixel(0, 0)).toEqual(RED);
  expect(await app.pixel(399, 299)).toEqual(RED);
  expect(await app.pixel(200, 150)).toEqual(WHITE);
  for (const [x, y] of [
    [400, 0],
    [499, 349],
    [0, 300],
    [450, 100],
  ] as const) {
    expect(await app.pixel(x, y), `${x},${y} is new`).toEqual(BLUE);
  }

  await app.press('ControlOrMeta+z');
  expect(await app.size()).toEqual({ width: 400, height: 300 });
  expect(await app.pixel(399, 299)).toEqual(RED);
  await app.press('ControlOrMeta+Shift+z');
  expect(await app.size()).toEqual({ width: 500, height: 350 });
  expect(await app.pixel(450, 100)).toEqual(BLUE);
});

test('An edge makes it smaller by cropping, and Shift on the corner keeps the shape', async ({
  app,
}) => {
  await start(app, 400, 300);
  await app.click({ x: 10, y: 10 });
  await app.click({ x: 350, y: 10 });
  await pull(app, 'right', -100, 37);
  expect(await app.size(), 'the right edge moves only the width').toEqual({
    width: 300,
    height: 300,
  });
  expect(await app.pixel(10, 10)).toEqual(RED);
  expect(await app.pixel(350, 10), 'cropped away').toBeNull();
  await app.press('ControlOrMeta+z');
  expect(await app.pixel(350, 10)).toEqual(RED);

  await pull(app, 'bottom', 25, 20);
  expect(await app.size()).toEqual({ width: 400, height: 320 });
  await pull(app, 'corner', -100, -10, { shift: true });
  expect(await app.size()).toEqual({ width: 300, height: 240 });
  expect(await app.pixel(10, 10)).toEqual(RED);
});

test('Escape lets go of a drag and leaves no step', async ({ app }) => {
  await start(app, 400, 300);
  const steps = await app.undoDepth();
  await pull(app, 'corner', 60, 60, {
    during: async () => {
      await expect(sizeShown(app)).toHaveText('460 × 360 px');
      await app.press('Escape');
      await expect(sizeShown(app)).toHaveText('400 × 300 px');
    },
  });
  expect(await app.size()).toEqual({ width: 400, height: 300 });
  expect(await app.undoDepth()).toBe(steps);
  // The handles are where they were, and work again.
  await pull(app, 'corner', 10, 10);
  expect(await app.size()).toEqual({ width: 410, height: 310 });
});

for (const [percent, width, height, keys, dx, dy, wanted] of [
  [25, 400, 300, ['ControlOrMeta+-', 'ControlOrMeta+-'], 40, 20, { width: 560, height: 380 }],
  [400, 100, 80, ['ControlOrMeta+=', 'ControlOrMeta+='], 40, -20, { width: 110, height: 75 }],
] as const) {
  test(`A drag counts in canvas pixels at ${percent}%`, async ({ app }) => {
    await start(app, width, height, [...keys]);
    expect(await app.zoom()).toBe(percent / 100);
    await besideThePicture(app, 24);
    await pull(app, 'corner', dx, dy);
    expect(await app.size()).toEqual(wanted);
  });
}

test('A drag is right after the view was moved', async ({ app }) => {
  await start(app, 400, 300, ['ControlOrMeta+=', 'ControlOrMeta+=']);
  const middle = await app.where({ x: 200, y: 150 });
  await app.page.mouse.move(middle.x, middle.y);
  // To the far corner: the picture is larger than the window here.
  for (let i = 0; i < 6; i++) await app.page.mouse.wheel(600, 600);
  await expect(handle(app, 'corner')).toBeInViewport();
  await besideThePicture(app, 24);
  await pull(app, 'corner', -40, -80);
  expect(await app.size()).toEqual({ width: 390, height: 280 });
});

test('While a stroke goes on the handles do nothing, and the edge pixels can be drawn', async ({
  app,
}) => {
  await start(app, 400, 300);
  for (const at of [
    { x: 399, y: 150 },
    { x: 200, y: 299 },
    { x: 399, y: 299 },
  ]) {
    await app.click(at);
    expect(await app.pixel(at.x, at.y), `${at.x},${at.y}`).toEqual(RED);
  }
  expect(await app.undoDepth()).toBe(3);
  // A stroke that runs out over a handle is a stroke.
  const from = await app.where({ x: 300, y: 200 });
  const over = await middleOf(app, 'corner');
  await app.page.mouse.move(from.x, from.y);
  await app.page.mouse.down();
  await app.page.mouse.move(over.x, over.y, { steps: 5 });
  await app.page.mouse.move(over.x + 30, over.y + 30);
  await app.page.mouse.up();
  expect(await app.size()).toEqual({ width: 400, height: 300 });
  expect(await app.undoDepth()).toBe(4);
  expect(await app.pixel(300, 200)).toEqual(RED);
});

test('The keyboard reaches the handles after the canvas and sizes by 1 and 10 px', async ({
  app,
}) => {
  const { page } = app;
  await start(app, 400, 300);
  await app.canvas.focus();
  await app.press('Tab');
  await expect(handle(app, 'right')).toBeFocused();
  for (let i = 0; i < 3; i++) await app.press('ArrowRight');
  await app.press('Shift+ArrowRight');
  await app.press('ArrowDown');
  await expect(sizeShown(app)).toHaveText('413 × 300 px');
  await expect(page.getByRole('status').filter({ hasText: '413 × 300 px' })).toHaveCount(1);
  expect(await app.size(), 'not yet').toEqual({ width: 400, height: 300 });
  await app.press('Enter');
  expect(await app.size()).toEqual({ width: 413, height: 300 });
  expect(await app.undoDepth()).toBe(1);

  await app.press('Tab');
  await expect(handle(app, 'bottom')).toBeFocused();
  await app.press('Shift+ArrowUp');
  await expect(sizeShown(app)).toHaveText('413 × 290 px');
  await app.press('Escape');
  await expect(sizeShown(app)).toHaveText('413 × 300 px');
  await expect(handle(app, 'bottom'), 'Escape leaves the keyboard here').toBeFocused();

  await app.press('Tab');
  await expect(handle(app, 'corner')).toBeFocused();
  await app.press('ArrowLeft');
  await app.press('ArrowUp');
  await app.press('Enter');
  expect(await app.size()).toEqual({ width: 412, height: 299 });
  expect(await app.undoDepth()).toBe(2);
  await app.press('ControlOrMeta+z');
  expect(await app.size()).toEqual({ width: 413, height: 300 });
});

test('View, Canvas handles turns them off, and the next visit remembers', async ({ app }) => {
  const { page } = app;
  await expect(handle(app, 'corner')).toBeVisible();
  await app.menu('View', 'Canvas handles');
  await expect(handle(app, 'corner')).toBeHidden();
  await page.reload();
  await page.waitForFunction(() => window.__webpaintTest !== undefined);
  await app.frame();
  await expect(handle(app, 'corner')).toBeHidden();
  await app.menu('View', 'Canvas handles');
  await expect(handle(app, 'corner')).toBeVisible();
});

test.describe('On a phone', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true });

  type Step = readonly [type: 'down' | 'move' | 'up', id: number, dx: number, dy: number];
  /** Fingers from 11, the pen is 5; each step is window pixels beside `start`. */
  const touch = async (
    app: AppPage,
    on: 'corner' | 'canvas',
    start: { x: number; y: number },
    ...steps: Step[]
  ) =>
    (on === 'canvas' ? app.canvas : handle(app, 'corner')).evaluate(
      (element, { steps, start }) => {
        for (const [type, pointerId, dx, dy] of steps) {
          element.dispatchEvent(
            new PointerEvent(`pointer${type}`, {
              pointerId,
              pointerType: pointerId === 5 ? 'pen' : 'touch',
              isPrimary: pointerId === 11 || pointerId === 5,
              clientX: start.x + dx,
              clientY: start.y + dy,
              bubbles: true,
              cancelable: true,
            }),
          );
        }
      },
      { steps, start },
    );

  test('A finger drags the corner; a second finger lets go of it and zooms', async ({ app }) => {
    await start(app, 300, 200, [], true);
    const coarse = await app.page.evaluate(() => matchMedia('(pointer: coarse)').matches);
    await besideThePicture(app, coarse ? 44 : 24);
    // Near the picture, where the part of the button inside the window is.
    const box = (await handle(app, 'corner').boundingBox())!;
    const corner = { x: box.x + 8, y: box.y + 8 };
    await touch(app, 'corner', corner, ['down', 11, 0, 0], ['move', 11, -20, 10]);
    await expect(sizeShown(app)).toHaveText('280 × 210 px');
    await touch(app, 'corner', corner, ['move', 11, -50, 20], ['up', 11, -50, 20]);
    expect(await app.size()).toEqual({ width: 250, height: 220 });
    expect(await app.undoDepth()).toBe(1);

    const next = await middleOf(app, 'corner');
    const zoom = await app.zoom();
    const middle = await app.where({ x: 100, y: 100 });
    await touch(app, 'corner', next, ['down', 11, 0, 0], ['move', 11, 30, 30]);
    await touch(app, 'canvas', middle, ['down', 12, 0, 0], ['move', 12, -60, -60]);
    await touch(app, 'corner', next, ['move', 11, 40, 40]);
    await touch(app, 'canvas', middle, ['up', 12, -60, -60]);
    await touch(app, 'corner', next, ['up', 11, 40, 40]);
    expect(await app.size(), 'the second finger let go of the size').toEqual({
      width: 250,
      height: 220,
    });
    expect(await app.undoDepth()).toBe(1);
    expect(await app.zoom(), 'and the two fingers zoomed').toBeGreaterThan(zoom);
  });

  test('A hand resting on a handle does not stop the pen at the edge', async ({ app }) => {
    await start(app, 300, 200, [], true);
    const edge = await app.where({ x: 299, y: 199 });
    const corner = await middleOf(app, 'corner');
    await touch(app, 'canvas', edge, ['down', 5, 0, 0]);
    await touch(app, 'corner', corner, ['down', 11, 0, 0], ['move', 11, 15, 15]);
    await touch(app, 'canvas', edge, ['move', 5, -20, 0], ['up', 5, -20, 0]);
    await touch(app, 'corner', corner, ['up', 11, 15, 15]);
    expect(await app.size()).toEqual({ width: 300, height: 200 });
    expect(await app.undoDepth()).toBe(1);
    expect(await app.pixel(299, 199)).toEqual(BLACK);
    expect(await app.pixel(290, 199)).toEqual(BLACK);
  });
});
