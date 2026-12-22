import type { Plugin } from 'vite';
import { defineConfig, mergeConfig } from 'vite';
import base from '../../vite.config.ts';

/** A later version: the page says so, and the AVIF encoder's file has a new name. */
const next = (): Plugin => ({
  name: 'next-version',
  transform(code, id) {
    if (id.endsWith('/src/main.tsx'))
      return `${code}\ndocument.documentElement.dataset.next = '1';`;
    if (id.endsWith('/codecs/src/avif.ts')) return `${code}\nglobalThis.nextVersion = 1;`;
    return null;
  },
});

export default mergeConfig(
  base,
  defineConfig({ plugins: [next()], worker: { format: 'es', plugins: () => [next()] } }),
);
