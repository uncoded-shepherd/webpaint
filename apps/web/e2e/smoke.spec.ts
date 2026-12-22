import type { Page } from '@playwright/test';
import { APP_NAME } from '../src/brand.ts';
import { expect, test } from './fixtures.ts';

const hook = (page: Page) => page.waitForFunction(() => window.__webpaintTest !== undefined);

test('The page opens on a blank white canvas', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(APP_NAME);
  await expect(page.getByRole('main', { name: APP_NAME })).toBeAttached();
  await hook(page);
  const seen = await page.evaluate(() => {
    const eyes = window.__webpaintTest!;
    return {
      size: eyes.size(),
      corner: eyes.pixelAt(1279, 799),
      outside: eyes.pixelAt(1280, 0),
      undo: eyes.undoDepth(),
      revision: eyes.revision(),
    };
  });
  expect(seen).toEqual({
    size: { width: 1280, height: 800 },
    corner: [255, 255, 255, 255],
    outside: null,
    undo: 0,
    revision: 0,
  });
});

test.describe('The no-network check', () => {
  // These must fail, or the fixture proves nothing. (Not a port the browsers
  // block by themselves: Firefox never sends those.)
  test.fail();

  test('Catches a request to another origin', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      const image = new Image();
      image.src = 'http://127.0.0.1:4999/planted.png';
      return new Promise((resolve) => (image.onerror = resolve));
    });
  });

  test('Catches an error on the page', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      setTimeout(() => {
        throw new Error('planted');
      }, 0);
    });
    await page.waitForTimeout(200);
  });
});
