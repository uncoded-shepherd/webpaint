import AxeBuilder from '@axe-core/playwright';
import { APP_NAME } from '../src/brand.ts';
import { COMMANDS } from '../src/commands/commands.ts';
import { RED, WHITE } from './app.ts';
import { expect, test } from './fixtures.ts';
import { pdfOfThree } from './pictures.ts';

test('Every command is in the menu bar', async ({ app }) => {
  const { page } = app;
  const found = new Set<string>();
  const collect = async () => {
    for (const item of await page.locator('[role=menubar] [data-command]').all()) {
      found.add((await item.getAttribute('data-command'))!);
    }
  };
  const titles = await page.locator('.only-wide [data-title]').all();
  await titles[0]!.click();
  for (const title of titles) {
    await title.hover();
    await collect();
    for (const submenu of await page.locator('[role=menubar] [data-submenu]').all()) {
      await submenu.hover();
      await collect();
    }
  }
  // Where the browser cannot do these they are left out, and Node cannot do them.
  for (const optional of ['file.capture', 'file.share']) found.delete(optional);
  // The Shapes entry is a submenu with every shape, in the place of the command.
  const inMenus = COMMANDS.map(({ id }) => id).filter((id) => id !== 'tools.shape');
  expect([...found].sort()).toEqual(inMenus.sort());
});

test('The menus work by keyboard alone', async ({ app }) => {
  const { page } = app;
  await page.getByRole('menuitem', { name: 'File', exact: true }).focus();
  await app.press('ArrowRight');
  await app.press('ArrowRight');
  await app.press('ArrowDown');
  await expect(page.getByRole('menu', { name: 'View' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /^Zoom in/ })).toBeFocused();
  await app.press('a');
  await expect(page.getByRole('menuitem', { name: /^Actual size/ })).toBeFocused();
  await app.press('Enter');
  expect(await app.zoom()).toBe(1);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(app.canvas, 'the canvas has the keyboard back').toBeFocused();

  await page.getByRole('menuitem', { name: 'Tools', exact: true }).focus();
  await app.press('ArrowDown');
  // The tools in the order of the rail: Shapes is the eighth.
  for (let i = 0; i < 7; i++) await app.press('ArrowDown');
  await app.press('ArrowRight');
  await expect(page.getByRole('menuitemcheckbox', { name: /^Line/ })).toBeFocused();
  await app.press('ArrowLeft');
  await expect(page.getByRole('menuitem', { name: 'Shapes' })).toBeFocused();
  await app.press('Escape');
  await expect(page.getByRole('menuitem', { name: 'Tools', exact: true })).toBeFocused();
});

