import { AppPage, BLACK, RED } from './app.ts';
import { APP_NAME } from '../src/brand.ts';
import { expect, test } from './fixtures.ts';
import { pageSizes, picture, withMetadata } from './pictures.ts';

// What the app leaves in the browser, and what it lets out of the page.

const shot = {
  width: 200,
  height: 120,
  blocks: [{ x: 20, y: 20, width: 40, height: 40, colour: 'rgb(255 0 0)' }],
} as const;

const handOver = async (app: AppPage, name: string, answer?: string): Promise<void> =>
  app.openFile({ name, mimeType: 'image/png', buffer: await picture(app.page, shot) }, answer);
async function openShot(app: AppPage, name: string, answer?: string): Promise<void> {
  await handOver(app, name, answer);
  await expect.poll(() => app.size()).toEqual({ width: 200, height: 120 });
}
async function drawLine(app: AppPage, y = 100): Promise<void> {
  await app.press('p');
  await app.drag([
    { x: 5, y },
    { x: 60, y },
  ]);
}

type Table = 'recovery' | 'signatures';
/** What is in a table, read past the app. */
const records = (app: AppPage, table: Table) =>
  app.page.evaluate(
    (name) =>
      new Promise<{ id: string; name?: unknown }[]>((resolve, reject) => {
        const open = indexedDB.open('webpaint:store');
        open.onerror = () => {
          reject(new Error('no database'));
        };
        open.onsuccess = () => {
          const all = open.result.transaction(name).objectStore(name).getAll();
          all.onsuccess = () => {
            open.result.close();
            resolve(all.result as { id: string }[]);
          };
        };
      }),
    table,
  );
