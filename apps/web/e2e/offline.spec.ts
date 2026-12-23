import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import type { BrowserContext, Download, Page } from '@playwright/test';
import type { Kind } from './app.ts';
import { pickKind } from './app.ts';
import { expect, test as base } from './fixtures.ts';
import type { Build } from './offline/site.ts';
import { Site, fileNamed, filesOf } from './offline/site.ts';

// Production builds in the real server, which is really stopped for "offline".
// See offline/playwright.config.ts for how to run them.

const test = base.extend<{ site: Site; mayFail: { now: boolean } }>({
  // A page without a network may complain about that, and about nothing else.
  mayFail: async ({ context: _ }, use) => {
    await use({ now: false });
  },
  hardRules: async ({ context, site, mayFail }, use) => {
    const problems: string[] = [];
    context.on('request', (request) => {
      const { protocol, port } = new URL(request.url());
      if (protocol === 'blob:') return;
      if (port !== String(site.port) || request.method() !== 'GET') {
        problems.push(`request: ${request.method()} ${request.url()}`);
      }
    });
    context.on('weberror', (error) => problems.push(`error: ${error.error().message}`));
    context.on('console', (message) => {
      if (message.type() !== 'error' || mayFail.now) return;
      // Chromium's remark on our own header, on every page over plain HTTP.
      if (message.text().startsWith('The Cross-Origin-Opener-Policy header has been ign')) return;
      problems.push(message.text());
    });
    await use(undefined);
    expect(problems, 'the page broke a hard rule or logged an error').toEqual([]);
  },
  site: async ({ context: _ }, use) => {
    const site = await Site.start('one');
    await use(site);
    await site.stop();
  },
});

const note = (page: Page) => page.locator('.offline-note');
const updateButton = (page: Page) => page.getByRole('button', { name: 'Reload to update' });
const isNext = (page: Page): Promise<boolean> =>
  page.evaluate(() => document.documentElement.dataset.next === '1');

async function open(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await expect(page.getByTestId('zoom')).not.toBeEmpty();
}
async function visit(page: Page, site: Site): Promise<void> {
  await open(page, site.url);
  await expect(note(page)).toHaveText('Ready for offline use');
}
async function goOffline(context: BrowserContext, site: Site, mayFail: { now: boolean }) {
  mayFail.now = true;
  await site.stop();
  await context.setOffline(true);
}
async function goOnline(context: BrowserContext, site: Site, build: Build) {
  await site.serve(build);
  await context.setOffline(false);
}

/** Bytes of the kept files, hashed again here, by cache and path. */
const kept = (page: Page, isQuiet = false): Promise<Record<string, Record<string, string>>> =>
  page.evaluate(async (isQuiet) => {
    const result: Record<string, Record<string, string>> = {};
    const names = await caches.keys();
    // The app tries a failed update again by itself. A look at its files in the middle of
    // that would bring back what is about to be deleted.
    const registration = await navigator.serviceWorker.getRegistration();
    if (isQuiet && registration?.installing) throw new Error('A version is being installed.');
    for (const name of names) {
      if (!(await caches.has(name))) continue;
      const files: Record<string, string> = (result[name] = {});
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        const body = await (await cache.match(request))!.arrayBuffer();
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
        files[new URL(request.url).pathname.slice(1)] = [...digest]
          .map((byte) => byte.toString(16).padStart(2, '0'))
          .join('');
      }
    }
    return result;
  }, isQuiet);
/** What the cache of a build must hold: all it ships, the page under the folder's name. */
function wholeBuild(build: Build): Record<string, string> {
  const files = Object.fromEntries(filesOf(build));
  files[''] = files['index.html']!;
  delete files['index.html'];
  delete files['sw.js'];
  return files;
}
async function expectOnly(page: Page, build: Build): Promise<void> {
  await expect(async () => {
    const caches = Object.values(await kept(page, true));
    expect(caches).toHaveLength(1);
    expect(caches[0]).toEqual(wholeBuild(build));
  }).toPass({ timeout: 30_000 });
}

/** The color in the middle of a canvas pixel, off the screen. */
const shown = (page: Page, x: number, y: number): Promise<number[]> =>
  page.evaluate(
    async ([px, py]) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const layer = document.querySelector<HTMLCanvasElement>('.layer.picture')!;
      const box = layer.getBoundingClientRect();
      const sheet = document.querySelector('.sheet')!.getBoundingClientRect();
      const scale = window.devicePixelRatio;
      const at = (value: number) => Math.floor(value * scale);
      const { data } = layer
        .getContext('2d')!
        .getImageData(at(sheet.left + px - box.left), at(sheet.top + py - box.top), 1, 1);
      return [...data];
    },
    [x, y] as const,
  );
