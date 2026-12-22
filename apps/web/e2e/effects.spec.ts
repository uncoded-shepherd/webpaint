import { BLACK, WHITE } from './app.ts';
import { expect, test } from './fixtures.ts';

test('The highlighter does not darken where one stroke crosses itself', async ({ app }) => {
  await app.press('p');
  await app.press('h');
  await app.page.getByRole('button', { name: 'Pink', exact: true }).click();
  await app.page.getByRole('slider', { name: 'Size' }).fill('20');
  await app.drag([
    { x: 420, y: 300 },
    { x: 620, y: 300 },
    { x: 620, y: 200 },
    { x: 520, y: 200 },
    { x: 520, y: 400 },
  ]);
  const once = await app.pixel(450, 300);
  expect(once).not.toEqual(WHITE);
  expect(await app.pixel(520, 300), 'where it crosses').toEqual(once);
  expect(await app.undoDepth()).toBe(1);
});

test('Badges count up, and the next number can be set', async ({ app }) => {
  const next = app.page.getByLabel('Next number', { exact: true });
  await app.press('n');
  await app.click({ x: 500, y: 200 });
  await app.click({ x: 600, y: 200 });
  expect(await app.undoDepth()).toBe(2);
  expect(await app.pixel(500, 192)).not.toEqual(WHITE);
  await app.press('n');
  await expect(next).toHaveText('3');
  await app.page.getByRole('button', { name: 'Higher number' }).click();
  await expect(next).toHaveText('4');
  await app.page.getByRole('button', { name: 'Start again at 1' }).click();
  await expect(next).toHaveText('1');
});

test('Pixelate mixes a box into blocks, and says that it is no redaction', async ({ app }) => {
  await app.press('ControlOrMeta+0');
  await app.press('p');
  for (const x of [503, 509, 515])
    await app.drag([
      { x, y: 200 },
      { x, y: 300 },
    ]);
  await app.press('r');
  await expect(app.page.locator('.options').getByText('not secure redaction')).toBeVisible();
  await app.page.getByRole('slider', { name: 'Block' }).fill('16');
  await app.drag([
    { x: 480, y: 210 },
    { x: 560, y: 290 },
  ]);
  const block = await app.pixel(503, 250);
  expect(block).not.toEqual(BLACK);
  expect(block).not.toEqual(WHITE);
  expect(await app.pixel(503, 205), 'outside the box').toEqual(BLACK);
});

test('Spotlight dims all but the box', async ({ app }) => {
  await app.press('s');
  await app.drag([
    { x: 480, y: 210 },
    { x: 700, y: 390 },
  ]);
  expect(await app.pixel(600, 300)).toEqual(WHITE);
  expect((await app.pixel(20, 20))![0]).toBeLessThan(200);
  await app.press('ControlOrMeta+z');
  expect(await app.pixel(20, 20)).toEqual(WHITE);
});

test('Clone copies from the source that was clicked', async ({ app }) => {
  await app.press('p');
  await app.press('b');
  await app.page.getByRole('slider', { name: 'Size' }).fill('30');
  await app.click({ x: 500, y: 300 });
  await app.press('c');
  await expect(app.page.getByText('Click the part to copy from')).toBeVisible();
  await app.click({ x: 500, y: 300 });
  await app.press('c');
  await expect(app.page.getByText('Drag to paint from the source')).toBeVisible();
  await app.click({ x: 700, y: 300 });
  expect(await app.pixel(700, 300)).toEqual(BLACK);
  await app.press('c');
  await app.page.getByRole('button', { name: 'Pick a new source' }).click();
  await expect(app.page.getByText('Click the part to copy from')).toBeVisible();
});

test('Soften blurs an edge', async ({ app }) => {
  await app.press('ControlOrMeta+0');
  await app.press('u');
  await app.page.getByRole('radio', { name: 'Rectangle', exact: true }).check();
  await app.page.getByRole('radio', { name: 'Fill', exact: true }).check();
  await app.drag([
    { x: 500, y: 200 },
    { x: 700, y: 400 },
  ]);
  await app.menu('Tools', 'Soften');
  await app.page.getByRole('slider', { name: 'Size' }).fill('16');
  await app.drag([
    { x: 501, y: 300 },
    { x: 501, y: 330 },
  ]);
  const edge = (await app.pixel(501, 315))![0];
  expect(edge).toBeGreaterThan(0);
  expect(edge).toBeLessThan(255);
});

test('Hard edges are offered where they apply, and leave no half tones', async ({ app }) => {
  const { page } = app;
  const options = page.locator('.options');
  const hard = options.getByRole('radio', { name: 'Hard pixels' });
  await app.press('ControlOrMeta+0');
  const tonesOf = async (y: number): Promise<number> => {
    await app.drag([
      { x: 500, y },
      { x: 560, y: y + 14 },
    ]);
    const tones = new Set<string>();
    for (let x = 510; x < 550; x += 3) {
      for (let dy = -8; dy < 24; dy++) tones.add(String(await app.pixel(x, y + dy)));
    }
    return tones.size;
  };
  await app.press('b');
  await options.getByRole('slider', { name: 'Size' }).fill('8');
  await options.getByRole('radio', { name: 'Square' }).check();
  await expect(hard).not.toBeChecked();
  expect(await tonesOf(200), 'smooth').toBeGreaterThan(2);
  await hard.check();
  expect(await tonesOf(300), 'hard').toBe(2);
  await options.getByRole('radio', { name: 'Calligraphy, leaning right' }).check();
  await expect(hard).toBeChecked();
  await options.getByRole('radio', { name: 'Soft' }).check();
  await expect(hard, 'Soft has no hard edge').toBeHidden();
  for (const key of ['p', 'y']) {
    await app.press(key);
    await expect(hard, 'always hard, or a cloud of dots').toBeHidden();
  }
  for (const key of ['e', 'h', 'u']) {
    await app.press(key);
    await expect(hard, 'one setting for all of them').toBeChecked();
  }
});
