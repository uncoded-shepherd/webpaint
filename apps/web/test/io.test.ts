import type { PdfSource } from '@app/codecs';
import { CodecError } from '@app/codecs';
import { Bitmap, PaintEngine } from '@app/engine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialogs } from '../src/chrome/dialogs.ts';
import { download, safeFileName } from '../src/io/download.ts';
import { codecs } from '../src/io/codecs.ts';
import { Files, scaledSize } from '../src/io/files.ts';
import { baseName, openingProblem } from '../src/io/open.ts';
import { Recovery } from '../src/io/recovery.ts';
import { createEditorStore } from '../src/state/editorStore.ts';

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

describe('What the app says when a file does not open', () => {
  const said = (code: CodecError['code'], message: string) =>
    openingProblem(new CodecError(code, message));

  it('Is what the codec said, reason first and advice second', () => {
    expect(said('locked', 'It is locked. Print it to a new PDF, then open that.')).toEqual([
      'It is locked.',
      'Print it to a new PDF, then open that.',
    ]);
    expect(
      said('tooLarge', 'It is too large to open. The limit is about 33.5 megapixels.'),
    ).toEqual(['It is too large to open.', 'The limit is about 33.5 megapixels.']);
    expect(said('unreadable', 'This PDF page takes too long to draw.')).toEqual([
      'That file could not be read.',
      'This PDF page takes too long to draw.',
    ]);
  });

  it('Always holds the reason and something to do', () => {
    for (const code of ['unsupported', 'tooLarge', 'locked', 'empty', 'unreadable'] as const) {
      const [message, recovery] = said(code, 'This is the reason.');
      expect(`${message} ${recovery}`).toContain('This is the reason.');
      expect(recovery).toMatch(/^[A-Z].*\.$/);
    }
    expect(openingProblem(new Error('x is undefined')).join(' ')).not.toContain('undefined');
  });
});

describe('Turning a page', () => {
  const setUp = () => {
    const store = createEditorStore(new PaintEngine(new Bitmap(10, 10)));
    const dialogs = new Dialogs();
    const calls: string[] = [];
    const files: Files = new Files({
      store,
      dialogs,
      land: () => true,
      keepWork: async () => {
        await Promise.resolve();
        calls.push('kept');
      },
      onReplaced: () => undefined,
      onNewDocument: () => undefined,
    });
    const source: PdfSource = {
      data: new Uint8Array(1),
      pageIndex: 0,
      pageCount: 2,
      pageSize: { width: 1, height: 1 },
      renderScale: 2,
    };
    files.show(
      { kind: 'pdf', canvas: new Bitmap(2, 2), source, missingPictures: 0 },
      'contract',
      source,
    );
    return { store, dialogs, files, calls };
  };

  it('Writes the copy of unsaved work before the next page is opened', async () => {
    const { files, calls } = setUp();
    vi.spyOn(codecs, 'openPdf').mockImplementation(() => {
      calls.push('opened');
      return Promise.reject(new CodecError('unreadable', 'This is damaged.'));
    });
    await files.goToPage(1);
    expect(calls).toEqual(['kept', 'opened']);
  });

  it('Says why a page does not open, and that the picture is still here', async () => {
    const { files, dialogs } = setUp();
    vi.spyOn(codecs, 'openPdf').mockRejectedValue(new CodecError('tooLarge', 'It is too heavy.'));
    await files.goToPage(1);
    expect(dialogs.getState().message).toMatchObject({
      text: 'That page could not be opened.',
      recovery: 'Your picture is still here. It is too heavy.',
    });
  });

  it('Keeps what is there now, not what an older copy in the making holds', async () => {
    const { store, dialogs, files } = setUp();
    const recovery = new Recovery({ store, dialogs, files, isBusy: () => false });
    const written: number[] = [];
    let finish: () => void = () => undefined;
    vi.spyOn(codecs, 'writeDocument').mockImplementation(async () => {
      written.push(store.revision);
      if (written.length === 1) await new Promise<void>((resolve) => (finish = resolve));
      return new Uint8Array(1);
    });
    store.noteChange(store.engine.canvas.bounds);
    const slow = recovery.keep();
    store.noteChange(store.engine.canvas.bounds);
    const now = recovery.keepNow();
    finish();
    await Promise.all([slow, now]);
    expect(written).toEqual([store.revision - 1, store.revision]);
  });
});
