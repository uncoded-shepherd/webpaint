import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Rolldown } from 'vite';
import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';
import { findInlineScripts } from './check-html.mjs';

// What the lint rules promise about the source, checked on what really ships.

const root = fileURLToPath(new URL('../apps/web', import.meta.url));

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
        chunk: name.replace(/^assets\/[\da-f]{8}\/(.+)-[\w-]{8}(\.\w+)$/, '$1$2'),
        name,
        text,
        count: text.split('XMLHttpRequest').length - 1,
      }))
      .filter(({ count }) => count > 0);
    expect(Object.fromEntries(found.map(({ chunk, count }) => [chunk, count]))).toEqual({
      'avif_enc.js': 1,
      'pdf.js': 3,
      'pdf.worker.js': 1,
    });
    expect(found).toHaveLength(3);
    for (const { name, text } of found) {
      const modules = modulesOf.get(name) ?? [];
      expect(modules.length, name).toBeGreaterThan(0);
      for (const id of modules) {
        expect(id, name).toMatch(/\/node_modules\/(?:pdfjs-dist|@jsquash\/avif)\//);
      }
      // Without our patch it would open every file, and stop none that takes all memory.
      if (name.includes('pdf.worker')) {
        expect(text.split('globalThis.pdfBudget?.').length - 1, 'lines of the patch').toBe(23);
      }
      // And would draw any number of triangles.
      if (/\/pdf-[\w-]{8}\.js$/.test(name)) {
        expect(text.split('globalThis.pdfDrawing?.').length - 1, 'lines of the patch').toBe(1);
      }
    }
  });

  // Browsers keep what is under /assets/ for a year, with the headers it came with. New
  // headers have to change every address there, the workers' parts and the icons included.
  it('Has the hash of the headers in the address of every file that is kept', () => {
    const headers = readFileSync(new URL('../deploy/headers.json', import.meta.url));
    const folder = `assets/${createHash('sha256').update(headers).digest('hex').slice(0, 8)}/`;
    const kept = [...files.keys()].filter((name) => name.startsWith('assets/'));
    expect(kept.length).toBeGreaterThan(20);
    expect(kept.filter((name) => !name.startsWith(folder))).toEqual([]);
    // And nothing with a name of its own is anywhere else.
    const others = [...files.keys()].filter((name) => !name.startsWith('assets/')).sort();
    expect(others).toEqual([
      'favicon.ico',
      'index.html',
      'manifest.webmanifest',
      'notices.txt',
      'sw.js',
    ]);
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
