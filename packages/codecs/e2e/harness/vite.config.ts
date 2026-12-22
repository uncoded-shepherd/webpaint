import { defineConfig } from 'vite';

// The build options that matter are the app's own (apps/web/vite.config.ts).
export default defineConfig({
  root: import.meta.dirname,
  base: './',
  build: {
    outDir: '../dist-test',
    emptyOutDir: true,
    target: 'es2023',
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    chunkSizeWarningLimit: 5000,
  },
  worker: { format: 'es' },
});
