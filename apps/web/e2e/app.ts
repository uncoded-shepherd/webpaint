import { readFile } from 'node:fs/promises';
import type { Locator, Page, Request } from '@playwright/test';
import { APP_NAME } from '../src/brand.ts';
import { expect } from './fixtures.ts';

type Straight = readonly [number, number, number, number];
export const BLACK: Straight = [0, 0, 0, 255];
export const WHITE: Straight = [255, 255, 255, 255];
export const RED: Straight = [255, 0, 0, 255];

export interface At {
  readonly x: number;
  readonly y: number;
}
/** The kinds of file, and what the Save dialog calls them. */
export const KINDS = {
  PNG: 'Picture (PNG)',
  JPEG: 'Photo (JPEG)',
  PDF: 'PDF',
  project: `${APP_NAME} project`,
  WebP: 'WebP',
  AVIF: 'AVIF',
  GIF: 'GIF',
  TIFF: 'TIFF',
  BMP: 'BMP',
  ICO: 'ICO',
} as const;
export type Kind = keyof typeof KINDS;

export async function pickKind(dialog: Locator, kind: Kind): Promise<void> {
  const more = dialog.getByRole('button', { name: 'More kinds' });
  const isRare = !['PNG', 'JPEG', 'PDF', 'project'].includes(kind);
  if (isRare && (await more.getAttribute('aria-expanded')) === 'false') await more.click();
  await dialog.getByRole('radio', { name: KINDS[kind], exact: true }).click();
}

export type Modifier = 'Shift' | 'Alt' | 'Control' | 'ControlOrMeta';

/** The open app: real input in, pixels of the artwork and of the screen out. */
export class AppPage {
  readonly canvas: Locator;
  constructor(readonly page: Page) {
    this.canvas = page.locator('.canvas');
  }

  async open(): Promise<void> {
    await this.page.goto('/');
    await this.page.waitForFunction(() => window.__webpaintTest !== undefined);
    // Drawn once, so that zoom and place are settled.
    await expect(this.page.getByTestId('zoom')).not.toBeEmpty();
  }

  pixel(x: number, y: number): Promise<Straight | null> {
    return this.page.evaluate(([px, py]) => window.__webpaintTest!.pixelAt(px, py), [
      x,
      y,
    ] as const);
  }
  size(): Promise<{ width: number; height: number }> {
    return this.page.evaluate(() => window.__webpaintTest!.size());
  }
  undoDepth(): Promise<number> {
    return this.page.evaluate(() => window.__webpaintTest!.undoDepth());
  }

  /**
   * Where the middle of a canvas pixel is in the window. Safari and Firefox tell a
   * page only the whole pixel a pointer is in, so below 100% the pixel that is hit
   * can be the one before: press ControlOrMeta+0 first where one pixel matters.
   */
  async where({ x, y }: At): Promise<At> {
    await this.frame();
    return this.page.evaluate(
      ([px, py]) => {
        const sheet = document.querySelector('.sheet')!.getBoundingClientRect();
        const { width, height } = window.__webpaintTest!.size();
        return {
          x: sheet.left + ((px + 0.5) * sheet.width) / width,
          y: sheet.top + ((py + 0.5) * sheet.height) / height,
        };
      },
      [x, y] as const,
    );
  }

