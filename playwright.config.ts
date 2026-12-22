import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'apps/web/e2e',
  // Runs on real servers, with apps/web/e2e/offline/playwright.config.ts.
  testIgnore: 'offline.spec.ts',
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: process.env.CI ? 2 : 1,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: 'http://127.0.0.1:4173', trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    {
      name: 'firefox',
      use: {
        ...devices['Desktop Firefox'],
        launchOptions: {
          // Firefox saves a WebP or an AVIF like any file, and then also shows it in
          // a new tab, whatever the page says. That tab is not ours to test, and
          // Playwright announces no download with it.
          firefoxUserPrefs: { 'browser.download.viewableInternally.enabledTypes': '' },
        },
      },
    },
  ],
  webServer: {
    // "test" mode is the only build that carries window.__webpaintTest.
    command:
      'pnpm --filter @app/web exec vite build --mode test --outDir dist-test && pnpm --filter @app/web exec vite preview --outDir dist-test --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
  },
});