const names = async (app: AppPage) => (await records(app, 'recovery')).map(({ name }) => name);
const DAY = 24 * 60 * 60 * 1000;
/** Records as another page of this origin, or another version of the app, could leave them. */
const plant = (app: AppPage, drafts: readonly Record<string, unknown>[]) =>
  app.page.evaluate(
    (all) =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open('webpaint:store');
        open.onsuccess = () => {
          const change = open.result.transaction('recovery', 'readwrite');
          for (const { age, ...draft } of all) {
            change.objectStore('recovery').put({
              document: new Uint8Array(4),
              pdf: null,
              ...draft,
              ...(typeof age === 'number' ? { savedAt: Date.now() - age } : {}),
            });
          }
          change.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
    drafts,
  );
/** The copy is made every few seconds, and at once when the page is put away. */
async function keepNow(app: AppPage): Promise<void> {
  await app.page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
}
const offer = (app: AppPage) =>
  app.page.getByRole('dialog', { name: 'Restore your last picture?' });

async function sign(app: AppPage, keep?: boolean): Promise<void> {
  const { page } = app;
  await app.press('ControlOrMeta+Alt+s');
  const dialog = page.getByRole('dialog', { name: 'Signature' });
  const pad = (await dialog.getByRole('img', { name: 'Sign here' }).boundingBox())!;
  await page.mouse.move(pad.x + 40, pad.y + 100);
  await page.mouse.down();
  for (let i = 1; i <= 12; i += 1) {
    await page.mouse.move(pad.x + 40 + i * 15, pad.y + 75 + 40 * Math.sin(i));
  }
  await page.mouse.up();
  if (keep !== undefined) await dialog.getByRole('checkbox').setChecked(keep);
  await dialog.getByRole('button', { name: 'Insert', exact: true }).click();
  await expect(dialog).toBeHidden();
  await app.press('Enter');
}

test('A signature is kept only when its owner says so, and the yes is remembered', async ({
  app,
}) => {
  const { page } = app;
  const choice = () => page.evaluate(() => localStorage.getItem('webpaint:keeps-signatures'));
  const toggle = page.getByRole('dialog', { name: 'Signature' }).getByRole('checkbox');
  await sign(app);
  await app.press('ControlOrMeta+Alt+s');
  await expect(toggle).not.toBeChecked();
  await app.press('Escape');
  expect(await records(app, 'signatures')).toEqual([]);
  expect(await choice()).toBeNull();

  await sign(app, true);
  await expect.poll(async () => (await records(app, 'signatures')).length).toBe(1);
  expect(await choice()).toBe('yes');
  await app.save('project');
  await app.open();
  await app.press('ControlOrMeta+Alt+s');
  await expect(toggle, 'as it was left').toBeChecked();
  await toggle.setChecked(false);
  expect(await choice(), 'a no is not written down').toBeNull();
});

test('A lossy picture is not a project: the mark stays, and the copy in any case', async ({
  app,
}) => {
  await openShot(app, 'plan.png');
  await drawLine(app);
  await keepNow(app);
  await expect.poll(() => names(app)).toEqual(['plan']);
  await app.save('JPEG');
  await app.save('PDF');
  await expect(app.page).toHaveTitle(`• ${APP_NAME}`);
  await expect(app.page.locator('.unsaved')).toHaveText('Copy saved');
  expect(await names(app)).toEqual(['plan']);
  await app.save('PNG');
  await expect(app.page.locator('.unsaved')).toHaveCount(0);
  expect(await names(app), 'the download may never have arrived').toEqual(['plan']);
});

test('The title of the page never has the name of the file in it', async ({ app }) => {
  await openShot(app, 'Offer to Jo Doe.png');
  await expect(app.page.locator('.document-title')).toHaveText('Offer to Jo Doe');
  await expect(app.page).toHaveTitle(APP_NAME);
  await drawLine(app);
  await expect(app.page).toHaveTitle(`• ${APP_NAME}`);
  const saved = await app.save('project');
  expect(saved.name).toBe('Offer to Jo Doe.webpaint');
  await expect(app.page).toHaveTitle(APP_NAME);
});

test('The copy outlives a save, and goes with the document or the page', async ({ app }) => {
  await openShot(app, 'first.png');
  await drawLine(app);
  await keepNow(app);
  await expect.poll(() => names(app)).toEqual(['first']);
  await app.save('project');
  await expect(app.page, 'saving does not nag').toHaveTitle(APP_NAME);
  await keepNow(app);
  await app.page.waitForTimeout(300);
  expect(await names(app), 'the download may never have arrived').toEqual(['first']);

  await openShot(app, 'second.png');
  await expect.poll(() => names(app), 'another document took its place').toEqual([]);
  await drawLine(app);
  await keepNow(app);
  await expect.poll(() => names(app)).toEqual(['second']);
  await app.save('project');
  await app.open();
  await app.page.waitForTimeout(600);
  await expect(offer(app), 'closed with nothing unsaved').toHaveCount(0);
  await expect.poll(() => names(app)).toEqual([]);
});

test('What is drawn while a file opens is asked about before the file takes its place', async ({
  app,
}) => {
  const { page } = app;
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage as (...args: unknown[]) => void;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest) {
      const { dataset } = document.documentElement;
      if ((message as { call?: string }).call !== 'decodeImage') {
        post.call(this, message, ...rest);
        return;
      }
      dataset['handed'] = 'yes';
      const wait = setInterval(() => {
        if (!dataset['goOn']) return;
        clearInterval(wait);
        delete dataset['goOn'];
        post.call(this, message, ...rest);
      }, 20);
    };
  });
  const ask = page.getByRole('dialog', { name: 'Discard your changes?' });
  const goOn = () =>
    page.evaluate(() => {
      document.documentElement.dataset['goOn'] = 'yes';
    });
  // Nothing is on the page, so nothing is asked at first.
  await handOver(app, 'plan.png');
  await expect(page.locator('html')).toHaveAttribute('data-handed', 'yes');
  // Two pixels wide, as Safari can be one off at this zoom.
  await app.press('b');
  await app.drag([
    { x: 5, y: 100 },
    { x: 60, y: 100 },
  ]);
  await app.move({ x: 5, y: 200 });
  await page.mouse.down();
  await app.move({ x: 60, y: 200 });
  await goOn();
  await page.waitForTimeout(500);
  await expect(ask, 'not in the middle of a stroke').toHaveCount(0);
  await page.mouse.up();
  await ask.getByRole('button', { name: 'Keep editing' }).click();
  await expect(page.locator('.document-title')).toHaveText('Untitled');
  expect(await app.pixel(30, 99)).toEqual(BLACK);
  expect(await app.pixel(30, 199)).toEqual(BLACK);
  expect(await app.undoDepth()).toBe(2);

  await handOver(app, 'plan.png', 'Discard');
  await goOn();
  await expect(page.locator('.document-title')).toHaveText('plan');
  await expect(ask, 'nothing was drawn since').toHaveCount(0);
});

