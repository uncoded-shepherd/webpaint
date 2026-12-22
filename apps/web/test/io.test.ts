import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialogs } from '../src/chrome/dialogs.ts';
import { download, safeFileName } from '../src/io/download.ts';
import { scaledSize } from '../src/io/files.ts';
import { baseName } from '../src/io/open.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('File names', () => {
  it('Lose what a file system would refuse, and are never empty', () => {
    for (const name of ['a/b', 'a\\b', 'a:b', 'a\u0000b', '..', '', '   ', 'a?b*']) {
      const safe = safeFileName(name);
      expect(safe, name).toMatch(/\S/);
      expect(safe, name).not.toMatch(/[/\\:?*\p{Cc}]/u);
      expect(safe, name).not.toMatch(/^\.+$/);
    }
    expect(safeFileName('Été 2026 (1)')).toBe('Été 2026 (1)');
  });
  it('Drop one extension and keep a leading dot', () => {
    expect(baseName('photo.final.png')).toBe('photo.final');
    expect(baseName('photo')).toBe('photo');
  });
});

it('A download is a click on a link to memory, under the right name', () => {
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    expect(this.download).toBe('a.png');
    expect(this.href).toBe('blob:x');
  });
  download(new Blob(['x']), 'a.png');
  expect(click).toHaveBeenCalledOnce();
});

it('A scaled size is whole and never zero', () => {
  expect(scaledSize({ width: 3, height: 1 }, 0.25)).toEqual({ width: 1, height: 1 });
  expect(scaledSize({ width: 101, height: 50 }, 0.5)).toEqual({ width: 51, height: 25 });
});

describe('Dialogs', () => {
  it('A question holds the keyboard and is answered once', async () => {
    const dialogs = new Dialogs();
    const answer = dialogs.confirm({
      title: 'Sure?',
      text: '',
      yes: 'Yes',
      no: 'No',
      danger: 'yes',
    });
    expect(dialogs.isModal).toBe(true);
    dialogs.reply(true);
    await expect(answer).resolves.toBe(true);
    expect(dialogs.isModal).toBe(false);
  });
  it('The color panel leaves the keyboard to the canvas', () => {
    const dialogs = new Dialogs();
    dialogs.pickColour('secondary');
    expect(dialogs.isModal).toBe(false);
    expect(dialogs.getState().picking).toBe('secondary');
  });
});