test('The palette sets Color 1, and Color 2 with the right button', async ({ app }) => {
  const { page } = app;
  await expect(page.getByRole('group', { name: 'Palette' }).getByRole('button')).toHaveCount(14);
  await page.getByRole('button', { name: '#ff0000' }).click();
  await page.getByRole('button', { name: '#0000ff' }).click({ button: 'right' });
  await expect(page.getByRole('button', { name: 'Color 1, #ff0000' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Color 2, #0000ff' })).toBeVisible();
  await app.press('x');
  await expect(page.getByRole('button', { name: 'Color 1, #0000ff' })).toBeVisible();
});

test('The rail moves to the bottom and is there on the next visit', async ({ app }) => {
  const { page } = app;
  await app.press('ControlOrMeta+Alt+t');
  const palette = page.getByRole('group', { name: 'Palette' }).getByRole('button');
  await expect(palette).toHaveCount(28);
  const below = async () => {
    const rail = (await page.locator('.rail').boundingBox())!;
    const canvas = (await app.canvas.boundingBox())!;
    return rail.y >= canvas.y + canvas.height;
  };
  expect(await below()).toBe(true);
  await app.open();
  await expect(palette).toHaveCount(28);
  expect(await below()).toBe(true);
});

test('The options are those of the tool and stay next to the canvas', async ({ app }) => {
  const { page } = app;
  const options = page.locator('.options');
  await page.getByRole('button', { name: 'Eraser' }).click();
  await expect(options.getByRole('slider', { name: 'Size' })).toBeVisible();
  await expect(options.getByRole('slider', { name: 'Flow' })).toBeHidden();
  await app.press('b');
  await expect(options.getByRole('slider', { name: 'Flow' })).toBeHidden();
  await app.press('y');
  await expect(
    options.getByRole('slider', { name: 'Flow' }),
    'only the spray can has a flow',
  ).toBeVisible();
  await app.press('b');
  await app.click({ x: 900, y: 600 });
  await expect(options, 'in sight while drawing').toBeVisible();
  const brush = page.getByRole('button', { name: 'Brush', exact: true });
  await brush.click();
  await expect(options).toBeHidden();
  await app.press('e');
  await expect(options, 'closed stays closed').toBeHidden();
  await brush.click();
  await brush.click();
  await expect(options).toBeVisible();
});

test('The page has a heading that is heard and not seen', async ({ app }) => {
  const heading = app.page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText(APP_NAME);
  const box = (await heading.boundingBox())!;
  expect(box.width * box.height).toBeLessThanOrEqual(1);
  // It takes no row of the layout: the menus still start at the top.
  expect((await app.page.locator('.menu-bar').boundingBox())!.y).toBe(0);
});

test('With the options closed, a click with the text tool moves nothing under the pointer', async ({
  app,
}) => {
  const { page } = app;
  const options = page.locator('.options');
  await options.getByRole('button', { name: 'Close options' }).click();
  await app.press('t');
  const sheet = page.locator('.sheet');
  const before = await sheet.boundingBox();
  await page.mouse.click(900, 300);
  await expect(options, 'closed stays closed').toBeHidden();
  expect(await sheet.boundingBox()).toEqual(before);
  const field = await page.getByRole('textbox', { name: 'Text', exact: true }).boundingBox();
  expect(Math.abs(field!.x - 900), 'the letters start where the click was').toBeLessThan(40);
});

for (const width of [1280, 390]) {
  test(`At ${width} px no button of the status bar moves as the pointer comes and goes`, async ({
    app,
  }) => {
    const { page } = app;
    await page.setViewportSize({ width, height: 760 });
    await app.openFile({
      name: 'three.pdf',
      mimeType: 'application/pdf',
      buffer: pdfOfThree().bytes,
    });
    const bar = page.locator('.status-bar');
    await expect(bar).toContainText('Page 1 of 3');
    const places = () =>
      bar.locator('button').evaluateAll((all) => all.map((one) => one.getBoundingClientRect().x));
    const right = () => bar.evaluate((it) => [it.scrollWidth, it.clientWidth] as const);
    await page.mouse.move(width / 2, 5);
    const before = await places();
    expect(before, 'the page shown, and zoom').toHaveLength(5);
    await app.press('m');
    await app.drag([
      { x: 20, y: 20 },
      { x: 90, y: 90 },
    ]);
    expect(await places(), 'over the picture, with a selection').toEqual(before);
    const [content, room] = await right();
    expect(content, 'nothing sticks out').toBeLessThanOrEqual(room);
    await page.mouse.move(width / 2, 5);
    expect(await places(), 'and away again').toEqual(before);
  });
}

test('On a phone the text is not typed under the options', async ({ app }) => {
  const { page } = app;
  await page.setViewportSize({ width: 390, height: 760 });
  await page.getByRole('button', { name: 'Text', exact: true }).click();
  const options = page.locator('.options');
  await expect(options).toBeVisible();
  await app.click({ x: 300, y: 100 });
  await expect(options).toBeHidden();
  await page.keyboard.type('Here');
  // They are one tap away, for the text that is being typed.
  await page.getByRole('button', { name: 'Text', exact: true }).click();
  await expect(options).toBeVisible();
  await options.getByRole('button', { name: 'More' }).click();
  await options.getByRole('button', { name: 'Bold' }).click();
  await options.getByRole('button', { name: 'Close options' }).click();
  await page.keyboard.type(' too');
  await app.press('ControlOrMeta+Enter');
  const texts = await page.evaluate(() => window.__webpaintTest!.textObjects());
  expect(texts.map(({ runs }) => runs.map(({ text }) => text).join(''))).toEqual(['Here too']);
});

test('On a phone the options lie over the canvas until the first stroke', async ({ app }) => {
  const { page } = app;
  await page.setViewportSize({ width: 390, height: 760 });
  const options = page.locator('.options');
  await expect(options).toBeHidden();
  const eraser = page.getByRole('button', { name: 'Eraser', exact: true });
  await eraser.click();
  await expect(options).toBeVisible();
  await app.click({ x: 300, y: 100 });
  await expect(options).toBeHidden();
  await app.click({ x: 400, y: 100 });
  await expect(options, 'and it stays away for this tool').toBeHidden();
  expect(await app.undoDepth(), 'the first tap draws as well').toBe(2);
  await eraser.click();
  await options.getByRole('button', { name: 'Close options' }).click();
  await expect(options).toBeHidden();
});

test('The color panel takes a hex value and keeps what was used', async ({ app }) => {
  const { page } = app;
  await app.press('ControlOrMeta+Shift+c');
  const hex = page.getByLabel('Hex');
  await hex.fill('');
  // b, e and x are tools and a swap everywhere but here.
  await page.keyboard.type('be11ee');
  await app.press('Enter');
  await expect(page.getByRole('button', { name: 'Color 1, #be11ee' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Eraser' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await app.press('p');
  await app.press('ControlOrMeta+0');
  await app.click({ x: 900, y: 400 });
  expect(await app.pixel(900, 400)).toEqual([0xbe, 0x11, 0xee, 255]);
});

test('After a click on a tool the keys still belong to the canvas', async ({ app }) => {
  const { page } = app;
  await page.getByRole('button', { name: 'Pencil' }).click();
  await expect(app.canvas).toBeFocused();
  await page.getByRole('button', { name: '#ff0000' }).click();
  await app.press('ControlOrMeta+0');
  await app.click({ x: 900, y: 400 });
  expect(await app.pixel(900, 400)).toEqual(RED);
  await page.getByRole('button', { name: /^Undo/ }).click();
  expect(await app.pixel(900, 400)).toEqual(WHITE);
});

test('A dialog keeps the keyboard, closes with Escape and gives it back', async ({ app }) => {
  const { page } = app;
  await app.press('ControlOrMeta+Alt+r');
  const dialog = page.getByRole('dialog', { name: 'Image size' });
  await expect(dialog.getByRole('textbox', { name: 'Width' })).toBeFocused();
  await dialog.getByRole('textbox', { name: 'Width' }).fill('640');
  await expect(dialog.getByRole('textbox', { name: 'Height' })).toHaveValue('400');
  await dialog.getByRole('textbox', { name: 'Width' }).fill('99999');
  await expect(dialog.getByRole('alert')).toContainText('Too large');
  await expect(dialog.getByRole('button', { name: 'Apply' })).toBeDisabled();
  await app.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(app.canvas).toBeFocused();
  expect(await app.size()).toEqual({ width: 1280, height: 800 });
});

test('A page with unsaved work asks before it is left', async ({ app }) => {
  const { page } = app;
  await app.click({ x: 900, y: 400 });
  await expect(page).toHaveTitle(/^• /);
  let asked = '';
  page.on('dialog', (dialog) => {
    asked = dialog.type();
    void dialog.accept();
  });
  await page.reload();
  expect(asked).toBe('beforeunload');
});

test.describe('Every control has a name and enough contrast', () => {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`In ${colorScheme}`, async ({ app }) => {
      // Some twenty scans, each of the whole page.
      test.slow();
      const { page } = app;
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      // Afresh, or the scan may see a color halfway through its transition.
      await page.reload();
      const scan = async (what: string) => {
        const { violations } = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .analyze();
        expect(
          violations.map(({ id, nodes }) => `${what}: ${id} ${nodes.map((n) => n.html).join(' ')}`),
        ).toEqual([]);
      };
      await scan('first screen');
      for (const key of ['p', 'b', 'y', 'h', 'c', 'u', 'n', 'k', 'm', 'r', 's']) {
        await app.press(key);
        await scan(`options of ${key}`);
      }
      await app.press('ControlOrMeta+Shift+c');
      await scan('color panel');
      await app.press('Escape');
      await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
      await scan('menu');
      await app.press('Escape');
      for (const key of ['ControlOrMeta+Alt+r', 'ControlOrMeta+Alt+s', 'ControlOrMeta+/']) {
        await app.press(key);
        await expect(page.getByRole('dialog')).toBeVisible();
        await scan(`dialog ${key}`);
        await app.press('Escape');
        await expect(page.getByRole('dialog')).toBeHidden();
      }
    });
  }
});

test.describe('In a narrow window', () => {
  test.use({ viewport: { width: 390, height: 780 } });
  test('All tools, both colors and every menu are there, and nothing sticks out', async ({
    app,
  }) => {
    const { page } = app;
    for (const button of await page.locator('.rail button').all()) {
      const box = (await button.boundingBox())!;
      expect(box.x >= 0 && box.x + box.width <= 390, await button.innerHTML()).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await app.press('Escape');
    await app.menu('Menu', 'View', 'Actual size');
    expect(await app.zoom()).toBe(1);
  });

  test('With a mouse, no menu title moves as the pointer passes or others open', async ({
    app,
  }) => {
    const { page } = app;
    await page.getByRole('menuitem', { name: 'Menu', exact: true }).click();
    const title = (name: string) => page.locator(`[data-submenu="${name}"]`);
    const top = async (name: string) => Math.round((await title(name).boundingBox())!.y);
    const names = ['File', 'Edit', 'View', 'Image', 'Tools', 'Text', 'Help'];
    const before = await Promise.all(names.map(top));
    for (const name of names) await title(name).hover();
    expect(await Promise.all(names.map(top)), 'passing over them').toEqual(before);

    await title('Text').click();
    await expect(page.getByRole('menu', { name: 'Text', exact: true })).toBeVisible();
    await title('View').click();
    // The list is longer than the window by now, so get there as a person would.
    await title('Help').hover();
    const place = await top('Help');
    await title('Help').click();
    await expect(page.getByRole('menu', { name: 'Help', exact: true })).toBeVisible();
    expect(await top('Help'), 'still under the pointer').toBe(place);
    await title('Text').click();
    await expect(page.getByRole('menu', { name: 'Text', exact: true })).toBeHidden();
    await expect(page.getByRole('menu', { name: 'View', exact: true })).toBeVisible();
  });
});

test.describe('By touch', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true });

  for (const kind of ['touch', 'mouse']) {
    test(`A tap opens the menu and what is in it, also when its click says ${kind}`, async ({
      app,
    }) => {
      const { page } = app;
      // An iPhone sends a finger's press, and then a click that can say "mouse".
      const tap = (locator: ReturnType<typeof page.locator>) =>
        locator.evaluate((element, clickKind) => {
          const common = { bubbles: true, cancelable: true, isPrimary: true, pointerId: 7 };
          for (const type of ['pointerover', 'pointerenter', 'pointerdown', 'pointerup']) {
            element.dispatchEvent(
              new PointerEvent(type, { ...common, pointerType: 'touch', button: 0 }),
            );
          }
          element.dispatchEvent(
            new PointerEvent('click', { ...common, pointerType: clickKind, detail: 1 }),
          );
        }, kind);
      const button = page.getByRole('menuitem', { name: 'Menu', exact: true });
      const view = page.locator('[data-submenu="View"]');
      const inView = page.getByRole('menu', { name: 'View', exact: true });
      await tap(button);
      await expect(view).toBeVisible();
      await tap(view);
      await expect(inView).toBeVisible();
      await tap(view);
      await expect(inView).toBeHidden();
      await tap(button);
      await expect(view).toBeHidden();
    });
  }

  test('A real tap runs a command from the menu', async ({ app }) => {
    const { page } = app;
    await page.getByRole('menuitem', { name: 'Menu', exact: true }).tap();
    await page.locator('[data-submenu="View"]').tap();
    await page.getByRole('menuitem', { name: /^Actual size/ }).tap();
    await expect(page.getByRole('menu')).toHaveCount(0);
    expect(await app.zoom()).toBe(1);
  });
});
