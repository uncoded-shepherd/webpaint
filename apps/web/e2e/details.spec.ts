import { readFileSync } from 'node:fs';
import { APP_NAME } from '../src/brand.ts';
import { AppPage, BLACK, WHITE, pickKind } from './app.ts';
import { expect, test } from './fixtures.ts';
import { decoded } from './pictures.ts';

test('All tools, both colors and the palette stay in the window, whatever is armed', async ({
  app,
}) => {
  const { page } = app;
  const outside = () =>
    page.locator('.rail button').evaluateAll((buttons) =>
      buttons
        .filter((button) => {
          const { x, y, right, bottom, width, height } = button.getBoundingClientRect();
          const onTop = document.elementFromPoint(x + width / 2, y + height / 2);
          return (
            x < 0 ||
            y < 0 ||
            right > innerWidth ||
            bottom > innerHeight ||
            // The two color wells lie over each other on purpose.
            (!button.contains(onTop) && !button.closest('.colour-pair'))
          );
        })
        .map((button) => button.getAttribute('aria-label')),
    );
  await expect(page.locator('.tools button')).toHaveCount(15);
  for (const edge of ['left', 'bottom']) {
    for (const key of ['p', 'b', 'y', 'u', 'm', 't', 's']) {
      await app.press(key);
      expect(await outside(), `${edge}, ${key}`).toEqual([]);
    }
    await app.press('ControlOrMeta+Alt+t');
  }
  const one = (await page.getByRole('button', { name: /^Color 1,/ }).boundingBox())!;
  const two = (await page.getByRole('button', { name: /^Color 2,/ }).boundingBox())!;
  expect(two.x, 'the second color looks out from behind the first').toBeLessThan(one.x + one.width);
  expect(two.y).toBeLessThan(one.y + one.height);
  expect(two.x + two.width).toBeGreaterThan(one.x + one.width);
});

test('The menu offers only what can run', async ({ app }) => {
  const { page } = app;
  const isOff = async (title: string, name: RegExp) => {
    await page.getByRole('menuitem', { name: title, exact: true }).click();
    const item = page.getByRole('menuitem', { name }).first();
    const off = await item.isDisabled();
    await app.press('Escape');
    return off;
  };
  expect(await isOff('Edit', /^Undo/)).toBe(true);
  expect(await isOff('Edit', /^Cut/)).toBe(true);
  expect(await isOff('Image', /^Crop/)).toBe(true);
  await app.click({ x: 500, y: 300 });
  expect(await isOff('Edit', /^Undo/)).toBe(false);
  expect(await isOff('Edit', /^Redo/)).toBe(true);
  await app.press('ControlOrMeta+a');
  expect(await isOff('Edit', /^Cut/)).toBe(false);
  expect(await isOff('Image', /^Crop/)).toBe(false);
});

