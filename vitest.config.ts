import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

const WEB_VERSION = (
  JSON.parse(readFileSync(new URL('apps/web/package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'engine',
          environment: 'node',
          include: ['packages/engine/test/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'codecs',
          environment: 'node',
          include: ['packages/codecs/test/**/*.test.ts'],
        },
      },
      {
        define: { __APP_VERSION__: JSON.stringify(WEB_VERSION) },
        test: {
          name: 'web',
          environment: 'jsdom',
          include: ['apps/web/test/**/*.test.{ts,tsx}'],
        },
      },
      {
        test: {
          name: 'rules',
          environment: 'node',
          include: ['scripts/**/*.test.ts'],
          testTimeout: 60_000,
        },
      },
    ],
  },
});
