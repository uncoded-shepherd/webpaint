import { COMMANDS } from '../src/commands/commands.ts';
import type { Shortcut } from '../src/commands/command.ts';
import { expect, test } from './fixtures.ts';

/** As a keyboard on this system would type it. */
const typed = ({ key, mod, ctrl, alt, shift }: Shortcut): string => {
  const names: Record<string, string> = {
    delete: 'Delete',
    backspace: 'Backspace',
    enter: 'Enter',
    pageup: 'PageUp',
    pagedown: 'PageDown',
    '"': 'Quote',
    '+': 'Equal',
  };
  return [(mod || ctrl) && 'Control', alt && 'Alt', shift && 'Shift', names[key] ?? key]
    .filter(Boolean)
    .join('+');
};

test('Every shortcut reaches the app before the browser uses it', async ({ app }) => {
  const { page } = app;
  await page.evaluate(() => {
    window.print = () => undefined;
    const seen: string[] = [];
    Object.assign(window, { seen });
    // After the app's own listener. Taken by the app, or left for the browser.
    window.addEventListener('keydown', (event) => {
      if (!/^(Control|Alt|Shift|Meta)/.test(event.key)) {
        seen.push(event.defaultPrevented ? 'taken' : `left: ${event.key}`);
      }
    });
    window.addEventListener('paste', () => seen.push('paste'));
  });
  const wrong: string[] = [];
  for (const command of COMMANDS) {
    for (const shortcut of command.shortcuts ?? []) {
      const keys = typed(shortcut);
      await page.evaluate(() => (window as unknown as { seen: string[] }).seen.splice(0));
      await app.press(keys);
      const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
      const isRight =
        command.id === 'edit.paste' ? seen.includes('paste') : seen.join() === 'taken';
      if (!isRight) wrong.push(`${command.id} ${keys}: ${seen.join() || 'nothing came'}`);
      await expect(page.locator('.canvas')).toBeAttached();
      while ((await page.getByRole('dialog').count()) > 0) await app.press('Escape');
      await app.press('Escape');
    }
  }
  expect(wrong).toEqual([]);
});
