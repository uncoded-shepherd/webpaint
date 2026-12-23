import type { AppPage } from './app.ts';
import { BLACK } from './app.ts';
import { expect, test } from './fixtures.ts';

const pageScale = () => ({ dpr: window.devicePixelRatio, width: window.innerWidth });

test('The zoom keys zoom the canvas and never the page', async ({ app }) => {
  const before = await app.page.evaluate(pageScale);
  await app.press('ControlOrMeta+0');
  expect(await app.zoom()).toBe(1);
  await app.press('ControlOrMeta+=');
  expect(await app.zoom()).toBe(2);
  await app.press('ControlOrMeta+-');
  await app.press('ControlOrMeta+-');
  expect(await app.zoom()).toBe(0.5);
  for (let i = 0; i < 9; i++) await app.press('ControlOrMeta+=');
  expect(await app.zoom()).toBe(16);
  for (let i = 0; i < 9; i++) await app.press('ControlOrMeta+-');
  expect(await app.zoom()).toBe(0.25);
  await app.press('ControlOrMeta+9');
  expect(await app.zoom(), 'fits, below 100% in this window').toBeLessThan(1);
  await expect(app.page.getByTestId('zoom')).toHaveText(`${Math.round((await app.zoom()) * 100)}%`);
  expect(await app.page.evaluate(pageScale)).toEqual(before);
});

test('Mod and scroll zooms at the pointer, scrolling pans', async ({ app }) => {
  await app.press('ControlOrMeta+0');
  const at = { x: 700, y: 420 };
  const place = await app.where(at);
  await app.page.mouse.move(place.x, place.y);
  await app.page.keyboard.down('ControlOrMeta');
  for (let i = 0; i < 6; i++) await app.page.mouse.wheel(0, -50);
  await app.page.keyboard.up('ControlOrMeta');
  await expect.poll(() => app.zoom()).toBeGreaterThan(4);
  const now = await app.where(at);
  const reach = await app.zoom();
  expect(Math.abs(now.x - place.x), 'the pixel stays under the pointer').toBeLessThan(reach);
  expect(Math.abs(now.y - place.y)).toBeLessThan(reach);

  await app.page.mouse.wheel(30, 50);
  await expect.poll(async () => Math.round((await app.where(at)).y - now.y)).toBe(-50);
  expect(Math.round((await app.where(at)).x - now.x)).toBe(-30);
  expect(await app.undoDepth()).toBe(0);
});

test('Space and drag moves the view and draws nothing', async ({ app }) => {
  await app.press('p');
  await app.press('ControlOrMeta+0');
  await app.press('ControlOrMeta+=');
  const at = { x: 640, y: 400 };
  const before = await app.where(at);
  await app.page.mouse.move(before.x, before.y);
  await app.page.keyboard.down('Space');
  await app.page.mouse.down();
  await app.page.mouse.move(before.x + 40, before.y + 25, { steps: 3 });
  await app.page.mouse.up();
  await app.page.keyboard.up('Space');
  const after = await app.where(at);
  expect(after.x - before.x).toBeCloseTo(40);
  expect(after.y - before.y).toBeCloseTo(25);
  expect(await app.undoDepth()).toBe(0);
  await app.click(at);
  expect(await app.pixel(at.x, at.y), 'and then the tool is back').toEqual(BLACK);
});

/** Whether the overlay has any ink in a box of the window, in CSS pixels. */
const overlayInk = (at: { x: number; y: number; reach: number }) =>
  new Promise<number>((resolve) => {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const layer = document.querySelector<HTMLCanvasElement>('.layer.overlay')!;
        const box = layer.getBoundingClientRect();
        // Window pixels in, the layer's own pixels out.
        const dpr = window.devicePixelRatio;
        const side = at.reach * 2 * dpr;
        const { data } = layer
          .getContext('2d')!
          .getImageData(
            Math.round((at.x - box.left - at.reach) * dpr),
            Math.round((at.y - box.top - at.reach) * dpr),
            side,
            side,
          );
        let ink = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) ink += 1;
        resolve(ink);
      }),
    );
  });

