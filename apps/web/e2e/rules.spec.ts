import type { Page } from '@playwright/test';
import { AppPage } from './app.ts';
import { expect, test } from './fixtures.ts';

// The hard rules of AGENTS.md, watched in the running app. Each watch is also
// shown a violation, or its silence would prove nothing. That the test hook is
// not in the real build is checked where that build is made: scripts/build.test.ts.

/**
 * Every way a page has of writing to the disk by itself, whatever it is called:
 * the pickers, and all that a file handle can do but read.
 */
async function watchDisk(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const touched: string[] = [];
    Object.assign(window, { touched });
    const watch = (owner: object, name: string) => {
      Object.defineProperty(owner, name, {
        configurable: true,
        value: () => {
          touched.push(name);
          return Promise.reject(new DOMException('watched', 'AbortError'));
        },
      });
    };
    const pickers = Object.getOwnPropertyNames(window).filter((n) => /^show\w+Picker$/.test(n));
    // Watched also where the browser has none, in case the app asks blindly.
    for (const name of [...pickers, 'show' + 'SaveFilePicker', 'show' + 'DirectoryPicker']) {
      watch(window, name);
    }
    const handle = (window as unknown as { FileSystemFileHandle?: { prototype: object } })
      .FileSystemFileHandle;
    if (handle) {
      for (const name of Object.getOwnPropertyNames(handle.prototype)) {
        if (/^(create|move|remove)/.test(name)) watch(handle.prototype, name);
      }
    }
    if (navigator.storage) watch(navigator.storage, 'getDirectory');
  });
  return () => page.evaluate(() => (window as unknown as { touched: string[] }).touched);
}

test('Opening and saving never touch the file system', async ({ page }) => {
  const touched = await watchDisk(page);
  const app = new AppPage(page);
  await app.open();
  await app.click({ x: 100, y: 100 });
  const saved = await app.save('project');
  await app.save('PNG');
  await app.save('PDF');
  await app.openFile({ name: saved.name, mimeType: '', buffer: saved.bytes });
  await expect.poll(() => app.undoDepth()).toBe(0);
  expect(await touched()).toEqual([]);
});

test('The watch on the disk sees a planted save', async ({ page }) => {
  const touched = await watchDisk(page);
  await page.goto('/');
  await page.evaluate(async () => {
    const open = (window as unknown as Record<string, () => Promise<unknown>>)[
      'show' + 'SaveFilePicker'
    ]!;
    await open().catch(() => undefined);
  });
  expect(await touched()).toEqual(['showSaveFile' + 'Picker']);
});

test('The page keeps nothing about its user but what it says it keeps', async ({ app }) => {
  const kept = await app.page.evaluate(() => ({
    cookies: document.cookie,
    local: Object.keys(localStorage).filter((key) => !key.startsWith('webpaint:')),
  }));
  expect(kept).toEqual({ cookies: '', local: [] });
});

test.describe('The watch on requests', () => {
  test.fail();

  test('Catches a save that sends the picture somewhere', async ({ app }) => {
    await app.download(async () => {
      await app.page.evaluate(() => {
        const form = new Image();
        form.src = '/collect?picture=planted';
      });
      await app.press('ControlOrMeta+s');
      const dialog = app.page.getByRole('dialog', { name: 'Save' });
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    });
  });

  test('Catches a request that carries something in its address', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          const image = new Image();
          image.onerror = image.onload = resolve;
          // The page itself, which the server has: only the question gives it away.
          image.src = './?picture=planted';
        }),
    );
  });

  test('Catches a file that is not part of the app', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          const image = new Image();
          image.onerror = image.onload = resolve;
          image.src = '/not-in-the-build.png';
        }),
    );
  });
});