/** The disk is full, until `data-room` says otherwise. */
const fillDisk = () => {
  const proto = IDBObjectStore.prototype as unknown as Record<
    'put',
    (...args: unknown[]) => unknown
  >;
  const { put } = proto;
  proto.put = function (this: IDBObjectStore, ...args) {
    if (document.documentElement.dataset['room']) return put.apply(this, args);
    throw new DOMException('full', 'QuotaExceededError');
  };
};

test('A copy that is restored stays until there is a new one', async ({ app, context }) => {
  await openShot(app, 'plan.png');
  await drawLine(app);
  await keepNow(app);
  await expect.poll(() => names(app)).toEqual(['plan']);
  await app.page.close();
  const full = await context.newPage();
  await full.addInitScript(fillDisk);
  const second = new AppPage(full);
  await second.open();
  await offer(second).getByRole('button', { name: 'Restore' }).click();
  await expect(full.getByRole('alert')).toContainText('cannot keep a copy');
  await full.close();

  const third = new AppPage(await context.newPage());
  await third.page.addInitScript(fillDisk);
  await third.open();
  await offer(third).getByRole('button', { name: 'Restore' }).click();
  await expect(third.page.getByRole('alert')).toContainText('cannot keep a copy');
  expect(await names(third)).toHaveLength(1);
  // There is room again, and the new copy takes the place of the old one.
  const [old] = await records(third, 'recovery');
  await third.page.evaluate(() => {
    document.documentElement.dataset['room'] = 'yes';
  });
  await keepNow(third);
  await expect
    .poll(async () => (await records(third, 'recovery')).map(({ id }) => id === old!.id))
    .toEqual([false]);
});

test('With no copy of the work, the app asks before it hands a file over', async ({ app }) => {
  const { page } = app;
  await page.evaluate(fillDisk);
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage as (...args: unknown[]) => void;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest) {
      const { call } = message as { call?: string };
      if (call === 'decodeImage') document.documentElement.dataset['handed'] = call;
      post.call(this, message, ...rest);
    };
  });
  const handed = page.locator('html[data-handed]');
  await drawLine(app);
  await handOver(app, 'plan.png');
  const ask = page.getByRole('dialog', { name: 'Discard your changes?' });
  await expect(ask).toContainText('could not keep a copy');
  await ask.getByRole('button', { name: 'Keep editing' }).click();
  await page.evaluate(() => {
    const data = new DataTransfer();
    const start = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    data.items.add(new File([start], 'a', { type: 'image/png' }));
    window.dispatchEvent(
      Object.assign(new Event('paste', { cancelable: true }), { clipboardData: data }),
    );
  });
  const goOn = page.getByRole('dialog', { name: 'Go on without a copy?' });
  await expect(goOn).toContainText('could not keep a copy');
  await expect(handed).toHaveCount(0);
  await goOn.getByRole('button', { name: 'Go on', exact: true }).click();
  await expect(handed).toHaveCount(1);
  expect(await app.undoDepth()).toBe(1);
});

