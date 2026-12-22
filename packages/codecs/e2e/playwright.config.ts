import { defineConfig, devices } from '@playwright/test';

// The package on its own in real browsers, before any app exists around it:
//   pnpm exec playwright test --config packages/codecs/e2e/playwright.config.ts
export default defineConfig({
  testDir: '.',
  outputDir: '../../../test-results/codecs',
  forbidOnly: Boolean(process.env['CI']),
  retries: 0,
  workers: 1,
  timeout: 120_000,
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:4183' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
  ],
  webServer: {
    command:
      'pnpm exec vite build --config packages/codecs/e2e/harness/vite.config.ts && node packages/codecs/e2e/serve.mjs',
    cwd: '../../..',
    url: 'http://127.0.0.1:4183',
    timeout: 180_000,
    reuseExistingServer: false,
  },
});