async function stroke(page: Page, y = 100): Promise<void> {
  await page.keyboard.press('ControlOrMeta+0');
  await page.keyboard.press('p');
  const sheet = (await page.locator('.sheet').boundingBox())!;
  await page.mouse.move(sheet.x + 300, sheet.y + y);
  await page.mouse.down();
  await page.mouse.move(sheet.x + 340, sheet.y + y);
  await page.mouse.up();
  await expect
    .poll(() => shown(page, 320, y), 'the stroke is on the picture')
    .toEqual([0, 0, 0, 255]);
}

const bytesOf = async (download: Download): Promise<Buffer> => readFileSync(await download.path());
async function save(page: Page): Promise<{ name: string; bytes: Buffer }> {
  await page.keyboard.press('ControlOrMeta+s');
  await pickKind(page.getByRole('dialog', { name: 'Save' }), 'project');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.keyboard.press('Enter'),
  ]);
  return { name: download.suggestedFilename(), bytes: await bytesOf(download) };
}
async function chooseKind(page: Page) {
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menu', { name: 'File' }).getByText('Save…', { exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'More kinds' }).click();
  // The list grows once the browser has been asked what it can write.
  await expect(dialog.getByRole('radio', { name: 'AVIF', exact: true })).toBeVisible();
  return dialog;
}
async function saveAs(page: Page, format: Kind): Promise<Buffer> {
  const dialog = await chooseKind(page);
  await pickKind(dialog, format);
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    dialog.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  return bytesOf(download);
}
async function openFile(page: Page, name: string, buffer: Buffer): Promise<void> {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.keyboard.press('ControlOrMeta+o'),
  ]);
  await chooser.setFiles({ name, mimeType: '', buffer });
  await expect(page.locator('.document-title')).toHaveText(name.replace(/\.\w+$/, ''));
}

/** How each kind of file starts. */
const STARTS: Record<string, RegExp> = {
  PNG: /^\x89PNG\r\n/,
  JPEG: /^\xff\xd8\xff/,
  WebP: /^RIFF....WEBP/s,
  AVIF: /^....ftypavif/s,
  GIF: /^GIF89a/,
  TIFF: /^(?:II\*\0|MM\0\*)/,
  BMP: /^BM/,
  ICO: /^\0\0.\0/s,
  PDF: /^%PDF-/,
};