test('Every control can be reached by Tab, and shows that it was', async ({ app, browserName }) => {
  test.slow();
  // Safari's Tab goes to fields only; Option and Tab goes to everything.
  const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
  const { page } = app;
  const walk = async (what: string, atLeast: number) => {
    const all = await page.evaluate(() => {
      const root = document.querySelector('dialog[open]') ?? document;
      for (const old of document.querySelectorAll('[data-stop]')) old.removeAttribute('data-stop');
      const found = [
        ...root.querySelectorAll<HTMLElement>('button, input, select, [tabindex]'),
      ].filter(
        (element) =>
          element.tabIndex >= 0 &&
          !element.matches(':disabled') &&
          element.checkVisibility() &&
          // The arrow keys go round inside a group: one stop for all of it.
          !(element instanceof HTMLInputElement && element.type === 'radio' && !element.checked),
      );
      found.forEach((element, i) => {
        element.dataset['stop'] = String(i);
      });
      return found.length;
    });
    expect(all, what).toBeGreaterThanOrEqual(atLeast);
    // From the first one on: past the last, a browser may go to its own buttons.
    await page.evaluate(() => {
      const first = document.querySelector<HTMLElement>('[data-stop="0"]')!;
      const start = document.createElement('span');
      start.tabIndex = -1;
      first.before(start);
      start.dataset['start'] = '';
      start.focus();
    });
    const seen = new Set<string>();
    const plain = new Set<string>();
    for (let i = 0; i < all + 6; i += 1) {
      await app.press(tab);
      if (i === 0) await page.evaluate(() => document.querySelector('[data-start]')!.remove());
      const now = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement;
        const own = getComputedStyle(element);
        // A radio button is invisible, and the label round it wears the ring.
        const round = element.parentElement ? getComputedStyle(element.parentElement) : own;
        // The name in the Save dialog shares its frame with the ending.
        const frame = getComputedStyle(element.closest('.file-name') ?? element);
        const hasRing = [own, round, frame, getComputedStyle(element, '::after')].some(
          ({ outlineStyle, outlineWidth }) =>
            outlineStyle !== 'none' && parseFloat(outlineWidth) >= 2,
        );
        return { stop: element.dataset['stop'], hasRing, html: element.outerHTML.slice(0, 120) };
      });
      if (now.stop === undefined) continue;
      seen.add(now.stop);
      if (!now.hasRing) plain.add(now.html);
    }
    expect([...plain], `${what}: without a ring`).toEqual([]);
    const missed = await page.evaluate(
      (reached) =>
        [...document.querySelectorAll<HTMLElement>('[data-stop]')]
          .filter(({ dataset }) => !reached.includes(dataset['stop']!))
          .map((element) => element.outerHTML.slice(0, 120)),
      [...seen],
    );
    expect(missed, `${what}: never reached`).toEqual([]);
  };
  await app.press('p');
  await app.press('b');
  await app.press('ControlOrMeta+Shift+c');
  await walk('the first screen and the colors', 35);
  await app.press('Escape');
  for (const [key, atLeast] of [
    ['ControlOrMeta+Shift+e', 5],
    ['ControlOrMeta+Alt+s', 3],
    ['ControlOrMeta+Alt+r', 5],
  ] as const) {
    await app.press(key);
    await expect(page.getByRole('dialog')).toBeVisible();
    await walk(key, atLeast);
    await app.press('Escape');
  }
});

test('Above 400% the pixel under the pointer has a frame', async ({ app }) => {
  await app.press('ControlOrMeta+0');
  await app.press('p');
  await app.press("ControlOrMeta+'");
  const framed = async () => {
    await app.move({ x: 640, y: 400 });
    const place = await app.where({ x: 640, y: 400 });
    await app.frame();
    return app.page.evaluate(({ x, y }) => {
      const layer = document.querySelector<HTMLCanvasElement>('.layer.overlay')!;
      const { left, top } = layer.getBoundingClientRect();
      const ctx = layer.getContext('2d')!;
      const dpr = devicePixelRatio;
      const ink = (dx: number, dy: number, reach: number) =>
        ctx
          .getImageData(
            (x + dx - left - reach) * dpr,
            (y + dy - top - reach) * dpr,
            2 * reach * dpr,
            2 * reach * dpr,
          )
          .data.some((v, i) => i % 4 === 3 && v > 0);
      return {
        middle: ink(0, 0, 2),
        sides: [ink(-4, 0, 2), ink(4, 0, 2), ink(0, -4, 2), ink(0, 4, 2)],
      };
    }, place);
  };
  for (let i = 0; i < 3; i += 1) await app.press('ControlOrMeta+=');
  expect(await app.zoom()).toBe(8);
  expect(await framed()).toEqual({ middle: false, sides: [true, true, true, true] });
});