test('A page that is closed saved, while its copy is still being written, offers nothing', async ({
  app,
}) => {
  const { page } = app;
  await openShot(app, 'plan.png');
  await drawLine(app);
  // The copy arrives, but the page never hears of it.
  await page.evaluate(() => {
    Object.defineProperty(IDBTransaction.prototype, 'oncomplete', { set: () => undefined });
  });
  await keepNow(app);
  await expect.poll(() => names(app)).toEqual(['plan']);
  await app.save('project');
  await expect(page.locator('.unsaved')).toHaveCount(0);
  await app.open();
  await expect.poll(() => names(app), 'it is not wanted back').toEqual([]);
  await expect(offer(app)).toHaveCount(0);
});

/** The worker that reads files gets them, and is never heard of again. */
const hangReader = () => {
  const post = Worker.prototype.postMessage as (...args: unknown[]) => void;
  Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest) {
    const { call = '' } = message as { call?: string };
    if (/^(?:decodeImage|openPdf|readDocument)$/.test(call)) {
      document.documentElement.dataset['handed'] = call;
    } else {
      post.call(this, message, ...rest);
    }
  };
};
const HANDED = { png: 'decodeImage', pdf: 'openPdf', paste: 'decodeImage' } as const;

for (const how of ['png', 'pdf', 'paste'] as const) {
  test(`The work is kept before a file is read, and while one hangs: ${how}`, async ({
    app,
    context,
  }) => {
    const { page } = app;
    await page.addInitScript(hangReader);
    await page.reload();
    await app.open();
    await drawLine(app, 100);
    await app.move({ x: 5, y: 200 });
    await page.mouse.down();
    await app.move({ x: 60, y: 200 });
    // The button is still down.
    await page.evaluate((kind) => {
      const data = new DataTransfer();
      const [start, type] =
        kind === 'pdf'
          ? [[0x25, 0x50, 0x44, 0x46, 0x2d], 'application/pdf']
          : [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'image/png'];
      data.items.add(new File([new Uint8Array(start)], 'a', { type }));
      window.dispatchEvent(
        kind === 'paste'
          ? // Firefox lets no page say what is on the clipboard of such an event.
            Object.assign(new Event('paste', { cancelable: true }), { clipboardData: data })
          : new DragEvent('drop', { dataTransfer: data, cancelable: true }),
      );
    }, how);
    // Opening takes the place of the picture. Pasting does not, and does not ask.
    if (how === 'pdf') await page.getByRole('button', { name: 'Discard' }).press('Enter');
    await expect(page.locator('html')).toHaveAttribute('data-handed', HANDED[how]);
    expect(await records(app, 'recovery'), 'kept before the file was handed over').toHaveLength(1);
    await page.mouse.up();

    // The file is still being read, and the user draws on.
    await drawLine(app, 300);
    const before = (await records(app, 'recovery'))[0] as { savedAt?: number };
    await keepNow(app);
    await expect
      .poll(async () => ((await records(app, 'recovery'))[0] as { savedAt?: number }).savedAt)
      .toBeGreaterThan(before.savedAt!);
    await page.close();

    const { AppPage: Page } = await import('./app.ts');
    const again = new Page(await context.newPage());
    await again.open();
    await offer(again).getByRole('button', { name: 'Restore' }).click();
    for (const y of [100, 200, 300]) {
      // The picture is made smaller to fit, so a line may be a row off.
      const rows = () => Promise.all([y - 1, y, y + 1].map((at) => again.pixel(30, at)));
      await expect.poll(rows).toContainEqual(BLACK);
    }
  });
}

