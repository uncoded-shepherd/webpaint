import { readFileSync } from 'node:fs';
import type { TextObject, TextRun, TextStyle } from '@app/engine';
import type { At } from './app.ts';
import { AppPage } from './app.ts';
import { expect, test } from './fixtures.ts';

/** With the text tool armed, all the bundled fonts there, and the picture at 100%. */
async function armText(app: AppPage): Promise<void> {
  await app.press('ControlOrMeta+0');
  await app.press('t');
  await app.page.waitForFunction(() => document.fonts.size === 16);
}
const textOf = (app: AppPage): Promise<string[]> =>
  app.page.evaluate(() =>
    window.__webpaintTest!.textObjects().map(({ runs }) => runs.map(({ text }) => text).join('')),
  );
const objects = (app: AppPage) => app.page.evaluate(() => window.__webpaintTest!.textObjects());
async function onlyObject(app: AppPage): Promise<TextObject> {
  const all = await objects(app);
  expect(all).toHaveLength(1);
  return all[0]!;
}
const fingerprint = (app: AppPage): Promise<string> =>
  app.page.evaluate(() => window.__webpaintTest!.fingerprint());
const type = (app: AppPage, text: string): Promise<void> => app.page.keyboard.type(text);
const box = (x: number, y: number, width: number, height: number): readonly At[] => [
  { x, y },
  { x: x + width - 1, y: y + height - 1 },
];
const field = (app: AppPage) => app.page.getByRole('textbox', { name: 'Text', exact: true });
/** The size of the hidden field's selection says where the caret is. */
const caret = (app: AppPage): Promise<[number, number]> =>
  field(app).evaluate((element: HTMLTextAreaElement) => [
    element.selectionStart,
    element.selectionEnd,
  ]);

test.describe('Typing', () => {
  test('A click and some letters make a text box, landed as one undo step', async ({ app }) => {
    await armText(app);
    const blank = await fingerprint(app);
    await app.click({ x: 400, y: 300 });
    await type(app, 'Hello there');
    expect(await textOf(app), 'it is in the picture while it is typed').toEqual(['Hello there']);
    const typed = await fingerprint(app);
    expect(typed).not.toBe(blank);
    expect(await app.undoDepth()).toBe(0);
    await app.press('ControlOrMeta+Enter');
    await expect(field(app)).toHaveCount(0);
    expect(await fingerprint(app), 'what was typed is what lands').toBe(typed);
    expect(await app.undoDepth()).toBe(1);

    await app.press('ControlOrMeta+z');
    expect(await textOf(app)).toEqual([]);
    expect(await fingerprint(app)).toBe(blank);
    await app.press('ControlOrMeta+Shift+z');
    expect(await fingerprint(app)).toBe(typed);
  });

  test('A click makes one line, pulled back inside the picture', async ({ app }) => {
    await app.press('t');
    const { width, height } = await app.size();
    await app.click({ x: width - 3, y: height - 3 });
    await type(app, 'In');
    const { frame } = await onlyObject(app);
    expect(frame.x + frame.width).toBeLessThanOrEqual(width);
    expect(frame.y + frame.height).toBe(height);
    expect(await app.undoDepth()).toBe(0);
  });

  test('An empty box, or one of spaces, leaves nothing behind', async ({ app }) => {
    await armText(app);
    for (const text of ['', '   ']) {
      await app.click({ x: 400, y: 300 });
      await type(app, text);
      await app.press('ControlOrMeta+Enter');
      expect(await textOf(app)).toEqual([]);
      expect(await app.undoDepth()).toBe(0);
    }
  });

  test('Escape takes it all back, and undo has it still', async ({ app }) => {
    await armText(app);
    const blank = await fingerprint(app);
    await app.click({ x: 400, y: 300 });
    await type(app, 'Never mind');
    await app.press('Escape');
    await expect(field(app)).toHaveCount(0);
    expect(await fingerprint(app)).toBe(blank);
    await app.press('ControlOrMeta+z');
    expect(await textOf(app)).toEqual(['Never mind']);
    await app.press('ControlOrMeta+z');
    expect(await fingerprint(app)).toBe(blank);
    expect(await app.undoDepth()).toBe(0);
  });

  test('What looks like HTML is text', async ({ app }) => {
    await armText(app);
    const text = '<img src=x onerror="document.title=1"><b>&amp;</b>';
    await app.click({ x: 300, y: 300 });
    await type(app, text);
    await app.press('ControlOrMeta+Enter');
    expect(await textOf(app)).toEqual([text]);
    expect(await app.page.title()).not.toBe('1');
    expect(await app.page.locator('img').count()).toBe(0);
  });
});

