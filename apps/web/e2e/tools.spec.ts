import { SHAPE_KINDS, SHAPE_NAMES } from '@app/engine';
import type { AppPage, At } from './app.ts';
import { BLACK, WHITE } from './app.ts';
import { expect, test } from './fixtures.ts';

// The shapes where anybody finds them, the spray can, and the tips of the pencil.

const rail = (app: AppPage, name: string) =>
  app.page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name, exact: true });
const options = (app: AppPage) => app.page.locator('.options');
const size = (app: AppPage) => options(app).getByRole('slider', { name: 'Size' });

/** How many pixels in a box are inked, and in how many colors. */
async function ink(app: AppPage, from: At, to: At) {
  return app.page.evaluate(
    ([a, b]) => {
      let count = 0;
      const tones = new Set<string>();
      for (let y = a!.y; y <= b!.y; y++) {
        for (let x = a!.x; x <= b!.x; x++) {
          const pixel = String(window.__webpaintTest!.pixelAt(x, y));
          if (pixel === '255,255,255,255') continue;
          count += 1;
          tones.add(pixel);
        }
      }
      return { count, tones: tones.size };
    },
    [from, to],
  );
}

for (const [where, viewport] of [
  ['On a desktop', { width: 1440, height: 900 }],
  ['On a phone', { width: 390, height: 780 }],
] as const) {
  test.describe(where, () => {
    test.use({ viewport });

    test('the first tap on Shapes shows all 15 by name', async ({ app }) => {
      const shapes = options(app)
        .getByRole('group', { name: /^Shape/ })
        .getByRole('radio');
      const icon = await rail(app, 'Shapes').innerHTML();
      await rail(app, 'Shapes').click();
      await expect(shapes).toHaveCount(15);
      for (const kind of SHAPE_KINDS) {
        const one = options(app).getByRole('radio', { name: SHAPE_NAMES[kind], exact: true });
        await expect(one).toBeInViewport({ ratio: 1 });
        await expect(options(app).getByTitle(SHAPE_NAMES[kind], { exact: true })).toBeVisible();
      }
      await options(app).getByRole('radio', { name: 'Diamond' }).check();
      await expect(options(app).getByRole('radio', { name: 'Diamond' })).toBeChecked();
      expect(await rail(app, 'Shapes').innerHTML(), 'the same face as before').toBe(icon);
    });

    test('Arrow has its own button and leaves Shapes as it was', async ({ app }) => {
      await app.press('ControlOrMeta+0');
      await rail(app, 'Arrow').click();
      await expect(rail(app, 'Arrow')).toHaveAttribute('aria-pressed', 'true');
      await expect(rail(app, 'Shapes')).toHaveAttribute('aria-pressed', 'false');
      await rail(app, 'Shapes').click();
      await expect(
        options(app).getByRole('radio', { name: 'Rectangle', exact: true }),
      ).toBeChecked();
      await expect(rail(app, 'Arrow')).toHaveAttribute('aria-pressed', 'false');
    });
  });
}

for (const width of [390, 1440]) {
  test(`The modes of Select have words that fit at ${width} px`, async ({ app }) => {
    await app.page.setViewportSize({ width, height: 800 });
    await app.press('m');
    if (!(await options(app).isVisible())) await rail(app, 'Select').click();
    const mode = options(app).getByRole('group', { name: 'Mode', exact: true });
    for (const word of ['Box', 'Oval', 'Lasso', 'Wand']) {
      const label = mode.getByText(word, { exact: true });
      await expect(label).toBeInViewport({ ratio: 1 });
      const fits = await label.evaluate((element) => {
        const outer = element.parentElement!.getBoundingClientRect();
        const inner = element.getBoundingClientRect();
        return inner.left >= outer.left && inner.right <= outer.right;
      });
      expect(fits, word).toBe(true);
    }
    await mode.getByRole('radio', { name: 'Magic wand' }).check();
    await expect(mode.locator('.field-value')).toHaveText('Magic wand');
    await expect(
      options(app).getByRole('button', { name: 'Make transparent' }),
      'on a phone without asking for more',
    ).toBeInViewport({ ratio: 1 });
  });
}