test.describe('After one visit', () => {
  test('The same page goes on without a network: text, and saving every kind', async ({
    page,
    context,
    site,
    mayFail,
  }) => {
    test.slow();
    await visit(page, site);
    await goOffline(context, site, mayFail);
    await stroke(page);

    await page.keyboard.press('t');
    // All sixteen faces, none of which the page has asked for before.
    await page.waitForFunction(
      () => document.fonts.size === 16 && [...document.fonts].every((f) => f.status === 'loaded'),
    );
    await page.keyboard.press('Escape');

    const dialog = await chooseKind(page);
    const formats = await dialog.locator('fieldset, [role=radiogroup]').first().innerText();
    await page.keyboard.press('Escape');
    for (const [format, start] of Object.entries(STARTS) as [Kind, RegExp][]) {
      // Not every browser can write WebP, and then it is not offered.
      if (format === 'WebP' && !formats.includes(format)) continue;
      expect((await saveAs(page, format)).toString('latin1'), format).toMatch(start);
    }
    expect((await save(page)).bytes.toString('latin1')).toMatch(/^PK/);
  });

  test('The app starts without a network, and opens what was saved', async ({
    page,
    context,
    site,
    mayFail,
  }) => {
    await visit(page, site);
    await stroke(page);
    const document = await save(page);
    const pdf = await saveAs(page, 'PDF');
    await goOffline(context, site, mayFail);

    await open(page, site.url);
    await expect(note(page)).toHaveText('Ready for offline use');
    await page.keyboard.press('ControlOrMeta+0');
    expect(await shown(page, 320, 100), 'a new, white picture').toEqual([255, 255, 255, 255]);
    await openFile(page, document.name.replace(/^\w+/, 'Mine'), document.bytes);
    await page.keyboard.press('ControlOrMeta+0');
    expect(await shown(page, 320, 100)).toEqual([0, 0, 0, 255]);
    await openFile(page, 'page.pdf', pdf);
    expect((await saveAs(page, 'AVIF')).toString('latin1')).toMatch(STARTS.AVIF!);

    // And in a tab of its own.
    const other = await context.newPage();
    await open(other, `${site.url}?from=somewhere`);
    await stroke(other);
  });

  test('The big files come after the app has started', async ({ page, site }) => {
    await visit(page, site);
    const paths = site.served.map(({ path }) => path);
    const worker = paths.indexOf('/sw.js');
    expect(worker).toBeGreaterThan(0);
    const early = paths.slice(0, worker);
    expect(early).toContain('/');
    expect(early.filter((path) => /avif|pdf|\.(wasm|bcmap|pfb|ttf)$/.test(path))).toEqual([]);
    const late = paths.slice(worker);
    expect(late).toContain(`/${fileNamed('one', /avif_enc.*wasm$/)}`);
    expect(late).toContain(`/${fileNamed('one', /pdf\.worker.*\.js$/)}`);
    expect(site.served.filter(({ status }) => status >= 400)).toEqual([]);
  });

  test('It keeps the build, byte for byte, and nothing of the user', async ({
    page,
    site,
    mayFail,
  }) => {
    await visit(page, site);
    await expectOnly(page, 'one');
    await stroke(page);
    const document = await save(page);
    await saveAs(page, 'AVIF');
    await openFile(page, document.name, document.bytes);
    // A browser's own look for a text page may break the policy we send with it.
    mayFail.now = true;
    const other = await page.context().newPage();
    await other.goto(`${site.url}healthz`);
    await expect(other.locator('body')).toHaveText('ok');
    await expectOnly(page, 'one');
  });

  test('It answers for the app and for no other address', async ({
    page,
    context,
    site,
    mayFail,
    browserName,
  }) => {
    await visit(page, site);
    mayFail.now = true;
    const other = await context.newPage();
    const get = async (path: string) => {
      const response = await other.goto(site.url + path).catch(() => null);
      return response ? [response.status(), await other.locator('body').innerText()] : 'no network';
    };
    // Online, each of these is the server's own answer.
    site.served.length = 0;
    expect(await get('healthz')).toEqual([200, 'ok']);
    expect((await get('some/page'))[0]).toBe(404);
    expect((await get('assets/other.js'))[0]).toBe(404);
    expect((await get('index.html'))[0]).toBe(200);
    await get('');
    await expect(other.locator('.canvas')).toBeVisible();
    // The browser's own: a look for a newer worker, and Firefox's for an icon.
    const paths = site.served
      .map(({ path }) => path)
      .filter((path) => path !== '/sw.js' && path !== '/favicon.ico');
    expect(paths).toEqual([...['/healthz', '/some/page', '/assets/other.js', '/index.html']]);
    // Offline, none of them is the app's page.
    await goOffline(context, site, mayFail);
    expect((await get('notices.txt'))[1]).toMatch(/licen[sc]e/i);
    for (const path of ['healthz', 'some/page', 'assets/other.js', 'index.html', 'sw.js']) {
      // Without a network Firefox shows what its own cache has, and that has these two.
      if (/^(?:index|sw)\./.test(path) && browserName === 'firefox') continue;
      expect(await get(path), path).toBe('no network');
    }
    await get('');
    await expect(other.locator('.canvas')).toBeVisible();
  });

  test('A big file whose connection breaks comes later, and never in part', async ({
    page,
    site,
    mayFail,
  }) => {
    test.slow();
    mayFail.now = true;
    const encoder = fileNamed('one', /avif_enc.*wasm$/);
    let cuts = 0;
    // Both tries of the first round.
    await site.serve('one', (path) => path === `/${encoder}` && ++cuts <= 2);
    await open(page, site.url);
    // It is among the last of 200 files, which takes a busy computer 20 seconds.
    await expect.poll(() => cuts, { timeout: 60_000 }).toBe(2);
    await page.waitForTimeout(1000);
    const [files] = Object.values(await kept(page));
    expect(Object.keys(files!)).not.toContain(encoder);
    for (const [path, hash] of Object.entries(files!)) expect(hash).toBe(wholeBuild('one')[path]);
    await expect(note(page)).toHaveText('');
    await expect(note(page)).toHaveText('Ready for offline use', { timeout: 40_000 });
    await expectOnly(page, 'one');
  });

  test('A visit cut short is finished on the next one', async ({
    page,
    context,
    site,
    mayFail,
  }) => {
    await open(page, site.url);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await goOffline(context, site, mayFail);
    await open(page, site.url);
    await stroke(page);
    await goOnline(context, site, 'one');
    await open(page, site.url);
    await expect(note(page)).toHaveText('Ready for offline use');
    await expectOnly(page, 'one');
  });
});