test('Below 100% pixels are averaged, from 100% each is itself', async ({ app }) => {
  await app.press('p');
  await app.press('ControlOrMeta+0');
  await app.drag([
    { x: 500, y: 300 },
    { x: 700, y: 400 },
  ]);
  const greys = () =>
    app.page.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const layer = document.querySelector<HTMLCanvasElement>('.layer.picture')!;
      const { data } = layer.getContext('2d')!.getImageData(0, 0, layer.width, layer.height);
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 255 && data[i]! > 20 && data[i]! < 235) count += 1;
      }
      return count;
    });
  expect(await greys(), 'at 100%').toBe(0);
  // On a screen with two device pixels to one of the page, 67% is still more than
  // one device pixel to each pixel of the picture.
  const dpr = await app.page.evaluate(() => window.devicePixelRatio);
  while ((await app.zoom()) * dpr >= 1) await app.press('ControlOrMeta+-');
  expect(await greys(), 'below').toBeGreaterThan(50);
});

test('The pixel grid shows from 400% and can be turned off', async ({ app }) => {
  await app.press('ControlOrMeta+0');
  const ink = async () => {
    const place = await app.where({ x: 640, y: 400 });
    // Off the canvas, or the ring would count.
    await app.page.mouse.move(5, 5);
    return app.page.evaluate(overlayInk, { ...place, reach: 10 });
  };
  await app.press('ControlOrMeta+=');
  expect(await ink(), 'at 200%').toBe(0);
  await app.press('ControlOrMeta+=');
  expect(await ink(), 'at 400%').toBeGreaterThan(0);
  await app.press("ControlOrMeta+'");
  expect(await ink(), 'turned off').toBe(0);
});

test('A ring shows what the next stroke covers', async ({ app }) => {
  await app.press('ControlOrMeta+0');
  await app.press('p');
  await app.press('b');
  await app.page.getByRole('slider', { name: 'Size' }).fill('28');
  await app.press('Escape');
  const at = { x: 640, y: 400 };
  await app.move(at);
  const place = await app.where(at);
  await expect
    .poll(() => app.page.evaluate(overlayInk, { ...place, reach: 20 }), 'round it')
    .toBeGreaterThan(40);
  expect(await app.page.evaluate(overlayInk, { ...place, reach: 6 }), 'not over it').toBe(0);
  await app.page.mouse.move(5, 5);
  await expect.poll(() => app.page.evaluate(overlayInk, { ...place, reach: 20 })).toBe(0);
});

test('The status bar follows the pointer', async ({ app }) => {
  await app.press('ControlOrMeta+0');
  await app.move({ x: 612, y: 388 });
  await expect(app.page.getByTestId('pointer')).toHaveText('612, 388');
  await expect(app.page.getByTestId('canvas-size')).toHaveText('1280 × 800 px');
  await app.page.mouse.move(5, 5);
  await expect(app.page.getByTestId('pointer')).toHaveText('');
});

test('The scroll bars move the view', async ({ app }) => {
  await app.press('ControlOrMeta+0');
  await app.press('ControlOrMeta+=');
  const at = { x: 640, y: 400 };
  const before = await app.where(at);
  const bar = (await app.page.locator('.scroll-x > div').boundingBox())!;
  await app.page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
  await app.page.mouse.down();
  await app.page.mouse.move(bar.x + bar.width / 2 + 60, bar.y + bar.height / 2);
  await app.page.mouse.up();
  expect((await app.where(at)).x).toBeLessThan(before.x - 60);
});

type Touch = readonly [type: 'down' | 'move' | 'up' | 'cancel', id: number, dx: number];
/** Fingers have the numbers from 11, the pen has 5. `dx` is window pixels beside `at`. */
const toucher =
  (app: AppPage, at: { readonly x: number; readonly y: number }) =>
  (...steps: readonly Touch[]) =>
    app.canvas.evaluate(
      (host, { steps, at }) => {
        for (const [type, pointerId, dx] of steps) {
          host.dispatchEvent(
            new PointerEvent(`pointer${type}`, {
              pointerId,
              pointerType: pointerId === 5 ? 'pen' : 'touch',
              isPrimary: pointerId === 11 || pointerId === 5,
              clientX: at.x + dx,
              clientY: at.y,
              bubbles: true,
              cancelable: true,
            }),
          );
        }
      },
      { steps, at },
    );

