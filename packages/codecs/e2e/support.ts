import type { APIRequestContext, Page } from '@playwright/test';
import { test as base, expect } from '@playwright/test';
import { fixture } from '../test/patterns.ts';
import type { Harness } from './harness/main.ts';

declare global {
  interface Window {
    harness: Harness;
  }
}

export { expect };

export const b64 = (data: Uint8Array): string => Buffer.from(data).toString('base64');
export const file = (name: string): string => b64(fixture(name));

interface Seen {
  readonly server: 'own' | 'foreign';
  readonly method: string;
  readonly path: string;
  readonly known: boolean;
}
export const seen = async (request: APIRequestContext): Promise<Seen[]> =>
  (await (await request.get('/__requests')).json()) as Seen[];

/** Every test runs on a fresh page and ends with a look at what was asked for. */
export const test = base.extend<{ codecs: Page }>({
  codecs: async ({ page, request }, use) => {
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(String(error)));
    page.on('console', (message) => {
      if (/content.security.policy/i.test(message.text())) problems.push(message.text());
    });
    await request.delete('/__requests');
    await page.goto('/');
    await page.waitForFunction(() => document.title === 'Ready');
    await use(page);
    expect(problems).toEqual([]);
    // Our own origin, a plain GET, a file of the build. Nothing else, ever.
    const strays = (await seen(request)).filter(
      ({ server, method, known }) => server !== 'own' || method !== 'GET' || !known,
    );
    expect(strays).toEqual([]);
  },
});
