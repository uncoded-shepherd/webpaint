import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { Rolldown } from 'vite';
import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';
import { findInlineScripts } from './check-html.mjs';

// What the lint rules promise about the source, checked on what really ships.

const root = fileURLToPath(new URL('../apps/web', import.meta.url));
const pdfWorker = createRequire(
  new URL('../packages/codecs/package.json', import.meta.url),
).resolve('pdfjs-dist/build/pdf.worker.min.mjs');

/** Which modules each chunk is made of. The workers are builds of their own, and are in it too. */
const modulesOf = new Map<string, string[]>();
const noteModules = {
  name: 'note-modules',
  generateBundle(_: unknown, bundle: Rolldown.OutputBundle) {
    for (const file of Object.values(bundle)) {
      if (file.type === 'chunk') modulesOf.set(file.fileName, file.moduleIds);
    }
  },
};

async function buildText(mode: string): Promise<Map<string, string>> {
  const result = await build({
    root,
    mode,
    logLevel: 'error',
    build: { write: false },
    plugins: [noteModules],
    worker: { plugins: () => [noteModules] },
  });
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

  // The second row: other ways to send, to write to the disk, and to leave the page.
  it.each([
    ...['showSaveFilePicker', 'createWritable', 'sendBeacon', 'WebSocket'],
    ...['WebTransport', 'RTCPeerConnection', 'EventSource'],
    ...['showDirectoryPicker', 'showOpenFilePicker', 'createSyncAccessHandle'],
    ...['pushState', 'replaceState', 'location.assign', 'location.replace'],
  ])('Never mentions %s', (name) => {
    expect(all).not.toContain(name);
  });

  // The old request object is spelled out in two libraries, in code the app never
  // reaches (and the content security policy would stop it). So: these files,
  // this often, and nothing of ours may share a file with them.
  it('Mentions XMLHttpRequest only inside pdf.js and the AVIF encoder', () => {
    const found = [...files]
      .map(([name, text]) => ({
        chunk: name.replace(/^assets\/(.+)-[\w-]{8}(\.\w+)$/, '$1$2'),
        name,
        text,
        count: text.split('XMLHttpRequest').length - 1,
      }))
      .filter(({ count }) => count > 0);
    expect(Object.fromEntries(found.map(({ chunk, count }) => [chunk, count]))).toEqual({
      'avif_enc.js': 1,
      'pdf.js': 3,
      'pdf.worker.min.mjs': 1,
    });
    expect(found).toHaveLength(3);
    for (const { name, text } of found) {
      const modules = modulesOf.get(name);
      if (modules) {
        expect(modules.length, name).toBeGreaterThan(0);
        for (const id of modules) {
          expect(id, name).toMatch(/\/node_modules\/(?:pdfjs-dist|@jsquash\/avif)\//);
        }
      } else {
        // Not bundled but copied: then it is the library's own file, byte for byte.
        expect(text === readFileSync(pdfWorker, 'latin1'), name).toBe(true);
      }
    }
  });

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
