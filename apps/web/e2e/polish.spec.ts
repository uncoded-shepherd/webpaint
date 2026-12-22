import AxeBuilder from '@axe-core/playwright';
import { APP_NAME } from '../src/brand.ts';
import { BLACK, WHITE } from './app.ts';
import { expect, test } from './fixtures.ts';
import { picture } from './pictures.ts';

test('A color is picked from the screen where the browser can', async ({ page, app }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'EyeDropper', {
      configurable: true,
      value: class {
        open() {
          return Promise.resolve({ sRGBHex: '#12ab34' });
        }
      },
    });
  });
  await app.open();
  await app.press('ControlOrMeta+Shift+c');
  await page.getByRole('button', { name: 'Pick from screen' }).click();
  await expect(page.getByRole('button', { name: 'Color 1, #12ab34' })).toBeVisible();
});

test('Clear shows a checkerboard, and reduced motion stops the ants', async ({ app }) => {
  const { page } = app;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await app.open();
  await app.openFile({
    name: 'clear.png',
    mimeType: 'image/png',
    buffer: await picture(page, { width: 200, height: 120, paper: null, blocks: [] }),
  });
  await expect.poll(() => app.pixel(5, 5)).toEqual([0, 0, 0, 0]);
  const at = await app.where({ x: 100, y: 60 });
  const shot = await page.screenshot({ clip: { ...at, width: 64, height: 64 } });
  const tones = await page.evaluate(async (base64) => {
    const raw = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([raw]));
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const count = new Map<string, number>();
    for (let i = 0; i < data.length; i += 4) {
      const key = data.slice(i, i + 3).join();
      count.set(key, (count.get(key) ?? 0) + 1);
    }
    return [...count.values()].filter((n) => n > (canvas.width * canvas.height) / 5).length;
  }, shot.toString('base64'));
  expect(tones, 'two tones, about half each').toBe(2);

  await app.press('ControlOrMeta+a');
  await page.mouse.move(2, 2);
  const ants = () =>
    page.evaluate(() => document.querySelector<HTMLCanvasElement>('.layer.overlay')!.toDataURL());
  await app.frame();
  const still = await ants();
  await page.waitForTimeout(400);
  expect(await ants(), 'reduced motion').toBe(still);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  // The setting is read at each drawing, so something has to draw.
  await app.move({ x: 100, y: 60 });
  await page.mouse.move(2, 2);
  await expect.poll(ants, 'otherwise they march').not.toBe(still);
});

test('Escape gets out of a stroke, a selection, a menu and a dialog', async ({ app }) => {
  const { page } = app;
  await app.press('ControlOrMeta+0');
  await app.press('p');
  await app.move({ x: 500, y: 300 });
  await page.mouse.down();
  await app.move({ x: 600, y: 300 });
  expect(await app.pixel(550, 300)).toEqual(BLACK);
  await app.press('Escape');
  expect(await app.pixel(550, 300)).toEqual(WHITE);
  await page.mouse.up();
  expect(await app.undoDepth()).toBe(0);

  await app.press('ControlOrMeta+a');
  await expect(page.getByTestId('region')).toHaveText('1280 × 800');
  await app.press('Escape');
  await expect(page.getByTestId('region')).toHaveText('');

  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('menu', { name: 'Edit', exact: true })).toBeVisible();
  await app.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);

  await app.press('ControlOrMeta+Shift+e');
  await expect(page.getByRole('dialog', { name: 'Save' })).toBeVisible();
  await app.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test.describe('The other dialogs have names and enough contrast', () => {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`In ${colorScheme}`, async ({ app }) => {
      const { page } = app;
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.reload();
      await app.open();
      const scan = async (what: string) => {
        const { violations } = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .analyze();
        expect(
          violations.map(({ id, nodes }) => `${what}: ${id} ${nodes.map((n) => n.html).join(' ')}`),
        ).toEqual([]);
      };
      await app.press('ControlOrMeta+Shift+e');
      await page.getByRole('button', { name: 'More kinds' }).click();
      await expect(page.getByRole('radio', { name: 'BMP' })).toBeVisible();
      await page.getByRole('radio', { name: 'Photo (JPEG)' }).click();
      await scan('Save');
      await app.press('Escape');
      await app.menu('Image', 'Rotate by degrees…');
      await expect(page.getByRole('dialog')).toBeVisible();
      await scan('Rotate');
      await app.press('Escape');
      await app.menu('Help', `About ${APP_NAME}`);
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Licenses' })).toHaveAttribute(
        'href',
        './notices.txt',
      );
      await scan('About');
      await app.press('Escape');
      await app.menu('Image', 'Trim borders');
      await expect(page.getByRole('alert')).toContainText('nothing to trim');
      await scan('a message');
      await app.click({ x: 100, y: 100 });
      await app.menu('File', 'New…');
      await expect(page.getByRole('dialog', { name: 'New picture' })).toBeVisible();
      await scan('New picture');
      await app.press('Enter');
      await expect(page.getByRole('dialog', { name: 'Discard your changes?' })).toBeVisible();
      await scan('a question');
    });
  }
});