test('A PDF is saved right, and the work kept, while a bad file is dropped', async ({
  app,
  context,
}) => {
  test.slow();
  const { page } = app;
  await page.addInitScript(hangReader);
  // The PDF is only written once the bad file is being read, so that the two overlap.
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage as (...args: unknown[]) => void;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest) {
      const { dataset } = document.documentElement;
      if ((message as { call?: string }).call !== 'writePdf') {
        post.call(this, message, ...rest);
        return;
      }
      dataset['saving'] = 'yes';
      const wait = setInterval(() => {
        if (!dataset['handed']) return;
        clearInterval(wait);
        post.call(this, message, ...rest);
      }, 20);
    };
  });
  await page.reload();
  await app.open();
  await drawLine(app, 100);
  await app.move({ x: 5, y: 200 });
  await page.mouse.down();
  await app.move({ x: 60, y: 200 });

  // The button is still down.
  await app.press('ControlOrMeta+s');
  const dialog = page.getByRole('dialog', { name: 'Save' });
  await dialog.getByRole('radio', { name: 'PDF', exact: true }).press('Space');
  await dialog.getByRole('combobox', { name: 'Page' }).selectOption('Letter');
  const { bytes } = await app.download(async () => {
    await dialog.getByRole('button', { name: 'Save', exact: true }).press('Enter');
    await expect(page.locator('html')).toHaveAttribute('data-saving', 'yes');
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], 'bad.pdf'));
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: data, cancelable: true }));
    });
    await page.getByRole('button', { name: 'Discard' }).press('Enter');
    await expect(page.locator('html')).toHaveAttribute('data-handed', 'openPdf');
    expect(await records(app, 'recovery'), 'kept before the file was read').toHaveLength(1);
  });
  await page.mouse.up();
  await expect(page.locator('.unsaved'), 'on a page of another size').toHaveText('Copy saved');
  await page.close();

  const { AppPage: Page } = await import('./app.ts');
  const again = new Page(await context.newPage());
  await again.open();
  await offer(again).getByRole('button', { name: 'Restore' }).click();
  /** Both lines, a row up or down, as the page was smaller than the picture. */
  const expectLines = async (x: number, rows: readonly number[]) => {
    for (const y of rows) {
      const near = () =>
        Promise.all([-2, -1, 0, 1, 2].map(async (d) => (await again.pixel(x, y + d))?.[0]));
      await expect
        .poll(async () => Math.min(...(await near()).map((v) => v ?? 255)))
        .toBeLessThan(170);
    }
  };
  await expectLines(30, [100, 200]);
  expect(pageSizes(bytes)).toEqual([[792, 612]]);
  await again.openFile({ name: 'out.pdf', mimeType: '', buffer: bytes }, 'Discard');
  await expect(again.page.locator('.document-title')).toHaveText('out');
  // Letter sideways is 1584 px wide here, and the picture of 1280 by 800 fills its width.
  const scale = 1584 / 1280;
  const top = (1224 - 800 * scale) / 2;
  await expectLines(
    Math.round(30 * scale),
    [100, 200].map((y) => Math.round(top + y * scale)),
  );
  expect((await again.pixel(Math.round(30 * scale), Math.round(top + 150 * scale)))![0]).toBe(255);
});

test('A copy is offered for seven days and then deleted', async ({ app }) => {
  await plant(app, [
    { id: 'old', name: 'last week', age: 8 * DAY },
    { id: 'recent', name: 'this week', age: 6 * DAY },
  ]);
  await app.open();
  await expect(offer(app)).toContainText('"this week"');
  await expect(offer(app)).toContainText('keeps such a copy for 7 days');
  expect(await names(app)).toEqual(['this week']);
  await offer(app).getByRole('button', { name: 'Discard' }).click();
  await expect.poll(() => names(app)).toEqual([]);
  await expect(offer(app)).toHaveCount(0);
});