test('A pinch ends where it is when one finger leaves first', async ({ app }) => {
  await app.press('p');
  await app.press('ControlOrMeta+0');
  const at = await app.where({ x: 640, y: 400 });
  const touch = toucher(app, at);

  await touch(['down', 11, -50], ['down', 12, 50], ['move', 11, -100], ['move', 12, 100]);
  expect(await app.zoom()).toBeCloseTo(2);
  const middle = await app.where({ x: 640, y: 400 });
  await touch(['up', 11, -100], ['move', 12, 90], ['move', 12, 60]);
  expect(await app.zoom(), 'the finger that is left does not zoom').toBeCloseTo(2);
  expect(await app.where({ x: 640, y: 400 }), 'nor move the picture').toEqual(middle);
  // The other one comes back: a new pinch from here.
  await touch(['down', 11, -60], ['move', 11, -30], ['move', 12, 30]);
  expect(await app.zoom()).toBeCloseTo(1);

  // A third finger that leaves does not make the two others jump.
  await touch(['down', 13, 200], ['up', 11, -30], ['move', 12, 31]);
  expect(await app.zoom()).toBeGreaterThan(0.9);
  expect(await app.zoom()).toBeLessThan(1.1);
  expect(await app.undoDepth(), 'a pinch draws nothing').toBe(0);

  // The system takes both fingers away. The next one draws again.
  await touch(['cancel', 12, 31], ['cancel', 13, 200]);
  await touch(['down', 14, 0], ['move', 14, 20], ['up', 14, 20]);
  expect(await app.undoDepth()).toBe(1);
});

test('A pinch does not do what the tool does', async ({ app }) => {
  await app.press('ControlOrMeta+0');
  const at = await app.where({ x: 640, y: 400 });
  const touch = toucher(app, at);
  const pinch = () =>
    touch(['down', 11, -50], ['down', 12, 50], ['move', 12, 60], ['up', 12, 60], ['up', 11, -50]);
  const before = await app.pixel(640, 400);

  await app.press('k');
  await pinch();
  expect(await app.undoDepth(), 'nothing is filled').toBe(0);
  await touch(['down', 11, 0], ['up', 11, 0]);
  expect(await app.undoDepth(), 'a tap fills').toBe(1);
  expect(await app.pixel(640, 400)).not.toEqual(before);
  await app.press('ControlOrMeta+z');

  await app.press('n');
  await pinch();
  expect(await app.undoDepth(), 'no badge').toBe(0);
  await touch(['down', 11, 0], ['up', 11, 0]);
  expect(await app.undoDepth(), 'a tap leaves one').toBe(1);
});

test('A resting hand does not end the stroke of the pen', async ({ app }) => {
  await app.press('p');
  await app.press('ControlOrMeta+0');
  const touch = toucher(app, await app.where({ x: 640, y: 400 }));
  await touch(['down', 5, 0], ['move', 5, 10], ['down', 11, 80], ['down', 12, 100]);
  await touch(['move', 11, 90], ['move', 5, 30], ['up', 5, 30]);
  expect(await app.undoDepth()).toBe(1);
  expect(await app.zoom()).toBe(1);
  await touch(['up', 11, 90], ['up', 12, 100]);
  await touch(['down', 11, 0], ['move', 11, 20], ['up', 11, 20]);
  expect(await app.undoDepth(), 'then a finger draws again').toBe(2);
});

test('The pen draws when the hand is on the glass first', async ({ app }) => {
  await app.press('p');
  await app.press('ControlOrMeta+0');
  const touch = toucher(app, await app.where({ x: 640, y: 400 }));
  const before = await app.pixel(720, 400);
  const penLine = () => touch(['down', 5, 0], ['move', 5, 20], ['up', 5, 20]);

  await touch(['down', 11, 80], ['move', 11, 84]);
  await penLine();
  await touch(['move', 11, 90], ['up', 11, 90]);
  expect(await app.undoDepth(), 'one line, and it is the one of the pen').toBe(1);
  expect(await app.pixel(720, 400), 'the hand leaves nothing').toEqual(before);

  // Two places of the hand on the glass look like a pinch.
  await touch(['down', 11, 80], ['down', 12, 120]);
  await penLine();
  await touch(['move', 12, 160], ['up', 12, 160], ['up', 11, 80]);
  expect(await app.undoDepth()).toBe(2);
  expect(await app.zoom()).toBe(1);
  await touch(['down', 11, 0], ['move', 11, 20], ['up', 11, 20]);
  expect(await app.undoDepth(), 'then a finger draws again').toBe(3);
});