test('A pen draws like the mouse', async ({ app }) => {
  await app.press('ControlOrMeta+0');
  await app.press('p');
  const [from, to] = [await app.where({ x: 500, y: 300 }), await app.where({ x: 600, y: 300 })];
  await app.canvas.evaluate(
    (canvas, points) => {
      const send = (type: string, at: { x: number; y: number }, buttons: number) =>
        canvas.dispatchEvent(
          new PointerEvent(type, {
            pointerId: 7,
            pointerType: 'pen',
            isPrimary: true,
            bubbles: true,
            cancelable: true,
            button: type === 'pointermove' ? -1 : 0,
            buttons,
            pressure: buttons ? 0.4 : 0,
            clientX: at.x,
            clientY: at.y,
          }),
        );
      // A pen that a script plays cannot be captured.
      canvas.setPointerCapture = () => undefined;
      send('pointerdown', points[0]!, 1);
      send('pointermove', points[1]!, 1);
      send('pointerup', points[1]!, 0);
    },
    [from, to],
  );
  expect(await app.pixel(550, 300)).toEqual(BLACK);
  expect(await app.undoDepth()).toBe(1);
});

test('Shift draws a line at 45 degrees', async ({ app }) => {
  await app.press('ControlOrMeta+0');
  await app.press('u');
  await app.page.getByRole('radio', { name: 'Line', exact: true }).check();
  await app.drag(
    [
      { x: 500, y: 300 },
      { x: 600, y: 385 },
    ],
    'left',
    'Shift',
  );
  expect(await app.pixel(540, 340)).toEqual(BLACK);
  await app.press('ControlOrMeta+z');
  await app.page.getByRole('radio', { name: 'Ellipse', exact: true }).check();
  await app.page.getByRole('radio', { name: 'Fill', exact: true }).check();
  await app.drag(
    [
      { x: 500, y: 300 },
      { x: 600, y: 340 },
    ],
    'left',
    'Shift',
  );
  expect(await app.pixel(550, 390), 'a circle, as tall as wide').toEqual(BLACK);
  expect(await app.pixel(505, 305)).toEqual(WHITE);
});

test('Quality makes a smaller file, and BMP puts Color 2 under what is clear', async ({ app }) => {
  const { page } = app;
  await app.press('b');
  await app.drag([
    { x: 300, y: 200 },
    { x: 700, y: 500 },
    { x: 900, y: 200 },
  ]);
  const jpeg = (quality: string) =>
    app.download(async () => {
      await app.press('ControlOrMeta+Shift+e');
      await pickKind(page.getByRole('dialog'), 'JPEG');
      await page.getByRole('slider', { name: 'Quality' }).fill(quality);
      await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    });
  const [fine, coarse] = [await jpeg('100'), await jpeg('10')];
  expect(coarse.bytes.length).toBeLessThan(fine.bytes.length / 2);

  await app.press('ControlOrMeta+a');
  await app.menu('Edit', 'Make transparent');
  await page.getByRole('button', { name: '#0000ff' }).click({ button: 'right' });
  const bmp = await app.save('BMP');
  const { pixels } = await decoded(page, bmp.bytes, 'image/bmp', [[30, 30]]);
  expect(pixels[0]).toEqual([0, 0, 255, 255]);
});

test('The color panel mixes a color with the pointer and the keys, and has alpha', async ({
  app,
}) => {
  const { page } = app;
  await app.press('ControlOrMeta+Shift+c');
  const hex = page.getByLabel('Hex');
  await hex.fill('ff0000');
  await app.press('Enter');
  await page.getByRole('slider', { name: 'Hue' }).fill('120');
  await expect(page.getByRole('button', { name: 'Color 1, #00ff00' })).toBeVisible();
  const field = (await page
    .getByRole('slider', { name: 'Saturation and brightness' })
    .boundingBox())!;
  await page.mouse.click(field.x + field.width / 2, field.y + field.height / 2);
  await expect(hex).toHaveValue(/^[4-9a-c][0-9a-f][7-8][0-9a-f]/);
  await page.getByRole('slider', { name: 'Opacity' }).fill('50');
  await app.press('Escape');
  await app.press('k');
  await app.click({ x: 700, y: 400 });
  const [red, green, , alpha] = (await app.pixel(700, 400))!;
  expect(green).toBeGreaterThan(red);
  expect(Math.abs(alpha - 128), 'a fill lays down the color with its alpha').toBeLessThan(2);
  await app.press('ControlOrMeta+Shift+c');
  await expect(page.locator('.picker').getByRole('group', { name: /Recent/ })).toBeVisible();
});