test.describe('Money and room', () => {
  test('On a connection that may cost money it asks first', async ({ page, site }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'connection', { value: { saveData: true } });
    });
    await open(page, site.url);
    const yes = page.getByRole('button', { name: /^Get offline files \(\d+ MB\)$/ });
    await expect(yes).toBeVisible();
    await page.waitForTimeout(2000);
    const big = () => site.served.filter(({ path }) => /\.(wasm|bcmap|pfb|ttf)$/.test(path));
    expect(big()).toEqual([]);
    await yes.click();
    await expect(note(page)).toHaveText('Ready for offline use');
    expect(big().length).toBeGreaterThan(100);
  });

  test('A full disk leaves an app that works', async ({ page, context, site, browserName }) => {
    test.skip(browserName !== 'chromium', 'Only Chromium lets a test set the room there is.');
    const session = await context.newCDPSession(page);
    const room = (quotaSize?: number) =>
      session.send('Storage.overrideQuotaForOrigin', {
        origin: site.url.slice(0, -1),
        ...(quotaSize === undefined ? {} : { quotaSize }),
      });
    // Not even the core fits.
    await room(200_000);
    await open(page, site.url);
    await expect(async () => {
      expect(site.served.filter(({ path }) => path === '/sw.js').length).toBeGreaterThan(0);
      const state = await page.evaluate(async () => [
        (await navigator.serviceWorker.getRegistrations()).length,
        (await caches.keys()).length,
      ]);
      expect(state).toEqual([0, 0]);
    }).toPass();
    await stroke(page);
    // The core fits, the rest does not.
    await room(5_000_000);
    await open(page, site.url);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await page.waitForTimeout(5000);
    await expect(note(page)).toHaveText('');
    await stroke(page);
    expect((await saveAs(page, 'AVIF')).toString('latin1')).toMatch(STARTS.AVIF!);
    await page.close({ runBeforeUnload: false });
    // Room again.
    const later = await context.newPage();
    await (
      await context.newCDPSession(later)
    ).send('Storage.overrideQuotaForOrigin', {
      origin: site.url.slice(0, -1),
    });
    await visit(later, site);
  });

  test('A cleared cache leaves an app that works, and is filled again', async ({ page, site }) => {
    await visit(page, site);
    const clear = (keepPage: boolean) =>
      page.evaluate(async (isPageKept) => {
        for (const name of await caches.keys()) {
          const cache = await caches.open(name);
          if (!isPageKept) await caches.delete(name);
          else {
            for (const { url } of await cache.keys()) {
              if (url.endsWith('.js')) await cache.delete(url);
            }
          }
        }
      }, keepPage);
    await clear(false);
    await stroke(page);
    expect((await saveAs(page, 'AVIF')).toString('latin1')).toMatch(STARTS.AVIF!);
    await visit(page, site);
    await expectOnly(page, 'one');

    // Half gone, and the server has moved on: the old page would find no script.
    await clear(true);
    await site.serve('next');
    await open(page, site.url);
    expect(await isNext(page)).toBe(true);
  });
});