test('Records that are not drafts are deleted, and the real one is still offered', async ({
  app,
  context,
}) => {
  await openShot(app, 'lost.png');
  await drawLine(app);
  await keepNow(app);
  await expect.poll(() => names(app)).toEqual(['lost']);
  const [real] = await records(app, 'recovery');
  await plant(app, [
    { id: 'no fields' },
    { id: 'wrong types', name: 5, savedAt: 'now', document: 'bytes' },
    { id: 'no bytes', name: 'x', age: 0, document: { length: 4 } },
    { id: 'no time', name: 'x', savedAt: Number.NaN },
    { id: 'future', name: { toString: 'x' }, savedAt: Date.now() * 2 },
  ]);
  // And the real one with a PDF behind it that is no PDF source.
  await app.page.evaluate(
    (id) =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open('webpaint:store');
        open.onsuccess = () => {
          const table = open.result.transaction('recovery', 'readwrite').objectStore('recovery');
          const get = table.get(id);
          get.onsuccess = () => {
            const bad = { data: 'not bytes', pageIndex: -1, pageCount: 'many' };
            table.put({ ...(get.result as object), pdf: bad }).onsuccess = () => {
              open.result.close();
              resolve();
            };
          };
        };
      }),
    real!.id,
  );
  await app.page.close();

  const { AppPage: Page } = await import('./app.ts');
  const again = new Page(await context.newPage());
  await again.open();
  await expect(offer(again)).toContainText('"lost"');
  expect(await names(again), 'the others are gone').toEqual(['lost']);
  await offer(again).getByRole('button', { name: 'Restore' }).click();
  await expect.poll(() => again.size()).toEqual({ width: 200, height: 120 });
  expect(await again.pixel(30, 100)).toEqual(BLACK);
  expect(await again.pixel(30, 30)).toEqual(RED);
  await expect(again.page.getByRole('group', { name: 'Pages' })).toHaveCount(0);
  await expect(again.page.getByRole('alert')).toBeEmpty();
});

test.describe('A database that a newer version of the app has changed', () => {
  const leave = (tables: readonly string[]) => async (app: AppPage) => {
    await app.page.addInitScript((names) => {
      const open = indexedDB.open('webpaint:store', 2);
      open.onupgradeneeded = () => {
        const database = open.result;
        for (const name of [...database.objectStoreNames]) database.deleteObjectStore(name);
        for (const name of names) database.createObjectStore(name, { keyPath: 'id' });
      };
      open.onsuccess = () => {
        open.result.close();
      };
    }, tables);
    await app.open();
  };

  test('is still used for the copy of unsaved work', async ({ app }) => {
    await leave(['recovery', 'signatures'])(app);
    await drawLine(app, 300);
    await keepNow(app);
    await expect.poll(() => names(app)).toEqual(['Untitled']);
    await expect(app.page.getByRole('alert')).toBeEmpty();
  });

  test('says so, once, when it cannot hold the copy', async ({ app }) => {
    await leave(['signatures'])(app);
    await drawLine(app, 300);
    await keepNow(app);
    const message = app.page.getByRole('alert');
    await expect(message).toContainText('This browser cannot keep a copy of unsaved work.');
    await expect(message).toContainText('Save the picture as a file');
    await message.getByRole('button', { name: 'Dismiss' }).click();
    await expect(message).toBeEmpty();
    await drawLine(app, 320);
    await keepNow(app);
    await app.page.waitForTimeout(400);
    await expect(message, 'not again').toBeEmpty();
  });
});