test.describe('What is typed is what lands', () => {
  const words = 'The quick brown fox jumps over the lazy dog, AV Wavy “To” office 1234 again';
  // A view shows the same picture at every density and zoom; keep them to compare.
  const seen = new Map<string, string>();
  for (const deviceScaleFactor of [1, 2]) {
    test.describe(`at device pixel ratio ${deviceScaleFactor}`, () => {
      test.use({ deviceScaleFactor });
      for (const zoom of [1, 2]) {
        test(`at zoom ${zoom}`, async ({ app, browserName }) => {
          await armText(app);
          if (zoom === 2) await app.press('ControlOrMeta+=');
          expect(await app.zoom()).toBe(zoom);
          await app.drag(box(520, 330, 260, 60));
          await type(app, words);
          const typed = await fingerprint(app);
          const { frame } = await onlyObject(app);
          expect(frame.height, 'it wrapped, and the box grew with it').toBeGreaterThan(60);
          // Every line on the screen, letter by letter, is the picture's own pixels.
          for (const x of [525, 560, 611, 660]) {
            const at = { x, y: 350 };
            expect(await app.shown(at)).toEqual(await app.pixel(at.x, at.y));
          }
          await app.press('ControlOrMeta+Enter');
          expect(await fingerprint(app)).toBe(typed);
          // Opening it again draws the same once more.
          await app.click({ x: 560, y: 350 });
          await expect(field(app)).toBeAttached();
          expect(await fingerprint(app)).toBe(typed);
          await app.press('ControlOrMeta+Enter');
          expect(await fingerprint(app)).toBe(typed);
          expect(await app.undoDepth(), 'looking changes nothing').toBe(1);

          const other = seen.get(browserName);
          seen.set(browserName, typed);
          if (other) expect(typed, 'the same as at the zoom or density before').toBe(other);
        });
      }
    });
  }
});