test('The Save dialog says how large an icon will be', async ({ app }) => {
  const { page } = app;
  await app.press('ControlOrMeta+Shift+e');
  const dialog = page.getByRole('dialog', { name: 'Save' });
  await expect(dialog.getByText('1280 × 800 px')).toBeVisible();
  await pickKind(dialog, 'ICO');
  await expect(dialog.getByText('256 × 256 px')).toBeVisible();
});

test('About links to the code, and asks nothing of it until the link is clicked', async ({
  app,
}) => {
  const { page } = app;
  const context = page.context();
  const code = 'https://github.com/uncoded-shepherd/webpaint';
  const asked: string[] = [];
  context.on('request', (request) => asked.push(request.url()));
  await context.route('https://github.com/**', (route) => route.fulfill({ body: 'The code' }));

  await context.setOffline(true);
  await app.menu('Help', `About ${APP_NAME}`);
  const about = page.getByRole('dialog', { name: `About ${APP_NAME}` });
  await expect(about).toContainText(`${APP_NAME} is free and open source. Code on GitHub`);
  const { version } = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as { version: string };
  const build = await page.locator('meta[name="build"]').getAttribute('content');
  expect(build, 'the offline build names itself').toMatch(/^[0-9a-f]{16}-/);
  await expect(about.locator('.about-version')).toHaveText(
    `Version ${version}, build ${build!.slice(0, 8)}`,
  );
  await expect(about).toContainText('Free software under the MIT license.');
  const link = about.getByRole('link', { name: 'Code on GitHub', exact: true });
  await expect(link).toHaveAttribute('href', code);
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(link).toHaveAttribute('target', '_blank');
  await link.hover();
  await link.focus();
  await expect(link).toBeFocused();
  await page.waitForTimeout(300);
  expect(asked, 'opening About').toEqual([]);

  await context.setOffline(false);
  const opened = context.waitForEvent('page');
  await page.keyboard.press('Enter');
  const tab = await opened;
  await tab.waitForURL(code);
  expect(await tab.evaluate(() => [document.referrer, window.opener])).toEqual(['', null]);
  await expect(about, 'the picture stays where it was').toBeVisible();
});

for (const [address, isSecure] of [
  ['http://paint.example/', false],
  ['http://192.0.2.7:8080/', false],
  ['https://paint.example/', true],
] as const) {
  test.describe(`About, at ${address}`, () => {
    test.use({ baseURL: address });

    test(isSecure ? 'says nothing about addresses' : 'says what works', async ({ page }) => {
      // The same files at another address, as a proxy gives them out.
      await page.route(`${address}**`, async (route) => {
        const { pathname } = new URL(route.request().url());
        const response = await page.request.get(`http://127.0.0.1:4173${pathname}`);
        await route.fulfill({ response });
      });
      const app = new AppPage(page);
      await app.open();
      expect(await page.evaluate(() => isSecureContext)).toBe(isSecure);
      await app.menu('Help', `About ${APP_NAME}`);
      const about = page.getByRole('dialog', { name: `About ${APP_NAME}` });
      await expect(about).toContainText('never leave this computer');
      if (isSecure) {
        await expect(about).not.toContainText(/https?|connection|installed/i);
      } else {
        await expect(about).toContainText('Drawing, opening and saving all work here.');
        await expect(about).toContainText(/https address .* installed, work without a connection/);
        await expect(about).not.toContainText(/\bneeds?\b|plain|cannot|secure/i);
      }
    });
  });
}
