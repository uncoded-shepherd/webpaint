import { fileURLToPath } from 'node:url';
import type { Rolldown } from 'vite';
import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';
import { findInlineScripts } from './check-html.mjs';

// What the lint rules promise about the source, checked on what really ships.

const root = fileURLToPath(new URL('../apps/web', import.meta.url));

async function buildText(mode: string): Promise<Map<string, string>> {
  const result = await build({ root, mode, logLevel: 'error', build: { write: false } });
  const outputs = (Array.isArray(result) ? result : [result]) as Rolldown.RolldownOutput[];
  const files = new Map<string, string>();
  for (const file of outputs.flatMap(({ output }) => output)) {
    const content = file.type === 'chunk' ? file.code : file.source;
    files.set(
      file.fileName,
      typeof content === 'string' ? content : Buffer.from(content).toString('latin1'),
    );
  }
  return files;
}

describe('The production build', () => {
  let files: Map<string, string>;
  let all: string;
  beforeAll(async () => {
    // Vitest sets NODE_ENV to "test", and React would ship its development half.
    process.env.NODE_ENV = 'production';
    files = await buildText('production');
    all = [...files.values()].join('\n');
  });

  it('Has a page and a script', () => {
    expect([...files.keys()]).toContain('index.html');
    expect([...files.keys()].some((name) => name.endsWith('.js'))).toBe(true);
  });

  it('Does not carry the test hook', () => {
    expect(all).not.toContain('__webpaintTest');
  });

  it.each(['showSaveFilePicker', 'createWritable', 'sendBeacon', 'XMLHttpRequest', 'WebSocket'])(
    'Never mentions %s',
    (name) => {
      expect(all).not.toContain(name);
    },
  );

  it('Has no inline script and loads nothing from another origin', () => {
    for (const [name, text] of files) {
      if (name.endsWith('.html')) expect(findInlineScripts(text), name).toEqual([]);
    }
  });

  it('Refers to its files relatively, so it runs at any path', () => {
    expect(files.get('index.html')).not.toMatch(/(?:src|href)="\//);
  });
});

it('The test build does carry the hook, or the check above proves nothing', async () => {
  const files = await buildText('test');
  expect([...files.values()].join('\n')).toContain('__webpaintTest');
});