  /** What is on the screen at the middle of a canvas pixel, without the overlay. */
  async shown(at: At): Promise<readonly number[]> {
    const place = await this.where(at);
    return this.page.evaluate(async ({ x, y }) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const layer = document.querySelector<HTMLCanvasElement>('.layer.picture')!;
      const box = layer.getBoundingClientRect();
      const dpr = window.devicePixelRatio;
      const { data } = layer
        .getContext('2d')!
        .getImageData(Math.floor((x - box.left) * dpr), Math.floor((y - box.top) * dpr), 1, 1);
      return [...data];
    }, place);
  }

  /** What the last input changed is on the screen. */
  async frame(): Promise<void> {
    await this.page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
  }

  async move(at: At): Promise<void> {
    const { x, y } = await this.where(at);
    await this.page.mouse.move(x, y);
  }
  async click(at: At, button: 'left' | 'right' = 'left', modifier?: Modifier): Promise<void> {
    await this.drag([at], button, modifier);
  }
  async drag(
    points: readonly At[],
    button: 'left' | 'right' | 'middle' = 'left',
    modifier?: Modifier,
  ): Promise<void> {
    const { mouse, keyboard } = this.page;
    await this.move(points[0]!);
    if (modifier) await keyboard.down(modifier);
    await mouse.down({ button });
    for (const at of points.slice(1)) await this.move(at);
    await mouse.up({ button });
    if (modifier) await keyboard.up(modifier);
  }

  async press(key: string): Promise<void> {
    await this.page.keyboard.press(key);
  }
  /** Through the menu bar, by the names on the screen. */
  async menu(...names: readonly string[]): Promise<void> {
    const [title, ...items] = names;
    await this.page.getByRole('menuitem', { name: title!, exact: true }).click();
    let menu = this.page.getByRole('menu', { name: title!, exact: true });
    for (const [i, name] of items.entries()) {
      await menu.getByText(name, { exact: true }).click();
      if (i < items.length - 1) menu = this.page.getByRole('menu', { name, exact: true });
    }
  }

  /** From the menu, as the dialog starts out. With unsaved work the app asks first. */
  async newPicture(isClear?: boolean): Promise<void> {
    await this.menu('File', 'New…');
    const dialog = this.page.getByRole('dialog', { name: 'New picture' });
    if (isClear !== undefined) await dialog.getByRole('checkbox').setChecked(isClear);
    await dialog.getByRole('button', { name: 'Create' }).click();
  }

  /** Through the picker. With unsaved work the app asks first, and `answer` is the button. */
  async openFile(
    file: { name: string; mimeType: string; buffer: Buffer },
    answer?: string,
  ): Promise<void> {
    const chooser = this.page.waitForEvent('filechooser');
    await this.press('ControlOrMeta+o');
    await (await chooser).setFiles(file);
    if (answer) await this.page.getByRole('dialog').getByRole('button', { name: answer }).click();
  }

  /**
   * What `action` downloads. A save must not talk to anything: only the app's own
   * parts may load, and the file is never among what the page sends.
   */
  async download(action: () => Promise<void>): Promise<{ name: string; bytes: Buffer }> {
    const sent: string[] = [];
    const note = (request: Request): void => {
      const { protocol, pathname } = new URL(request.url());
      const isOwnPart = request.method() === 'GET' && pathname.startsWith('/assets/');
      if (protocol !== 'blob:' && !isOwnPart) sent.push(`${request.method()} ${request.url()}`);
    };
    const context = this.page.context();
    context.on('request', note);
    const started = this.page.waitForEvent('download');
    await action();
    const download = await started;
    const bytes = await readFile(await download.path());
    context.off('request', note);
    expect(sent, 'saving sent a request').toEqual([]);
    expect(download.url(), 'made in the page').toMatch(/^blob:/);
    return { name: download.suggestedFilename(), bytes };
  }

  /** Through the Save dialog, by the names on the screen. Without a kind, as it opens. */
  save(kind?: Kind, scale?: string): Promise<{ name: string; bytes: Buffer }> {
    return this.download(async () => {
      await this.press(scale ? 'ControlOrMeta+Shift+e' : 'ControlOrMeta+s');
      const dialog = this.page.getByRole('dialog', { name: 'Save' });
      if (kind) await pickKind(dialog, kind);
      if (scale) await dialog.getByRole('radio', { name: scale, exact: true }).click();
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    });
  }

  async zoom(): Promise<number> {
    await this.frame();
    return Number(await this.canvas.getAttribute('data-zoom'));
  }
}
