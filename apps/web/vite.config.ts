import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { APP_NAME } from './src/brand.ts';
import { offline } from './src/pwa/build/plugin.ts';

const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8')) as {
  version: string;
};

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
  // Relative URLs, so the same build works at any path on any static host.
  base: './',
  plugins: [
    react(),
    {
      name: 'app-name',
      transformIndexHtml: (html) => html.replaceAll('%APP_NAME%', APP_NAME),
    },
    offline(),
  ],
  build: {
    target: 'es2023',
    // Inlined assets become data: URLs, which the strict CSP would have to allow.
    assetsInlineLimit: 0,
    // The preload polyfill fetches; the app makes no network calls of its own.
    modulePreload: { polyfill: false },
  },
  worker: { format: 'es' },
});
