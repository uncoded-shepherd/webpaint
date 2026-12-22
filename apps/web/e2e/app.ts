import type { Locator, Page } from '@playwright/test';
import { expect } from './fixtures.ts';

type Straight = readonly [number, number, number, number];
export const BLACK: Straight = [0, 0, 0, 255];
export const WHITE: Straight = [255, 255, 255, 255];
export const RED: Straight = [255, 0, 0, 255];

export interface At {
  readonly x: number;
  readonly y: number;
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

  /** Where the middle of a canvas pixel is in the window. */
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
  async zoom(): Promise<number> {
    await this.frame();
    return Number(await this.canvas.getAttribute('data-zoom'));
  }
}
