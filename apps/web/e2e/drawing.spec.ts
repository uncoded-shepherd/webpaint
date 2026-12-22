import type { AppPage } from './app.ts';
import { BLACK, RED, WHITE } from './app.ts';
import { expect, test } from './fixtures.ts';

/** Zoomed to exactly this, with the pixel in view. */
async function zoomTo(app: AppPage, percent: number): Promise<void> {
  await app.press('ControlOrMeta+0');
  const key = percent > 100 ? 'ControlOrMeta+=' : 'ControlOrMeta+-';
  for (let i = 0; i < 6 && (await app.zoom()) !== percent / 100; i++) await app.press(key);
  expect(await app.zoom()).toBe(percent / 100);
}

for (const deviceScaleFactor of [1, 2]) {
  test.describe(`At device pixel ratio ${deviceScaleFactor}`, () => {
    test.use({ deviceScaleFactor });

    for (const percent of [25, 100, 400, 1600]) {
      test(`The pencil marks the one pixel under the pointer at ${percent}%`, async ({ app }) => {
        await app.press('p');
        await zoomTo(app, percent);
        const at = { x: 640, y: 400 };
        await app.click(at);
        // Below 100% several pixels share a dot of the screen, and one of them is it.
        const marked = await app.page.evaluate(() => {
          const eyes = window.__webpaintTest!;
          const found: number[][] = [];
          for (let y = 390; y < 411; y++) {
            for (let x = 630; x < 651; x++) if (eyes.pixelAt(x, y)![0] === 0) found.push([x, y]);
          }
          return found;
        });
        expect(marked).toHaveLength(1);
        const [x, y] = marked[0]!;
        const reach = percent < 100 ? 100 / percent : 0;
        expect(Math.abs(x! - at.x)).toBeLessThanOrEqual(reach);
        expect(Math.abs(y! - at.y)).toBeLessThanOrEqual(reach);
        if (percent >= 100) {
          expect(await app.shown(at), 'the screen shows it where it was clicked').toEqual(BLACK);
          expect(await app.shown({ x: at.x + 1, y: at.y }), 'and hard-edged').toEqual(WHITE);
          expect(await app.shown({ x: at.x, y: at.y - 1 })).toEqual(WHITE);
        }
      });
    }
  });
}

test('A stroke with the mouse is one connected line and one undo step', async ({ app }) => {
  await app.press('p');
  await app.press('ControlOrMeta+0');
  await app.drag([
    { x: 500, y: 300 },
    { x: 560, y: 300 },
    { x: 560, y: 340 },
  ]);
  for (const at of [500, 517, 543, 560]) expect(await app.pixel(at, 300)).toEqual(BLACK);
  expect(await app.pixel(560, 333)).toEqual(BLACK);
  expect(await app.pixel(499, 300)).toEqual(WHITE);
  expect(await app.undoDepth()).toBe(1);

  await app.press('ControlOrMeta+z');
  expect(await app.pixel(517, 300)).toEqual(WHITE);
  expect(await app.shown({ x: 517, y: 300 }), 'the screen follows').toEqual(WHITE);
  await app.press('ControlOrMeta+Shift+z');
  expect(await app.pixel(517, 300)).toEqual(BLACK);
  await app.menu('Edit', 'Undo Pencil');
  expect(await app.pixel(517, 300)).toEqual(WHITE);
  await app.page.getByRole('button', { name: 'Redo Pencil' }).click();
  expect(await app.pixel(517, 300)).toEqual(BLACK);
});

test('Every tool of the first set paints', async ({ app }) => {
  const at = { x: 600, y: 400 };
  await app.press('ControlOrMeta+0');
  await app.press('p');
  await app.press('b');
  await app.page.getByRole('radio', { name: 'Square' }).check();
  await app.drag([at, { x: 640, y: 400 }]);
  expect(await app.pixel(620, 400), 'brush').toEqual(BLACK);

  await app.press('e');
  await app.drag([
    { x: 610, y: 390 },
    { x: 610, y: 410 },
  ]);
  expect(await app.pixel(610, 400), 'the eraser paints Color 2').toEqual(WHITE);

  await app.page.getByRole('button', { name: '#ff0000' }).click();
  await app.press('k');
  await app.click({ x: 700, y: 500 });
  expect(await app.pixel(1279, 799), 'fill').toEqual(RED);
  expect(await app.pixel(620, 400), 'the fill stops at another color').toEqual(BLACK);

  await app.press('i');
  await app.click({ x: 630, y: 400 });
  await expect(app.page.getByRole('button', { name: 'Color 1, #000000' })).toBeVisible();
  expect(await app.undoDepth(), 'picking a color is not a step').toBe(3);
});

