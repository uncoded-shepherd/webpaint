import { test as base, expect, type Request } from '@playwright/test';
import { SOURCE_CODE } from '../src/brand.ts';
import { AppPage } from './app.ts';

/** The first request of a tab that a click has just opened: it has no page yet to ask for. */
function isOfNewTab(request: Request): boolean {
  if (!request.isNavigationRequest()) return false;
  try {
    request.frame();
    return false;
  } catch {
    return true;
  }
}

/**
 * Import `test` from here, never from @playwright/test. Every test then also
 * proves that the page asked for nothing but its own files and broke nothing.
 */
export const test = base.extend<{ hardRules: undefined; app: AppPage }>({
  hardRules: [
    async ({ context, baseURL }, use) => {
      const problems: string[] = [];
      const own = new URL(baseURL ?? '').origin;
      context.on('request', (request) => {
        const url = new URL(request.url());
        if (request.url() === SOURCE_CODE && isOfNewTab(request)) return;
        // Made by the page out of its own memory: no request leaves the browser.
        if (url.protocol === 'blob:') return;
        if (url.origin !== own || request.method() !== 'GET') {
          problems.push(`request: ${request.method()} ${request.url()}`);
        }
        // No file of the app has a question in its address. A request that has one
        // carries something out, into the log of our own server if nowhere else.
        if (url.search !== '') problems.push(`query: ${request.method()} ${request.url()}`);
      });
      context.on('response', (response) => {
        if (response.status() >= 400) problems.push(`${response.status()}: ${response.url()}`);
        // The preview server answers for a file it does not have with the page itself.
        const { pathname } = new URL(response.url());
        const isPage = response.headers()['content-type']?.startsWith('text/html') ?? false;
        if (isPage && pathname !== '/' && pathname !== '/index.html') {
          problems.push(`not part of the app: ${response.url()}`);
        }
      });
      context.on('weberror', (error) => problems.push(`error: ${error.error().message}`));
      context.on('console', (message) => {
        if (message.type() === 'error') problems.push(`console: ${message.text()}`);
      });
      await use(undefined);
      expect(problems, 'the page broke a hard rule or logged an error').toEqual([]);
    },
    { auto: true },
  ],
  /** The app, open. */
  app: async ({ page }, use) => {
    const app = new AppPage(page);
    await app.open();
    await use(app);
  },
});

export { expect };