test.describe('In an open box', () => {
  test('Undo goes back word by word, and never past the box', async ({ app }) => {
    await armText(app);
    await app.click({ x: 400, y: 300 });
    await type(app, 'one two');
    await app.press('ControlOrMeta+z');
    expect(await textOf(app)).toEqual(['one']);
    await app.press('ControlOrMeta+Shift+z');
    expect(await textOf(app)).toEqual(['one two']);
    for (let i = 0; i < 5; i++) await app.press('ControlOrMeta+z');
    expect(await textOf(app)).toEqual([]);
    await expect(field(app), 'the box is still open').toBeAttached();
    await type(app, 'x');
    await app.press('ControlOrMeta+Enter');
    expect(await app.undoDepth()).toBe(1);
  });

  test('Edit-menu undo and redo stay in the active text session', async ({ app }) => {
    await armText(app);
    await app.click({ x: 400, y: 300 });
    await type(app, 'hello');
    await app.press('ControlOrMeta+b');
    await type(app, ' world');
    await app.menu('Edit', 'Undo');
    expect(await textOf(app)).toEqual(['hello']);
    await expect(field(app)).toBeFocused();
    await app.menu('Edit', 'Redo');
    expect(await textOf(app)).toEqual(['hello world']);
    await expect(field(app)).toBeFocused();
    expect(await app.undoDepth()).toBe(0);
  });

  test('The Text menu styles what is selected, and finishes', async ({ app }) => {
    await armText(app);
    await app.click({ x: 400, y: 300 });
    await type(app, 'one two');
    await app.press('ControlOrMeta+Shift+ArrowLeft');
    await app.menu('Text', 'Bold');
    await app.menu('Text', 'Align right');
    const { runs } = await onlyObject(app);
    expect(runs.map(({ text, style }) => [text, style.isBold, style.alignment])).toEqual([
      ['one ', false, 'right'],
      ['two', true, 'right'],
    ]);
    await expect(field(app)).toBeFocused();
    await app.menu('Text', 'Finish text');
    await expect(field(app)).toHaveCount(0);
    expect(await app.undoDepth()).toBe(1);
  });

  test('An unfinished draft is unsaved work, and Escape restores clean state', async ({ app }) => {
    const unsaved = app.page.getByText('Not saved', { exact: true });
    await armText(app);
    await expect(unsaved).toHaveCount(0);
    await app.click({ x: 400, y: 300 });
    await type(app, 'draft');
    await expect(unsaved).toBeVisible();
    await app.press('Escape');
    await expect(unsaved).toHaveCount(0);
  });

  test('Zoom keeps the box open, the selection and the size of the letters', async ({ app }) => {
    await armText(app);
    await app.click({ x: 600, y: 400 });
    await type(app, 'zoom me');
    await app.press('Home');
    await app.press('Shift+ArrowRight');
    const before = await fingerprint(app);
    await app.press('ControlOrMeta+=');
    expect(await app.zoom()).toBeGreaterThan(1);
    await expect(field(app)).toBeFocused();
    expect(await caret(app)).toEqual([0, 1]);
    expect(await fingerprint(app)).toBe(before);
  });

  test('The caret moves by lines as they are wrapped', async ({ app }) => {
    await armText(app);
    await app.drag(box(400, 300, 160, 200));
    await type(app, 'aaaaaa aaaaaa aaaaaa');
    expect(await caret(app)).toEqual([20, 20]);
    await app.press('ArrowUp');
    expect(await caret(app)).toEqual([13, 13]);
    await app.press('Home');
    expect(await caret(app)).toEqual([7, 7]);
    await app.press('ArrowUp');
    expect(await caret(app)).toEqual([0, 0]);
    await app.press('Shift+ArrowDown');
    expect(await caret(app)).toEqual([0, 7]);
    await type(app, 'X');
    expect(await textOf(app)).toEqual(['Xaaaaaa aaaaaa']);
    await app.press('End');
    await app.press('ArrowLeft');
    await app.press('Backspace');
    await app.press('Delete');
    expect(await textOf(app)).toEqual(['Xaaaaaaaaaaa']);
  });

  test('The mouse sets the caret, and selects letters and words', async ({ app }) => {
    await armText(app);
    await app.drag(box(400, 300, 500, 60));
    await type(app, 'iiii wide words');
    await app.click({ x: 402, y: 320 });
    expect(await caret(app)).toEqual([0, 0]);
    await app.drag([
      { x: 401, y: 320 },
      { x: 480, y: 320 },
      { x: 890, y: 320 },
    ]);
    expect(await caret(app)).toEqual([0, 15]);
    const { x, y } = await app.where({ x: 480, y: 320 });
    await app.page.mouse.dblclick(x, y);
    expect(await caret(app)).toEqual([5, 9]);
    await type(app, 'W');
    expect(await textOf(app)).toEqual(['iiii W words']);
  });

  test('A style goes to the selected letters, from the keys and the options', async ({ app }) => {
    await armText(app);
    await app.click({ x: 300, y: 300 });
    await type(app, 'ab cd');
    await app.press('Shift+ArrowLeft');
    await app.press('Shift+ArrowLeft');
    await app.press('ControlOrMeta+b');
    const bold = app.page.getByRole('button', { name: 'Bold' });
    await expect(bold).toHaveAttribute('aria-pressed', 'true');
    await app.page.getByRole('button', { name: 'Italic' }).click();
    await expect(field(app), 'the keyboard comes back to the text').toBeFocused();
    await app.page.getByLabel('Font').selectOption('Caveat');
    const { runs } = await onlyObject(app);
    expect(
      runs.map(({ text, style }) => [text, style.isBold, style.isItalic, style.fontName]),
    ).toEqual([
      ['ab ', false, false, 'Inter'],
      ['cd', true, true, 'Caveat'],
    ]);
    // Back in the plain part, the controls show that.
    await field(app).focus();
    await app.press('Home');
    await expect(bold).toHaveAttribute('aria-pressed', 'false');
    await expect(app.page.getByLabel('Font')).toHaveValue('Inter');
  });

  test('Size and color go to the selected letters too', async ({ app }) => {
    await armText(app);
    await app.click({ x: 300, y: 300 });
    await type(app, 'ab cd');
    await app.press('Shift+ArrowLeft');
    await app.press('Shift+ArrowLeft');
    await app.page.getByRole('slider', { name: 'Size' }).fill('60');
    // Swaps the two colors: black and white.
    await app.menu('Tools', 'Swap colors');
    const { runs } = await onlyObject(app);
    expect(runs.map(({ text, style }) => [text, style.pointSize, style.colour.red])).toEqual([
      ['ab ', 36, 0],
      ['cd', 60, 1],
    ]);
  });

  test('Fonts of the computer are asked for by a click, and then in the list', async ({ page }) => {
    await page.addInitScript(() => {
      window.queryLocalFonts = () =>
        Promise.resolve([{ family: 'Zapped' }, { family: 'Arial' }, { family: 'Arial' }]);
    });
    const app = new AppPage(page);
    await app.open();
    await armText(app);
    const font = page.getByLabel('Font');
    await expect(font.locator('option', { hasText: 'Zapped' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Show fonts on this computer' }).click();
    await expect(font.locator('optgroup[label="On this computer"] option')).toHaveText([
      'Arial',
      'Zapped',
    ]);
    await font.selectOption('Zapped');
    await app.click({ x: 300, y: 300 });
    await type(app, 'x');
    expect((await onlyObject(app)).runs[0]!.style.fontName).toBe('Zapped');
  });

  test('Copy, cut and paste carry plain text', async ({ app }) => {
    await armText(app);
    await app.click({ x: 300, y: 300 });
    await type(app, 'one <b>two</b>');
    await app.press('ControlOrMeta+a');
    await app.press('ControlOrMeta+c');
    await app.press('ArrowRight');
    await app.press('ControlOrMeta+v');
    expect(await textOf(app)).toEqual(['one <b>two</b>one <b>two</b>']);
    await app.press('ControlOrMeta+a');
    await app.press('ControlOrMeta+x');
    expect(await textOf(app)).toEqual([]);
    await app.press('ControlOrMeta+v');
    expect(await textOf(app)).toEqual(['one <b>two</b>one <b>two</b>']);
    const { runs } = await onlyObject(app);
    expect(runs).toHaveLength(1);
  });

  test('More text than a document may hold is refused, and says so', async ({ app }) => {
    await armText(app);
    await app.click({ x: 300, y: 300 });
    await type(app, 'kept');
    await field(app).evaluate((element: HTMLTextAreaElement) => {
      element.value += 'x'.repeat(70_000);
      element.dispatchEvent(
        new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }),
      );
    });
    expect(await textOf(app)).toEqual(['kept']);
    await expect(field(app)).toHaveValue('kept');
    await expect(app.page.getByText('too much text for one box')).toBeVisible();
  });
});

test.describe('The box', () => {
  test('A side handle wraps the text again, and the frame moves the box', async ({ app }) => {
    await armText(app);
    await app.drag(box(400, 300, 300, 50));
    await type(app, 'wrap this again');
    const frame = async () => (await onlyObject(app)).frame;
    expect(await frame()).toMatchObject({ x: 400, y: 300, width: 300, height: 50 });
    // The handles sit on a line nine pixels out.
    await app.drag([
      { x: 709, y: 325 },
      { x: 650, y: 325 },
      { x: 559, y: 325 },
    ]);
    const narrow = await frame();
    expect(narrow).toMatchObject({ x: 400, y: 300, width: 150 });
    expect(narrow.height).toBeGreaterThan(80);
    await app.drag([
      { x: 430, y: 295 },
      { x: 440, y: 295 },
      { x: 460, y: 315 },
    ]);
    expect(await frame()).toMatchObject({ x: 430, y: 320, width: 150, height: narrow.height });
    await app.drag(
      [
        { x: 460, y: 340 },
        { x: 470, y: 340 },
        { x: 480, y: 340 },
      ],
      'left',
      'Control',
    );
    await app.press('ControlOrMeta+Enter');
    expect(await onlyObject(app)).toMatchObject({ frame: { x: 450, y: 320 } });
    expect(await app.undoDepth()).toBe(1);
  });

  test('Ctrl and a click outside the open box still opens the menu', async ({ app }) => {
    await armText(app);
    await app.drag(box(400, 300, 300, 50));
    await type(app, 'words');
    const menu = app.page.getByRole('menu', { name: 'Canvas' });
    await app.page.keyboard.down('Control');
    await app.click({ x: 450, y: 320 });
    await expect(menu, 'on the box it is a grip').toHaveCount(0);
    await app.click({ x: 900, y: 600 });
    await expect(menu).toBeVisible();
    await app.page.keyboard.up('Control');
  });

  test('Reopens with a click of the text tool, and Escape puts it back as it was', async ({
    app,
  }) => {
    await armText(app);
    await app.click({ x: 400, y: 300 });
    await type(app, 'First');
    await app.press('ControlOrMeta+Enter');
    const landed = await fingerprint(app);
    const before = await objects(app);
    await app.click({ x: 402, y: 320 });
    await type(app, 'Not ');
    expect(await textOf(app)).toEqual(['Not First']);
    await app.press('Escape');
    expect(await objects(app)).toEqual(before);
    expect(await fingerprint(app)).toBe(landed);
    // What it threw away, and throwing it away.
    expect(await app.undoDepth()).toBe(3);

    await app.click({ x: 402, y: 320 });
    await type(app, 'The ');
    // A click beside it lands it, and does not open another.
    await app.click({ x: 402, y: 600 });
    await expect(field(app)).toHaveCount(0);
    expect(await textOf(app)).toEqual(['The First']);
    expect(await app.undoDepth()).toBe(4);
    await app.press('ControlOrMeta+z');
    expect(await textOf(app)).toEqual(['First']);
  });

  test('Reopens with a double click of Select', async ({ app }) => {
    await armText(app);
    await app.click({ x: 400, y: 300 });
    await type(app, 'Again');
    await app.press('ControlOrMeta+Enter');
    await app.press('m');
    const { x, y } = await app.where({ x: 420, y: 320 });
    await app.page.mouse.dblclick(x, y);
    await expect(field(app)).toBeFocused();
    await app.press('End');
    await type(app, '!');
    await app.press('ControlOrMeta+Enter');
    expect(await textOf(app)).toEqual(['Again!']);
  });

  test('Emptied, it is gone, and undo brings it back editable', async ({ app }) => {
    await armText(app);
    await app.click({ x: 400, y: 300 });
    await type(app, 'Gone');
    await app.press('ControlOrMeta+Enter');
    await app.click({ x: 402, y: 320 });
    await app.press('ControlOrMeta+a');
    await app.press('Backspace');
    await app.press('ControlOrMeta+Enter');
    expect(await textOf(app)).toEqual([]);
    await app.press('ControlOrMeta+z');
    expect(await textOf(app)).toEqual(['Gone']);
  });

  test('Paint over it makes pixels of it, and undo makes it text again', async ({ app }) => {
    await armText(app);
    await app.click({ x: 400, y: 300 });
    await type(app, 'Under');
    await app.press('ControlOrMeta+Enter');
    const landed = await fingerprint(app);
    await app.press('p');
    await app.drag(box(300, 200, 40, 1));
    expect(await textOf(app), 'a stroke elsewhere leaves it alone').toEqual(['Under']);
    await app.drag(box(395, 320, 100, 1));
    expect(await textOf(app)).toEqual([]);
    await app.press('ControlOrMeta+z');
    expect(await textOf(app)).toEqual(['Under']);
    await app.press('ControlOrMeta+z');
    expect(await fingerprint(app)).toBe(landed);
  });
});

test.describe('Saved pictures', () => {
  test('Have the text in their pixels, also of a box that is still open', async ({ app }) => {
    const { page } = app;
    await armText(app);
    await app.drag(box(400, 300, 200, 60));
    await type(app, 'Export');
    const typed = await fingerprint(app);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const coming = page.waitForEvent('download');
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    const bytes = [...readFileSync(await (await coming).path())];
    const dark = await page.evaluate(async (png) => {
      const image = await createImageBitmap(new Blob([new Uint8Array(png)]));
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(400, 300, 200, 60);
      const found: number[] = [];
      for (let i = 0; i < data.length; i += 4) if (data[i]! < 40) found.push(i / 4);
      return found;
    }, bytes);
    expect(dark.length).toBeGreaterThan(300);
    for (const at of [dark[0]!, dark[dark.length >> 1]!, dark.at(-1)!]) {
      const [red] = (await app.pixel(400 + (at % 200), 300 + Math.floor(at / 200)))!;
      expect(red).toBeLessThan(40);
    }
    expect(await fingerprint(app), 'and the picture is as it was').toBe(typed);
    expect(await textOf(app), 'with the text still editable').toEqual(['Export']);
  });
});

test.describe('An input method', () => {
  /** One composition after the first letter: each step replaces the last, and `result` lands. */
  async function compose(
    app: AppPage,
    browserName: string,
    steps: readonly string[],
    result: string,
  ): Promise<void> {
    if (browserName === 'chromium') {
      const cdp = await app.page.context().newCDPSession(app.page);
      for (const text of steps) {
        const { length } = text;
        await cdp.send('Input.imeSetComposition', {
          text,
          selectionStart: length,
          selectionEnd: length,
        });
        expect(await textOf(app), 'shown while it is composed').toEqual([`a${text}b`]);
      }
      await cdp.send('Input.insertText', { text: result });
      return;
    }
    // The other two cannot be driven from outside; these are the events they send.
    const fire = (kind: string, data: string): Promise<void> =>
      field(app).evaluate(
        (element, [name, text]) => {
          element.dispatchEvent(new CompositionEvent(name, { data: text, bubbles: true }));
        },
        [kind, data] as const,
      );
    await fire('compositionstart', '');
    let length = 0;
    for (const text of [...steps, result]) {
      await field(app).evaluate(
        (element: HTMLTextAreaElement, [data, old]) => {
          element.setRangeText(data, 1, 1 + old, 'end');
          element.dispatchEvent(
            new InputEvent('input', {
              inputType: 'insertCompositionText',
              data,
              isComposing: true,
              bubbles: true,
            }),
          );
        },
        [text, length] as const,
      );
      expect(await textOf(app), 'shown while it is composed').toEqual([`a${text}b`]);
      ({ length } = text);
    }
    await fire('compositionend', result);
  }

  for (const [name, steps, result] of [
    ['An input method composes in place and lands as typed', ['に', 'にほ'], '日本'],
    ['A dead key waits for its letter', ['´'], 'é'],
  ] as const) {
    test(name, async ({ app, browserName }) => {
      await armText(app);
      await app.click({ x: 300, y: 300 });
      await type(app, 'ab');
      await app.press('ArrowLeft');
      await compose(app, browserName, steps, result);
      expect(await textOf(app)).toEqual([`a${result}b`]);
      await type(app, '!');
      expect(await textOf(app)).toEqual([`a${result}!b`]);
      await app.press('ControlOrMeta+z');
      await app.press('ControlOrMeta+z');
      expect(await textOf(app), 'the word is one step').toEqual(['ab']);
    });
  }

  test('Emoji and accents come in whole', async ({ app }) => {
    await armText(app);
    await app.click({ x: 300, y: 300 });
    await app.page.keyboard.insertText('é👩‍🚀');
    await app.page.keyboard.insertText('x');
    expect(await textOf(app)).toEqual(['é👩‍🚀x']);
    await app.press('Backspace');
    await app.press('ArrowLeft');
    expect((await caret(app))[0], 'one step over the whole picture').toBe(1);
  });
});

test.describe('The letters', () => {
  const plain: TextStyle = {
    fontName: 'Inter',
    pointSize: 36,
    colour: { red: 0, green: 0, blue: 0, alpha: 1 },
    alignment: 'left',
    isBold: false,
    isItalic: false,
    isUnderlined: false,
    haloWidth: 0,
  };
  const run = (text: string, patch: Partial<TextStyle> = {}): TextRun => ({
    text,
    style: { ...plain, ...patch },
  });
  const draw = (app: AppPage, runs: readonly TextRun[], width = 300, height = 60) =>
    app.page.evaluate(([r, w, h]) => window.__webpaintTest!.drawRuns(r, w, h), [
      runs,
      width,
      height,
    ] as const);
  const measure = (app: AppPage, runs: readonly TextRun[], width = 1000) =>
    app.page.evaluate(([r, w]) => window.__webpaintTest!.measureRuns(r, w), [runs, width] as const);
  test.beforeEach(({ app }) => armText(app));

  test('Every bundled font is there, in four cuts', async ({ app }) => {
    const seen = new Set<string>();
    for (const fontName of ['Inter', 'Source Serif 4', 'JetBrains Mono', 'Caveat']) {
      for (const isBold of [false, true]) {
        const { pixels, rows } = await draw(app, [run('Hamburg', { fontName, isBold })]);
        expect(pixels).toBeGreaterThan(200);
        seen.add(rows.join());
        const italic = await draw(app, [run('Hamburg', { fontName, isBold, isItalic: true })]);
        // Caveat has no italic: it stays upright, and is not sheared.
        if (fontName === 'Caveat') expect(italic.rows).toEqual(rows);
        else seen.add(italic.rows.join());
      }
    }
    expect(seen.size).toBe(14);
  });

  test('Bold lays down more ink than regular', async ({ app }) => {
    const regular = await draw(app, [run('Illuminate')]);
    const bold = await draw(app, [run('Illuminate', { isBold: true })]);
    expect(bold.pixels).toBeGreaterThan(regular.pixels * 1.2);
  });

  test('Bold and italic resolve to a different face', async ({ app }) => {
    const styles = [{}, { isBold: true }, { isItalic: true }, { isBold: true, isItalic: true }];
    const widths = await Promise.all(
      styles.map(async (style) => (await measure(app, [run('Illuminate', style)])).width),
    );
    expect(new Set(widths).size).toBe(4);
  });

  test('Text wraps at the same places in every browser', async ({ app }) => {
    const text =
      'Sphinx of black quartz, judge my vow. Five boxing wizards jump “quickly” at 10:45.';
    const lines: Record<string, number[]> = {};
    for (const fontName of ['Inter', 'Source Serif 4', 'JetBrains Mono', 'Caveat']) {
      const one = await measure(app, [run('x', { fontName, pointSize: 24 })]);
      lines[fontName] = [];
      for (let width = 90; width <= 600; width += 34) {
        const { height } = await measure(app, [run(text, { fontName, pointSize: 24 })], width);
        lines[fontName].push(height / one.height);
      }
    }
    expect(lines).toEqual({
      Inter: [14, 10, 8, 6, 5, 5, 4, 4, 3, 3, 3, 3, 2, 2, 2, 2],
      'Source Serif 4': [12, 10, 7, 5, 5, 4, 4, 3, 3, 3, 3, 2, 2, 2, 2, 2],
      'JetBrains Mono': [15, 12, 10, 7, 6, 6, 5, 5, 4, 4, 3, 3, 3, 3, 3, 3],
      Caveat: [10, 6, 5, 4, 4, 3, 3, 3, 2, 2, 2, 2, 2, 2, 2, 2],
    });
  });

  test('measure grows with the number of lines', async ({ app }) => {
    const heights = await Promise.all(
      ['a', 'a\nb', 'a\nb\nc'].map(async (text) => (await measure(app, [run(text)])).height),
    );
    expect(heights[1]).toBe(heights[0]! * 2);
    expect(heights[2]).toBe(heights[0]! * 3);
  });

  test('A box grown to the measured height keeps every line', async ({ app }) => {
    const text = 'one two three four five six';
    const { height } = await measure(app, [run(text)], 130);
    const line = (await measure(app, [run('one')])).height;
    expect(height, 'a narrow box wraps rather than truncating').toBeGreaterThan(line * 2);
    const { rows } = await draw(app, [run(text)], 130, height);
    for (let top = 0; top < height; top += line) {
      expect(rows.slice(top, top + line).some((count) => count > 0)).toBe(true);
    }
    const short = await draw(app, [run(text)], 130, height - 1);
    expect(short.rows.slice(height - line).every((count) => count === 0)).toBe(true);
  });

  test('Underline adds a rule under the text', async ({ app }) => {
    const bare = await draw(app, [run('none')]);
    const ruled = await draw(app, [run('none', { isUnderlined: true })]);
    const { width } = await measure(app, [run('none')]);
    const extra = ruled.rows.map((count, y) => count - bare.rows[y]!);
    expect(extra.filter((count) => count > 0)).toHaveLength(3);
    expect(Math.max(...extra)).toBeGreaterThanOrEqual(width - 2);
    expect(extra.findIndex((count) => count > 0)).toBeGreaterThan(35);
  });

  test('A box too short for the text loses the lines that do not fit', async ({ app }) => {
    const { height } = await measure(app, [run('one')]);
    const single = await draw(app, [run('one')], 300, height);
    const triple = await draw(app, [run('one\ntwo\nthree')], 300, height * 2 - 1);
    expect(single.pixels).toBeGreaterThan(0);
    expect(triple.pixels).toBe(single.pixels);
    const all = await draw(app, [run('one\ntwo\nthree')], 300, height * 3);
    expect(all.pixels).toBeGreaterThan(single.pixels * 2);
  });

  test('Styled paragraphs keep their own left centre and right alignment', async ({ app }) => {
    const { height } = await measure(app, [run('I')]);
    const at = async (alignment: TextStyle['alignment']) =>
      (await draw(app, [run('I', { alignment })], 200, height)).left;
    expect(await at('left')).toBeLessThan(30);
    expect(Math.abs((await at('centre')) - 98)).toBeLessThan(10);
    expect(await at('right')).toBeGreaterThan(160);
  });

  test('A rim surrounds the letters and leaves them whole', async ({ app }) => {
    const white = { red: 1, green: 1, blue: 1, alpha: 1 };
    const bare = await draw(app, [run('mm')]);
    const rimmed = await draw(app, [run('mm', { haloColour: white, haloWidth: 0.08 })]);
    expect(rimmed.pixels).toBeGreaterThan(bare.pixels * 1.2);
  });

  test('Clear letters cut a hole of the same shape', async ({ app }) => {
    const { colour } = plain;
    const solid = await draw(app, [run('hole')]);
    const cut = await draw(app, [run('hole', { colour: { ...colour, alpha: 0 } })]);
    expect(cut.pixels).toBe(0);
    expect(cut.cutPixels).toBe(solid.pixels);
  });

  test('A long box is drawn without a seam', async ({ app }) => {
    // Taller than one tile. Every line is the same, so every line has the same ink.
    const { height } = await measure(app, [run('x')]);
    const lines = 60;
    const { rows } = await draw(
      app,
      [run(Array(lines).fill('gÅy').join('\n'))],
      200,
      height * lines,
    );
    const line = (i: number) => rows.slice(i * height, (i + 1) * height);
    for (let i = 1; i < lines - 1; i++) expect(line(i), `line ${i}`).toEqual(line(1));
  });

  test('A badge has its numeral, with the same letters', async ({ app }) => {
    await app.press('n');
    const inked = () =>
      app.page.evaluate(() => {
        let count = 0;
        for (let y = 285; y < 316; y++) {
          for (let x = 385; x < 416; x++) {
            const [r, g, b] = window.__webpaintTest!.pixelAt(x, y)!;
            if (r > 200 && g > 200 && b > 200) count++;
          }
        }
        return count;
      });
    await app.page.getByRole('slider', { name: 'Size' }).fill('40');
    await app.click({ x: 400, y: 300 });
    const one = await inked();
    expect(one).toBeGreaterThan(5);
    await app.press('ControlOrMeta+z');
    await app.click({ x: 400, y: 300 });
    expect(await inked()).toBeGreaterThan(0);
  });
});