test('The spray goes on while the pointer holds still', async ({ app }) => {
  await app.press('p');
  await app.press('b');
  await app.page.getByRole('radio', { name: 'Spray' }).check();
  // Wide, or it is full before the second look.
  await app.page.getByRole('slider', { name: 'Size' }).fill('60');
  await app.press('ControlOrMeta+0');
  await app.move({ x: 640, y: 400 });
  await app.page.mouse.down();
  const marks = () =>
    app.page.evaluate(() => {
      let count = 0;
      // A sample: every read copies the whole picture.
      for (let y = 380; y < 420; y += 4) {
        for (let x = 620; x < 660; x += 4) {
          if (window.__webpaintTest!.pixelAt(x, y)![0] < 255) count += 1;
        }
      }
      return count;
    });
  const early = await marks();
  await expect.poll(marks).toBeGreaterThan(early);
  await app.page.mouse.up();
  const end = await marks();
  await app.page.waitForTimeout(150);
  expect(await marks(), 'and stops on release').toBe(end);
  expect(await app.undoDepth()).toBe(1);
});

test('The right button paints with Color 2, and a plain right click opens the menu', async ({
  app,
}) => {
  await app.press('p');
  await app.press('ControlOrMeta+0');
  await app.page.getByRole('button', { name: '#ff0000' }).click({ button: 'right' });
  await app.drag(
    [
      { x: 500, y: 300 },
      { x: 540, y: 300 },
    ],
    'right',
  );
  expect(await app.pixel(520, 300)).toEqual(RED);
  const menu = app.page.getByRole('menu', { name: 'Canvas' });
  await expect(menu).toBeHidden();

  await app.click({ x: 600, y: 300 }, 'right');
  await expect(menu).toBeVisible();
  expect(await app.pixel(600, 300), 'a menu leaves no mark').toEqual(WHITE);
  await app.press('Escape');
  await expect(menu).toBeHidden();

  await app.drag(
    [
      { x: 620, y: 300 },
      { x: 640, y: 300 },
    ],
    'left',
    'Control',
  );
  await expect(menu, 'Ctrl and click is always the menu').toBeVisible();
  expect(await app.pixel(630, 300)).toEqual(WHITE);
});

test('Alt samples a color with any tool and changes nothing', async ({ app }) => {
  await app.press('p');
  await app.press('ControlOrMeta+0');
  await app.click({ x: 500, y: 300 });
  await app.page.getByRole('button', { name: '#ff0000' }).click();
  await app.click({ x: 500, y: 300 }, 'left', 'Alt');
  await expect(app.page.getByRole('button', { name: 'Color 1, #000000' })).toBeVisible();
  expect(await app.undoDepth()).toBe(1);
  await expect(app.page.getByRole('button', { name: 'Pencil', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('Escape in the middle of a stroke leaves no trace', async ({ app }) => {
  await app.press('p');
  await app.press('ControlOrMeta+0');
  await app.move({ x: 500, y: 300 });
  await app.page.mouse.down();
  await app.move({ x: 540, y: 300 });
  expect(await app.pixel(520, 300)).toEqual(BLACK);
  await app.press('Escape');
  await app.move({ x: 580, y: 300 });
  await app.page.mouse.up();
  expect(await app.pixel(520, 300)).toEqual(WHITE);
  expect(await app.pixel(570, 300)).toEqual(WHITE);
  expect(await app.shown({ x: 520, y: 300 })).toEqual(WHITE);
  expect(await app.undoDepth()).toBe(0);
});

test('A stroke goes on when the pointer leaves the canvas and comes back', async ({ app }) => {
  await app.press('p');
  await app.move({ x: 100, y: 300 });
  await app.page.mouse.down();
  // Over the tool rail, which must not take it.
  await app.page.mouse.move(20, (await app.where({ x: 100, y: 300 })).y);
  await app.move({ x: 100, y: 500 });
  await app.page.mouse.up();
  expect(await app.undoDepth()).toBe(1);
  // One pixel off is fine: WebKit reports whole window pixels only.
  const near = (x: number, y: number) =>
    Promise.all([-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => app.pixel(x + dx, y + dy))));
  expect(await near(0, 300), 'out to the edge').toContainEqual(BLACK);
  expect(await near(100, 500), 'and back').toContainEqual(BLACK);
});

test('A finger draws, two fingers move and zoom the view', async ({ app, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium lets a test send raw touches');
  await app.press('p');
  await app.press('ControlOrMeta+0');
  const session = await app.page.context().newCDPSession(app.page);
  const touch = async (type: string, ...points: { x: number; y: number }[]) => {
    await session.send('Input.dispatchTouchEvent', {
      type: type as 'touchStart',
      touchPoints: points.map((p, id) => ({ ...p, id })),
    });
  };
  const from = await app.where({ x: 600, y: 400 });
  const to = await app.where({ x: 640, y: 400 });
  await touch('touchStart', from);
  await touch('touchMove', to);
  await touch('touchEnd');
  expect(await app.pixel(620, 400)).toEqual(BLACK);
  expect(await app.undoDepth()).toBe(1);

  await touch('touchStart', from);
  await touch('touchStart', from, { x: from.x + 50, y: from.y });
  await touch('touchMove', from, { x: from.x + 100, y: from.y });
  await touch('touchEnd');
  expect(await app.zoom()).toBeCloseTo(2, 1);
  expect(await app.undoDepth(), 'the first finger did not draw').toBe(1);
});