test.describe('A new version', () => {
  test('Waits, says so, and comes with the click', async ({ page, context, site, mayFail }) => {
    // Saved and reloaded at once, the picture may be offered again. That is not the point here.
    await page.addLocatorHandler(page.getByText('Restore your last picture?'), async () => {
      await page.getByRole('button', { name: 'Discard' }).click();
    });
    await visit(page, site);
    await site.serve('next');
    await open(page, site.url);
    expect(await isNext(page), 'the visit that finds it still has the old one').toBe(false);
    await expect(updateButton(page)).toBeVisible();
    await page.waitForTimeout(3000);
    expect(await isNext(page), 'it never reloads by itself').toBe(false);

    await stroke(page);
    await expect(updateButton(page)).toHaveCount(0);
    await expect(note(page)).toHaveText('New version: save, then reload');
    await save(page);
    await updateButton(page).click();
    await page.waitForFunction(() => document.documentElement.dataset.next === '1');
    await expect(note(page)).toHaveText('Ready for offline use');
    // The older build's files are gone, and the new ones are all there.
    await expectOnly(page, 'next');
    await goOffline(context, site, mayFail);
    await open(page, site.url);
    expect(await isNext(page)).toBe(true);
    expect((await saveAs(page, 'AVIF')).toString('latin1')).toMatch(STARTS.AVIF!);
  });

  test('Work that starts between the click and the reload is kept', async ({ page, site }) => {
    await visit(page, site);
    await site.serve('next');
    // The new worker takes over just as a stroke is drawn, and not before.
    await page.addInitScript(() => {
      const real = ServiceWorker.prototype.postMessage;
      ServiceWorker.prototype.postMessage = function (...args: unknown[]) {
        if (args[0] !== 'activate') {
          (real as (...a: unknown[]) => void).apply(this, args);
          return;
        }
        Object.assign(window, {
          letGo: () => {
            (real as (...a: unknown[]) => void).apply(this, args);
          },
        });
      };
    });
    await open(page, site.url);
    await updateButton(page).click();
    await stroke(page);
    await page.evaluate(() => {
      (window as unknown as { letGo(): void }).letGo();
    });
    await expect(note(page)).toHaveText('New version: save, then reload');
    await page.waitForTimeout(1500);
    expect(await isNext(page)).toBe(false);
    expect(await shown(page, 320, 100)).toEqual([0, 0, 0, 255]);
  });

  test('Comes by itself once every tab of the old one is closed', async ({
    page,
    context,
    site,
  }) => {
    await visit(page, site);
    await site.serve('next');
    await open(page, site.url);
    await expect(updateButton(page)).toBeVisible();
    await page.close();
    await expect(async () => {
      const later = await context.newPage();
      await open(later, site.url);
      const isNew = await isNext(later);
      await later.close();
      expect(isNew).toBe(true);
    }).toPass();
  });

  /** The browser hides a tab, or shows it again. */
  const turn = (page: Page, to: 'hidden' | 'visible'): Promise<void> =>
    page.evaluate((value) => {
      Object.defineProperty(document, 'visibilityState', { value, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, to);
  /**
   * Time that passes at once, for the page's clock and for what it does every hour. Not
   * Playwright's own clock, which takes the browser's frames and pointer over as well.
   */
  const installClock = (page: Page): Promise<unknown> =>
    page.addInitScript(() => {
      const [every, now] = [window.setInterval, Date.now];
      let ahead = 0;
      const hourly: (() => void)[] = [];
      Date.now = () => now() + ahead;
      window.setInterval = ((run: () => void, ms: number) =>
        ms === 60 * 60_000 ? hourly.push(run) : every(run, ms)) as typeof setInterval;
      // The browser looks at times of its own too, so what the server is asked says nothing.
      const { update } = ServiceWorkerRegistration.prototype;
      const seen = { looks: 0 };
      ServiceWorkerRegistration.prototype.update = function () {
        seen.looks += 1;
        return update.call(this);
      };
      Object.assign(window, {
        seen,
        letPass: (ms: number) => {
          ahead += ms;
          if (ms >= 60 * 60_000) for (const run of hourly) run();
        },
      });
    });
  const wait = (page: Page, minutes: number): Promise<void> =>
    page.evaluate((ms) => {
      (window as unknown as { letPass(ms: number): void }).letPass(ms);
    }, minutes * 60_000);
  const looks = (page: Page): Promise<number> =>
    page.evaluate(() => (window as unknown as { seen: { looks: number } }).seen.looks);
  /** Which of the page's workers there are, and whether one waits. */
  const isWaiting = (page: Page): Promise<boolean> =>
    page.evaluate(async () => (await navigator.serviceWorker.getRegistration())!.waiting !== null);

  for (const how of ['an hour', 'coming back'] as const) {
    test(`An open tab finds it after ${how}, and it waits for unsaved work only`, async ({
      page,
      context,
      site,
    }) => {
      await installClock(page);
      await visit(page, site);
      await stroke(page);
      await site.serve('next');
      await turn(page, 'hidden');
      await turn(page, 'visible');
      await page.waitForTimeout(1000);
      expect(await looks(page), 'not at every change of tabs').toBe(0);
      if (how === 'an hour') {
        await wait(page, 60);
      } else {
        await wait(page, 2);
        expect(await looks(page)).toBe(0);
        await turn(page, 'visible');
      }
      expect(await looks(page)).toBe(1);
      await expect(note(page)).toHaveText('New version: save, then reload');
      // Another tab with nothing in it does not let it in either.
      const other = await context.newPage();
      await open(other, site.url);
      await expect(updateButton(other)).toBeVisible();
      await other.waitForTimeout(3000);
      expect(await isWaiting(page), 'unsaved work is open').toBe(true);
      await other.close();

      await save(page);
      await expect.poll(() => isWaiting(page), { timeout: 60_000 }).toBe(false);
      // It is in charge, and the page that was open is left alone until the person says so.
      await expect(updateButton(page)).toBeVisible();
      await turn(page, 'hidden');
      await page.waitForTimeout(1500);
      expect(await isNext(page)).toBe(false);
      expect(await shown(page, 320, 100)).toEqual([0, 0, 0, 255]);
      const later = await context.newPage();
      await open(later, site.url);
      expect(await isNext(later)).toBe(true);
    });
  }

  test('An empty page that nobody sees becomes the new version by itself', async ({
    page,
    site,
  }) => {
    await installClock(page);
    await visit(page, site);
    await site.serve('next');
    await wait(page, 60);
    await expect(updateButton(page)).toBeVisible();
    await expect.poll(() => isWaiting(page), { timeout: 60_000 }).toBe(false);
    await page.waitForTimeout(1500);
    expect(await isNext(page), 'not in front of the person').toBe(false);
    await turn(page, 'hidden');
    await page.waitForFunction(() => document.documentElement.dataset.next === '1');
    await expect(note(page)).toHaveText('Ready for offline use');
  });

  test('Two tabs of different versions both work, and the last one tidies up', async ({
    page: old,
    context,
    site,
  }) => {
    await visit(old, site);
    await stroke(old);
    const page = await context.newPage();
    await site.serve('next');
    await open(page, site.url);
    await updateButton(page).click();
    await page.waitForFunction(() => document.documentElement.dataset.next === '1');
    await expect(note(page)).toHaveText('Ready for offline use');

    expect(await isNext(old), 'the other tab was not touched').toBe(false);
    expect(await shown(old, 320, 100)).toEqual([0, 0, 0, 255]);
    await expect(note(old)).toHaveText('New version: save, then reload');
    // It has not loaded this file yet, and the server no longer has it.
    const encoder = fileNamed('one', /assets\/\w+\/avif-.*js$/);
    expect(filesOf('next').has(encoder)).toBe(false);
    expect((await saveAs(old, 'AVIF')).toString('latin1')).toMatch(STARTS.AVIF!);
    expect((await saveAs(page, 'AVIF')).toString('latin1')).toMatch(STARTS.AVIF!);
    expect(Object.keys(await kept(page))).toHaveLength(2);

    await old.close();
    await visit(page, site);
    await expectOnly(page, 'next');
  });

  test('New headers alone are a new version, and every kept file has them', async ({
    page,
    site,
  }) => {
    /** How many kept files each policy came with. */
    const policies = () =>
      page.evaluate(async () => {
        const counts: Record<string, number> = {};
        for (const name of await caches.keys()) {
          const cache = await caches.open(name);
          for (const request of await cache.keys()) {
            const { headers } = (await cache.match(request))!;
            const policy = headers.get('content-security-policy') ?? 'none';
            const which = policy.endsWith("; frame-src 'none'") ? 'new' : 'old';
            counts[which] = (counts[which] ?? 0) + 1;
          }
        }
        return counts;
      });
    await visit(page, site);
    const all = Object.keys(wholeBuild('one')).length;
    expect(await policies()).toEqual({ old: all });

    // Nothing in the code has changed, and still no file that browsers keep for a year has
    // the address it had, or it would come from there with the old headers.
    const [one, policy] = [filesOf('one'), filesOf('policy')];
    const assets = [...policy.keys()].filter((file) => file.startsWith('assets/'));
    expect(assets).toHaveLength([...one.keys()].filter((f) => f.startsWith('assets/')).length);
    expect(assets.filter((file) => one.has(file))).toEqual([]);
    expect(policy.get('notices.txt')).toBe(one.get('notices.txt'));
    await site.serve('policy');
    await open(page, site.url);
    await updateButton(page).click();
    await expect(updateButton(page)).toHaveCount(0);
    await expect(async () => {
      expect(await policies()).toEqual({ new: all });
    }).toPass({ timeout: 60_000 });
    await expectOnly(page, 'policy');
  });

  for (const build of ['altered', 'missing'] as const) {
    test(`One that did not arrive whole (${build}) changes nothing`, async ({
      page,
      context,
      site,
      mayFail,
    }) => {
      test.slow();
      await visit(page, site);
      mayFail.now = true;
      await site.serve(build);
      site.served.length = 0;
      await open(page, site.url);
      const failed = () =>
        expect(async () => {
          expect(site.served.some(({ path }) => path === '/sw.js')).toBe(true);
          expect(
            await page.evaluate(async () => {
              const { installing, waiting } = (await navigator.serviceWorker.getRegistration())!;
              return installing === null && waiting === null;
            }),
          ).toBe(true);
        }).toPass();
      await failed();
      await page.waitForTimeout(1000);
      await expect(updateButton(page)).toHaveCount(0);
      // Once can be a server in the middle of a change. The app looks again by itself, and
      // what fails twice is said. The browser may have been first, before the app listened.
      const again = page.getByRole('button', { name: 'Update failed: retry' });
      await expect(again).toHaveCount(0);
      await page.evaluate(async () => {
        const registration = (await navigator.serviceWorker.getRegistration())!;
        await registration.update().catch(() => undefined);
      });
      await expect(again).toBeVisible({ timeout: 40_000 });
      site.served.length = 0;
      await again.click();
      // A look at the caches in the middle of it would bring the lost one back.
      await failed();
      await expectOnly(page, 'one');
      await goOffline(context, site, mayFail);
      await open(page, site.url);
      await stroke(page);
      // And the repaired one gets in.
      await goOnline(context, site, 'next');
      await page.close();
      const later = await context.newPage();
      // WebKit may have found it before the first tab closed. Then this one finds the
      // new version in charge, at the latest when it loads again.
      await expect(async () => {
        await open(later, site.url);
        await expect
          .poll(async () => (await updateButton(later).count()) > 0 || (await isNext(later)), {
            timeout: 5000,
          })
          .toBe(true);
      }).toPass();
    });
  }

  test('The way out removes the worker and all it kept', async ({ page, context, site }) => {
    await visit(page, site);
    await site.serve('off');
    // The first visit is still the old page. It meets the remover.
    await open(page, site.url);
    await expect(async () => {
      const left = await page.evaluate(async () => (await caches.keys()).length);
      expect(left).toBe(0);
    }).toPass();
    await page.close();
    const later = await context.newPage();
    await expect(async () => {
      await open(later, site.url);
      const state = await later.evaluate(async () => [
        document.documentElement.dataset.next,
        document.querySelector('meta[name=build]'),
        navigator.serviceWorker.controller,
        (await navigator.serviceWorker.getRegistrations()).length,
        (await caches.keys()).length,
      ]);
      expect(state).toEqual(['1', null, null, 0, 0]);
    }).toPass();
    await stroke(later);
    await expect(note(later)).toHaveText('');
  });
});

test.describe('Where it runs', () => {
  test('What it says can be read, heard and reached by keyboard', async ({ page, site }) => {
    test.slow();
    const problems: string[] = [];
    const scan = async (what: string) => {
      await expect(note(page)).toHaveText(what);
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        const { violations } = await new AxeBuilder({ page }).include('.status-bar').analyze();
        for (const { id } of violations) problems.push(`${what}, ${colorScheme}: ${id}`);
      }
    };
    /** By Tab alone, to the note's button. */
    const reach = async () => {
      await expect(async () => {
        await page.keyboard.press('Tab');
        await expect(note(page).getByRole('button')).toBeFocused({ timeout: 1 });
      }).toPass({ intervals: [1] });
      const { outlineStyle } = await note(page)
        .getByRole('button')
        .evaluate((button) => ({ outlineStyle: getComputedStyle(button).outlineStyle }));
      expect(outlineStyle, 'the ring is there').not.toBe('none');
    };
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'connection', { value: { saveData: true } });
    });
    await open(page, site.url);
    await expect(note(page).getByRole('button')).toBeVisible();
    await scan((await note(page).textContent())!);
    await reach();
    await page.keyboard.press('Enter');
    await scan('Ready for offline use');
    await site.serve('next');
    await open(page, site.url);
    await scan('Reload to update');
    await stroke(page);
    await scan('New version: save, then reload');
    await save(page);
    await reach();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.documentElement.dataset.next === '1');
    expect(problems).toEqual([]);
  });

  test('Over plain HTTP the app is the same, without offline use', async ({ page, site }) => {
    await open(page, site.plainUrl);
    expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
    await stroke(page);
    expect((await save(page)).bytes.toString('latin1')).toMatch(/^PK/);
    await page.waitForTimeout(2000);
    await expect(note(page)).toHaveText('');
    expect(site.served.map(({ path }) => path)).not.toContain('/sw.js');
  });

  test('The worker and the manifest are asked for each time, the rest is kept', async ({
    site,
    request,
  }) => {
    for (const [path, type] of [
      ['', 'text/html; charset=utf-8'],
      ['sw.js', 'text/javascript; charset=utf-8'],
      ['manifest.webmanifest', 'application/manifest+json'],
    ] as const) {
      const headers = (await request.get(site.url + path)).headers();
      expect(headers['cache-control'], path).toBe('no-cache');
      expect(headers['content-type'], path).toBe(type);
    }
    const script = await request.get(site.url + fileNamed('one', /index-.*js$/));
    expect(script.headers()['cache-control']).toContain('immutable');
  });

  test('It can be installed, with icons of the right size', async ({
    page,
    context,
    site,
    browserName,
    request,
    mayFail,
  }) => {
    await visit(page, site);
    const href = await page.locator('link[rel=manifest]').getAttribute('href');
    const manifest = (await (await request.get(site.url + href!)).json()) as {
      icons: { src: string; sizes: string; purpose?: string }[];
    };
    const icons = await page.evaluate(
      (all) =>
        Promise.all(
          all.map(async ({ src, sizes, purpose = 'any' }) => {
            const image = new Image();
            image.src = src;
            await image.decode();
            return [sizes, sizes === 'any' ? sizes : `${image.width}x${image.height}`, purpose];
          }),
        ),
      manifest.icons,
    );
    expect(icons).toEqual([
      ['192x192', '192x192', 'any'],
      ['512x512', '512x512', 'any'],
      ['512x512', '512x512', 'maskable'],
      ['512x512', '512x512', 'monochrome'],
    ]);
    const links = await page.evaluate(() =>
      [
        ...document.querySelectorAll<HTMLLinkElement>('link[rel=icon], link[rel=apple-touch-icon]'),
      ].map(({ href, sizes }) => ({ href, sizes: sizes.value })),
    );
    expect(links.map(({ sizes }) => sizes)).toEqual([
      ...['16x16 32x32 48x48', '16x16', '32x32', '48x48', '96x96', 'any'],
      '',
    ]);
    const urls = [
      ...links.map(({ href }) => href),
      ...manifest.icons.map(({ src }) => new URL(src, site.url).href),
    ];
    for (const url of urls) {
      const response = await request.get(url);
      expect(response.status(), url).toBe(200);
      const type = { ico: 'image/x-icon', svg: 'image/svg+xml' }[url.slice(-3)] ?? 'image/png';
      expect(response.headers()['content-type'], url).toBe(type);
    }
    // All of them are there offline too, and of the size they say.
    await goOffline(context, site, mayFail);
    const sizes = await page.evaluate(
      (all) =>
        Promise.all(
          all.map(async (url) => {
            const image = new Image();
            image.src = url;
            await image.decode();
            return image.width === image.height ? image.width : -1;
          }),
        ),
      urls.filter((url) => !url.endsWith('.svg')),
    );
    expect(sizes.slice(1)).toEqual([16, 32, 48, 96, 180, 192, 512, 512, 512]);
    expect(sizes[0]).toBeGreaterThan(0);
    await goOnline(context, site, 'one');
    if (browserName !== 'chromium') return;
    const session = await context.newCDPSession(page);
    expect((await session.send('Page.getAppManifest')).errors).toEqual([]);
    const { installabilityErrors } = await session.send('Page.getInstallabilityErrors');
    // A test's window is a private one.
    expect(installabilityErrors.filter(({ errorId }) => errorId !== 'in-incognito')).toEqual([]);
  });

  test('A file opened from the system is opened by the app', async ({ page, site }) => {
    await visit(page, site);
    await stroke(page);
    const { name, bytes } = await save(page);
    // The browser's half cannot be tested here; this is what it hands over.
    await page.addInitScript(
      ({ fileName, base64 }) => {
        const file = new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], fileName);
        const queue = {
          setConsumer(consumer: (launch: object) => void) {
            consumer({ files: [{ kind: 'file', getFile: () => Promise.resolve(file) }] });
          },
        };
        Object.defineProperty(window, 'launchQueue', { value: queue });
      },
      { fileName: `Mine${name.slice(name.lastIndexOf('.'))}`, base64: bytes.toString('base64') },
    );
    await open(page, site.url);
    await expect(page.locator('.document-title')).toHaveText('Mine');
    await page.keyboard.press('ControlOrMeta+0');
    expect(await shown(page, 320, 100)).toEqual([0, 0, 0, 255]);
  });
});
