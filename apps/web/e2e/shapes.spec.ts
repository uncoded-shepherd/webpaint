import { SHAPE_KINDS, SHAPE_NAMES } from '@app/engine';
import type { AppPage, At } from './app.ts';
import { BLACK, WHITE } from './app.ts';
import { expect, test } from './fixtures.ts';

const A = { x: 420, y: 200 };
const B = { x: 620, y: 360 };
const MIDDLE = { x: 520, y: 280 };

const pick = async (app: AppPage, name: string): Promise<void> => {
  await app.press('p');
  await app.press('u');
  await app.page.getByRole('radio', { name, exact: true }).check();
};
const option = (app: AppPage, name: string) =>
  app.page.getByRole('radio', { name, exact: true }).check();
const at = (app: AppPage, { x, y }: At) => app.pixel(x, y);

test('Every shape draws, and is one step', async ({ app }) => {
  // Some hundred moves of the pointer, which take WebKit half a minute on a busy machine.
  test.slow();
  for (const kind of SHAPE_KINDS) {
    await pick(app, SHAPE_NAMES[kind]);
    if (kind === 'polygon') {
      for (const corner of [A, { x: 620, y: 200 }, B]) await app.click(corner);
      await app.press('Enter');
    } else {
      await app.drag([A, MIDDLE, B]);
      if (kind === 'curve') await app.drag([MIDDLE, { x: 480, y: 340 }]);
    }
    expect(await app.undoDepth(), kind).toBe(1);
    await expect(app.page.getByRole('button', { name: /^Undo/ }), kind).toHaveAccessibleName(
      new RegExp(SHAPE_NAMES[kind]),
    );
    await app.press('ControlOrMeta+z');
    expect(await app.undoDepth(), kind).toBe(0);
    expect(await at(app, A)).toEqual(WHITE);
  }
});

test('The shape keys: U, A for an arrow, Alt and a digit for the first nine', async ({ app }) => {
  const chosen = (name: string) =>
    expect(app.page.getByRole('radio', { name, exact: true })).toBeChecked();
  await app.press('a');
  await chosen('Arrow');
  for (const [i, kind] of SHAPE_KINDS.slice(0, 9).entries()) {
    await app.press('p');
    await app.press(`Alt+Digit${i + 1}`);
    await chosen(SHAPE_NAMES[kind]);
  }
});

test('A closed shape is an outline, filled, or both; a line has no style', async ({ app }) => {
  await app.press('ControlOrMeta+0');
  await pick(app, 'Rectangle');
  const inside: (readonly number[] | null)[] = [];
  for (const style of ['Outline', 'Fill', 'Outline and fill']) {
    await option(app, style);
    await app.drag([A, B]);
    expect(await at(app, { x: 420, y: 280 }), `${style}: the edge`).toEqual(BLACK);
    inside.push(await at(app, MIDDLE));
    await app.press('ControlOrMeta+z');
  }
  expect(inside).toEqual([WHITE, BLACK, WHITE]);
  await option(app, 'Line');
  await expect(app.page.getByRole('group', { name: 'Style', exact: true })).toBeHidden();
});

test('A dashed line has gaps, and a wide one is wide', async ({ app }) => {
  await pick(app, 'Line');
  await option(app, 'Dashed');
  await app.page.getByRole('slider', { name: 'Line' }).fill('8');
  await app.drag([
    { x: 420, y: 300 },
    { x: 820, y: 300 },
  ]);
  const row: string[] = [];
  for (let x = 430; x < 520; x += 2) row.push(String((await app.pixel(x, 300))![0]));
  expect(new Set(row)).toContain('0');
  expect(new Set(row)).toContain('255');
});

test('Shift makes a square', async ({ app }) => {
  await pick(app, 'Rectangle');
  await option(app, 'Fill');
  await app.drag([A, { x: 520, y: 240 }], 'left', 'Shift');
  expect(await app.pixel(510, 290), 'as tall as wide').toEqual(BLACK);
  expect(await app.pixel(540, 310)).toEqual(WHITE);
});

test('A curve waits for its bend, and Escape leaves no trace', async ({ app }) => {
  await pick(app, 'Curve');
  await app.drag([A, { x: 620, y: 200 }]);
  expect(await app.undoDepth(), 'only the line so far').toBe(0);
  expect(await app.pixel(520, 200)).toEqual(BLACK);
  await app.press('Escape');
  expect(await app.pixel(520, 200)).toEqual(WHITE);
  await app.drag([A, { x: 620, y: 200 }]);
  await app.drag([MIDDLE, { x: 520, y: 400 }]);
  expect(await app.undoDepth()).toBe(1);
  expect(await app.pixel(520, 200), 'bent away').toEqual(WHITE);
});

test('A polygon follows the pointer, closes on Enter or its first corner', async ({ app }) => {
  await pick(app, 'Polygon');
  await option(app, 'Outline');
  await app.click(A);
  await app.move({ x: 620, y: 200 });
  expect(await app.pixel(520, 200), 'the side to come').toEqual(BLACK);
  await app.press('Enter');
  expect(await app.pixel(520, 200), 'one corner is no polygon').toEqual(WHITE);
  expect(await app.undoDepth()).toBe(0);

  await app.click(A);
  await app.click({ x: 620, y: 200 });
  await app.click(B);
  await app.press('Escape');
  expect(await app.pixel(520, 200), 'Escape leaves no trace').toEqual(WHITE);
  expect(await app.undoDepth()).toBe(0);

  await app.click(A);
  await app.click({ x: 620, y: 200 });
  await app.click(B);
  await app.click(A);
  expect(await app.undoDepth(), 'closed where it began').toBe(1);
  expect(await app.pixel(520, 200)).toEqual(BLACK);
});

test('Arming another tool keeps a shape that was waiting', async ({ app }) => {
  await pick(app, 'Curve');
  await app.drag([A, { x: 620, y: 200 }]);
  await app.press('b');
  expect(await app.undoDepth()).toBe(1);
  expect(await app.pixel(520, 200)).toEqual(BLACK);
});

test('Snap to grid puts corners on the grid', async ({ app }) => {
  await app.press("ControlOrMeta+Shift+'");
  await app.menu('View', 'Grid of 64 px');
  await pick(app, 'Rectangle');
  await option(app, 'Fill');
  await app.drag([
    { x: 440, y: 200 },
    { x: 590, y: 330 },
  ]);
  expect(await app.pixel(450, 194), 'from 448, 192').toEqual(BLACK);
  expect(await app.pixel(444, 194)).toEqual(WHITE);
  expect(await app.pixel(570, 316), 'to 576, 320').toEqual(BLACK);
  expect(await app.pixel(584, 316)).toEqual(WHITE);
});