test('A key names the tool it arms over the canvas, and lets the pointer through', async ({
  app,
}) => {
  const note = app.page.locator('.tool-note');
  await expect(note).toBeEmpty();
  await rail(app, 'Brush').click();
  await rail(app, 'Pencil').click();
  await expect(note).toBeEmpty();
  await app.press('m');
  await expect(note).toHaveText('Select: Rectangle');
  const stage = (await app.page.locator('.stage').boundingBox())!;
  const shown = (await note.locator('span').boundingBox())!;
  expect(shown.y).toBeGreaterThanOrEqual(stage.y);
  expect(Math.abs(shown.x + shown.width / 2 - stage.x - stage.width / 2)).toBeLessThan(2);
  expect(await note.evaluate((element) => getComputedStyle(element).pointerEvents)).toBe('none');
  await expect(note).toBeEmpty({ timeout: 3000 });
});

test('The menu has all the shapes under Shapes', async ({ app }) => {
  const { page } = app;
  await page.getByRole('menuitem', { name: 'Tools', exact: true }).click();
  const entry = page.getByRole('menuitem', { name: 'Shapes', exact: true });
  await expect(entry).toHaveCount(1);
  await entry.click();
  const menu = page.getByRole('menu', { name: 'Shapes' });
  await expect(menu.locator('[role^=menuitem]')).toHaveCount(15);
  await menu.getByRole('menuitemcheckbox', { name: /^Hexagon/ }).click();
  await expect(options(app).getByRole('radio', { name: 'Hexagon' })).toBeChecked();
});

test('The spray can is a tool with its own size, apart from the brush', async ({ app }) => {
  await app.press('ControlOrMeta+0');
  await app.press('b');
  await expect(options(app).getByRole('radio', { name: 'Spray' })).toHaveCount(0);
  await options(app).getByRole('button', { name: '14 px' }).click();
  await rail(app, 'Spray can').click();
  await expect(size(app)).toHaveValue('17');
  const presets = options(app).getByRole('group', { name: 'Size presets' }).getByRole('button');
  await expect(presets).toHaveCount(3);
  await presets.last().click();
  await expect(size(app)).toHaveValue('25');
  await app.click({ x: 500, y: 300 });
  const { count } = await ink(app, { x: 485, y: 285 }, { x: 515, y: 315 });
  expect(count).toBeGreaterThan(5);
  expect(count, 'dots and no disc').toBeLessThan(400);
  await expect(app.page.getByRole('button', { name: 'Undo Spray can' })).toBeEnabled();
  await app.press('b');
  await expect(size(app)).toHaveValue('14');
  await app.press('y');
  await expect(size(app)).toHaveValue('25');
});

test('The pencil starts at one pixel, and wider it keeps its hard edges', async ({ app }) => {
  await app.press('ControlOrMeta+0');
  await app.press('p');
  await expect(size(app)).toHaveValue('1');
  await app.drag([
    { x: 300, y: 200 },
    { x: 340, y: 210 },
  ]);
  const box = [
    { x: 290, y: 180 },
    { x: 350, y: 230 },
  ] as const;
  expect(await ink(app, ...box)).toEqual({ count: 41, tones: 1 });
  await app.press('ControlOrMeta+z');
  await options(app).getByRole('button', { name: '14 px' }).click();
  await options(app).getByRole('radio', { name: 'Calligraphy, leaning right' }).check();
  await app.drag([
    { x: 300, y: 200 },
    { x: 340, y: 210 },
  ]);
  const wide = await ink(app, ...box);
  expect(wide.tones, 'no half tones').toBe(1);
  expect(wide.count).toBeGreaterThan(300);
  // It leans to the right: ink above and right of where it began, none above and left.
  expect(await app.pixel(304, 195)).toEqual(BLACK);
  expect(await app.pixel(295, 195)).toEqual(WHITE);
});
