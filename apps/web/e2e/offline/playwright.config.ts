import { defineConfig, devices } from '@playwright/test';

// The offline tests start and stop servers of their own, with production builds
// in them. Make those first:
//
//   node apps/web/e2e/offline/prepare.mjs && apps/web/e2e/offline/compile.sh
export default defineConfig({
  testDir: '..',
  testMatch: 'offline.spec.ts',
  outputDir: '../../../../test-results/offline',
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  // Firefox takes some seconds for 200 small files, and many more on a busy machine.
  timeout: 180_000,
  expect: { timeout: 45_000 },
  reporter: process.env.CI ? 'github' : 'list',
  // The tests need every request to be the page's or the worker's own.
  use: { trace: 'off', actionTimeout: 15_000 },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    {
      name: 'firefox',
      use: {
        ...devices['Desktop Firefox'],
        launchOptions: {
          // It also shows a saved AVIF or WebP in a new tab, and then Playwright
          // announces no download.
          firefoxUserPrefs: { 'browser.download.viewableInternally.enabledTypes': '' },
        },
      },
    },
  ],
});
