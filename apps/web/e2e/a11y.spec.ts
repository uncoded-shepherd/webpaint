import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { TOOL_INFO, TOOL_KINDS } from '@app/engine';
import type { AppPage } from './app.ts';
import { expect, test } from './fixtures.ts';

// Every screen that chrome.spec.ts and polish.spec.ts do not scan, with all of axe's
// rules. The notes about offline use only exist in a real build: offline.spec.ts.

async function scan(page: Page, what: string, problems: string[]): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  for (const { id, nodes } of violations) {
    problems.push(`${what}: ${id}: ${nodes.map(({ html }) => html.slice(0, 120)).join(' ')}`);
  }
}

async function openSubmenus(app: AppPage, menu: string, visit: (name: string) => Promise<void>) {
  const { page } = app;
  // By key: these scans are of one open submenu at a time. chrome.spec.ts has the mouse.
  const names = await page
    .getByRole('menu', { name: menu, exact: true })
    .locator(':scope > .submenu > [data-submenu]')
    .evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.submenu!));
  for (const name of names) {
    await page.locator(`[role=menu] [data-submenu="${name}"]`).press('Enter');
    await expect(page.getByRole('menu', { name, exact: true })).toBeVisible();
    await visit(name);
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const [size, viewport] of [
    ['a desktop', { width: 1280, height: 800 }],
    ['a phone', { width: 390, height: 844 }],
  ] as const) {
    test.describe(`axe finds nothing on ${size} in ${colorScheme}`, () => {
      // Without motion, or it may see a color halfway through a transition.
      test.use({ viewport, colorScheme, contextOptions: { reducedMotion: 'reduce' } });
      test.skip(
        ({ browserName }) =>
          browserName !== 'chromium' && (size === 'a phone') !== (colorScheme === 'dark'),
        'Colors and names are the same in every browser: the others do two of the four.',
      );

      test('The screen, the tools and their options', async ({ app }) => {
        test.slow();
        const { page } = app;
        const problems: string[] = [];
        await scan(page, 'first screen', problems);
        for (const kind of TOOL_KINDS) {
          const { displayName, shortcut } = TOOL_INFO[kind];
          await app.press(shortcut);
          const options = page.getByRole('region', { name: `${displayName} options` });
          if (!(await options.isVisible())) {
            await page.getByRole('button', { name: displayName, exact: true }).click();
          }
          await expect(options).toBeVisible();
          await scan(page, `options of ${kind}`, problems);
        }
        expect(problems).toEqual([]);
      });

      test('Every menu', async ({ app }) => {
        test.slow();
        const { page } = app;
        const problems: string[] = [];
        const titles = await page
          .locator('.menu-title:visible')
          .evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.title!));
        expect(titles.length).toBe(size === 'a phone' ? 1 : 8);
        for (const title of titles) {
          await page.locator(`.menu-title[data-title="${title}"]:visible`).click();
          await scan(page, title, problems);
          await openSubmenus(app, title, async (name) => {
            await scan(page, `${title} > ${name}`, problems);
          });
          await app.press('Escape');
          await expect(page.getByRole('menu')).toHaveCount(0);
        }
        await app.click({ x: 640, y: 400 }, 'right');
        await app.press('s');
        await app.click({ x: 640, y: 400 }, 'right');
        await expect(page.getByRole('menu')).toBeVisible();
        await scan(page, 'context menu', problems);
        expect(problems).toEqual([]);
      });

      test('A selection, floating content, text and the colors', async ({ app }) => {
        const { page } = app;
        const problems: string[] = [];
        await app.press('s');
        await app.press('ControlOrMeta+a');
        await expect(page.getByRole('toolbar', { name: 'Selection' })).toBeVisible();
        await scan(page, 'selection', problems);
        await app.drag([
          { x: 500, y: 400 },
          { x: 540, y: 420 },
        ]);
        await expect(page.getByRole('toolbar', { name: 'Floating picture' })).toBeVisible();
        await scan(page, 'floating picture', problems);
        await app.press('Escape');
        await app.press('Escape');
        await app.press('t');
        await app.click({ x: 300, y: 300 });
        await page.keyboard.type('Hello');
        await scan(page, 'text being typed', problems);
        await app.press('Escape');
        await app.press('ControlOrMeta+Shift+c');
        await expect(page.getByRole('region', { name: 'Colors' })).toBeVisible();
        await scan(page, 'colors', problems);
        expect(problems).toEqual([]);
      });
    });
  }
}

test('With reduced motion nothing on the page moves or fades', async ({ app }) => {
  const { page } = app;
  const moving = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('*')]
        .filter((element) => {
          const { transitionDuration, animationName } = getComputedStyle(element);
          return /[1-9]/.test(transitionDuration) || animationName !== 'none';
        })
        .map(({ className }) => String(className)),
    );
  const running = () => page.evaluate(() => document.getAnimations().length);
  const typeSomething = async () => {
    await app.press('t');
    await app.click({ x: 300, y: 300 });
    await page.keyboard.type('Hello');
    await expect(page.getByRole('region', { name: 'Text options' })).toBeVisible();
  };
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await app.press('p');
  await expect(page.locator('.tool-note')).toHaveText('Pencil');
  expect(await moving(), 'the name of the tool').toEqual([]);
  await typeSomething();
  expect(await moving()).toEqual([]);
  expect(await running(), 'the caret does not blink').toBe(0);
  await app.press('Escape');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await typeSomething();
  expect((await moving()).length, 'otherwise some do').toBeGreaterThan(0);
  // WebKit may start the blink a frame or more after the style says it.
  await expect.poll(running, { message: 'and the caret blinks' }).toBeGreaterThan(0);
});

test('A picture is made, changed and saved without a mouse', async ({ app }) => {
  const { page } = app;
  // The menus, the options, the dialogs: by Tab, the arrows, Enter and Space only.
  const tabTo = async (name: string) => {
    for (let i = 0; i < 90; i++) {
      await app.press('Tab');
      const label = await page.evaluate(
        () =>
          document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent,
      );
      if (label?.trim() === name) return;
    }
    throw new Error(`Tab never got to ${name}`);
  };
  await tabTo('Image');
  await app.press('Enter');
  await expect(page.getByRole('menu', { name: 'Image', exact: true })).toBeVisible();
  for (let i = 0; i < 30; i++) {
    const command = await page.evaluate(
      () => (document.activeElement as HTMLElement).dataset.command,
    );
    if (command === 'image.invert') break;
    await app.press('ArrowDown');
  }
  await app.press('Enter');
  expect(await app.undoDepth()).toBe(1);
  await tabTo('Save');
  await app.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Save' });
  await expect(dialog.getByRole('textbox', { name: 'File name' })).toBeFocused();
  await tabTo('Picture (PNG)');
  await app.press('ArrowDown');
  await expect(dialog.getByRole('radio', { name: 'Photo (JPEG)' })).toBeChecked();
  const download = page.waitForEvent('download');
  await app.press('Enter');
  expect((await download).suggestedFilename()).toMatch(/\.jpg$/);
});