test('Help removes what is kept on this computer, after one question', async ({ app }) => {
  const { page } = app;
  await page.getByRole('button', { name: '#0000ff' }).click();
  await app.press('x');
  await sign(app, true);
  await expect.poll(async () => (await records(app, 'signatures')).length).toBe(1);
  await plant(app, [{ id: 'left', name: 'left behind', age: DAY }]);
  await app.click({ x: 700, y: 400 }, 'left', 'Alt');
  const recent = () =>
    page.evaluate(() => {
      const kept = JSON.parse(localStorage.getItem('webpaint:preferences') ?? '{}') as {
        recentColours?: unknown[];
      };
      return kept.recentColours?.length ?? 0;
    });
  await expect.poll(recent).toBeGreaterThan(0);

  await app.menu('Help', 'Remove what is kept on this computer…');
  const question = page.getByRole('dialog', { name: 'Remove what is kept on this computer?' });
  await question.getByRole('button', { name: 'Cancel' }).click();
  expect(await names(app)).toContain('left behind');
  await app.menu('Help', 'Remove what is kept on this computer…');
  await question.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByRole('alert')).toContainText('Removed.');
  expect(await records(app, 'signatures')).toEqual([]);
  expect(await names(app)).not.toContain('left behind');
  await expect.poll(recent).toBe(0);
  expect(await page.evaluate(() => localStorage.getItem('webpaint:keeps-signatures'))).toBeNull();
  expect(await app.undoDepth(), 'the open picture is as it was').toBe(1);

  await page.getByRole('menuitem', { name: 'Help', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Help' })
    .getByText(/^About/)
    .click();
  await expect(page.getByRole('dialog')).toContainText('keeps a copy of unsaved work for 7 days');
});

test('A captured screen that never plays is let go of', async ({ page, app }) => {
  await page.addInitScript(() => {
    const getDisplayMedia = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 180;
      canvas.getContext('2d')!.fillRect(0, 0, 320, 180);
      const stream = canvas.captureStream();
      Object.assign(window, { stream });
      return Promise.resolve(stream);
    };
    Object.defineProperty(MediaDevices.prototype, 'getDisplayMedia', { value: getDisplayMedia });
    // Hidden behind a sign-in screen, or minimized: no frame ever comes.
    HTMLMediaElement.prototype.play = () => new Promise(() => undefined);
  });
  await app.open();
  await app.menu('File', 'Capture screen…');
  await expect(page.getByRole('alert')).toContainText('The screen could not be captured.', {
    timeout: 12_000,
  });
  expect(
    await page.evaluate(() =>
      (window as unknown as { stream: MediaStream }).stream.getTracks().map((t) => t.readyState),
    ),
    'and the browser stops capturing',
  ).toEqual(['ended']);
  expect(await app.size(), 'the picture is as it was').not.toEqual({ width: 320, height: 180 });
  await expect(page.locator('.busy')).toBeEmpty();
});

test.describe('A document whose text boxes ask for more memory than a picture may', () => {
  const frame = (width: number, height: number) => ({ x: 0, y: 0, width, height });
  for (const [what, frames] of [
    ['64 boxes of 8192 by 4096', Array.from({ length: 64 }, () => frame(8192, 4096))],
    ['one box of 20000 by 20000', [frame(20_000, 20_000)]],
  ] as const) {
    test(`${what}: opens as a flat picture, says so, and does not stall`, async ({ app }) => {
      const { page } = app;
      await app.press('ControlOrMeta+0');
      await app.press('t');
      await page.waitForFunction(() => document.fonts.size === 16);
      await app.click({ x: 200, y: 150 });
      await page.keyboard.type('Signed');
      await app.press('ControlOrMeta+Enter');
      const fingerprint = () => page.evaluate(() => window.__webpaintTest!.fingerprint());
      const drawn = await fingerprint();
      const good = await app.save('project');
      const hostile = withMetadata(good.bytes, (metadata) => {
        const [one] = metadata['textObjects'] as Record<string, unknown>[];
        metadata['textObjects'] = frames.map((box, i) => ({ ...one, id: `box ${i}`, frame: box }));
      });

      await page.evaluate(() => {
        const gaps = { longest: 0, last: performance.now() };
        Object.assign(window, { gaps });
        setInterval(() => {
          const now = performance.now();
          gaps.longest = Math.max(gaps.longest, now - gaps.last);
          gaps.last = now;
        }, 5);
      });
      await app.openFile({ name: 'hostile.webpaint', mimeType: '', buffer: hostile });
      await expect(page.getByRole('alert')).toContainText(
        'The text in this file is part of the picture now.',
      );
      await expect(page.getByRole('alert')).toContainText('too large or damaged');
      expect(await fingerprint(), 'the picture, text and all').toBe(drawn);
      expect(await page.evaluate(() => window.__webpaintTest!.textObjects())).toEqual([]);
      await app.frame();
      await page.waitForTimeout(200);
      const longest = await page.evaluate(
        () => (window as unknown as { gaps: { longest: number } }).gaps.longest,
      );
      expect(longest, 'the page stayed alive').toBeLessThan(500);

      // And the file as it was written still has its text.
      await app.openFile({ name: 'good.webpaint', mimeType: '', buffer: good.bytes });
      await expect
        .poll(() => page.evaluate(() => window.__webpaintTest!.textObjects().length))
        .toBe(1);
    });
  }
});
