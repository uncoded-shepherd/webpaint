import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { findInlineScripts } from './check-html.mjs';

// The hard rules are only worth having if they bite. Each one gets a planted
// violation here, linted as if it were in the file named.

const eslint = new ESLint();

async function problems(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).map(({ ruleId, message }) => `${ruleId ?? 'parse'}: ${message}`);
}

const APP = 'apps/web/src/planted.ts';
const ENGINE = 'packages/engine/src/planted.ts';
const CODECS = 'packages/codecs/src/planted.ts';

describe('No network from the app, and no writes to the file system', () => {
  const plants = [
    "void fetch('/x');",
    "void window.fetch('/x');",
    "void globalThis['fetch']('/x');",
    'const { fetch: get } = window; void get;',
    'new XMLHttpRequest();',
    "new WebSocket('wss://x');",
    "new WebTransport('https://x');",
    "new EventSource('/x');",
    'new RTCPeerConnection();',
    "navigator.sendBeacon('/x');",
    "importScripts('/x');",
    'void window.showSaveFilePicker();',
    'void window.showDirectoryPicker();',
    'export const save = (h: { createWritable(): void }) => { h.createWritable(); };',
    'export const save = (h: { createSyncAccessHandle(): void }) => h.createSyncAccessHandle();',
    'export type Sink = FileSystemWritableFileStream;',
    'const name = `fetch`; export { name };',
  ];
  for (const file of [APP, ENGINE, CODECS]) {
    it.each(plants)(`${file}: %s`, async (code) => {
      expect((await problems(file, code)).join('\n')).toContain('hard rule');
    });
  }

  it('An inline exception does not switch the rule off', async () => {
    const found = await problems(APP, "/* eslint-disable */\nvoid fetch('/x');");
    expect(found.join('\n')).toContain('no network calls');
  });
});

describe('No inline scripts', () => {
  it.each([
    'export const a = <script>1</script>;',
    'export const a = <p dangerouslySetInnerHTML={{ __html: "x" }} />;',
  ])('In a component: %s', async (code) => {
    const found = await problems('apps/web/src/planted.tsx', code);
    expect(found.join('\n')).toMatch(/inline scripts/);
  });

  it.each([
    '<script>1</script>',
    '<script type="module">1</script>',
    '<script src="a.js">1</script>',
    '<body onload="go()">',
    '<a href="javascript:go()">x</a>',
    '<script src="https://example.com/a.js"></script>',
    '<link rel="stylesheet" href="//example.com/a.css">',
    '<img src="https://example.com/a.png">',
  ])('In a page: %s', (html) => {
    expect(findInlineScripts(html)).not.toEqual([]);
  });

  it('A page that loads its own files is fine', () => {
    const html = '<link rel="icon" href="./a.svg"><script type="module" src="/src/a.ts"></script>';
    expect(findInlineScripts(html)).toEqual([]);
  });
});

describe('The engine is pure', () => {
  it.each([
    'export const w = window.innerWidth;',
    'export const c = document.title;',
    'export const n = navigator.userAgent;',
    'export const c = new OffscreenCanvas(1, 1);',
    'export const i = new ImageData(1, 1);',
    'setTimeout(() => undefined, 1);',
    'export const t = performance.now();',
    'export const e = process.env;',
    'export const g = globalThis;',
  ])('No DOM, timer or platform: %s', async (code) => {
    expect((await problems(ENGINE, code)).join('\n')).toContain('The engine is pure');
  });

  it.each([
    "import React from 'react'; export { React };",
    "import fs from 'node:fs'; export { fs };",
    "import { encode } from '@app/codecs'; export { encode };",
    "import { a } from '../../codecs/src/index.ts'; export { a };",
    "import { a } from '../../../apps/web/src/brand.ts'; export { a };",
  ])('Imports nothing outside itself: %s', async (code) => {
    expect((await problems(ENGINE, code)).join('\n')).toContain('no-restricted-imports');
  });
});

describe('Arrows run from the app to the codecs to the engine', () => {
  it.each([
    [CODECS, "import { APP_NAME } from '../../../apps/web/src/brand.ts'; export { APP_NAME };"],
    [CODECS, "import { a } from '../../engine/src/pixels/raster.ts'; export { a };"],
    [CODECS, "import { a } from '@app/web'; export { a };"],
    [CODECS, "import React from 'react'; export { React };"],
    [APP, "import { a } from '@app/engine/src/pixels/raster.ts'; export { a };"],
    [APP, "import { a } from '../../../packages/engine/src/index.ts'; export { a };"],
  ])('%s: %s', async (file, code) => {
    expect((await problems(file, code)).join('\n')).toContain('no-restricted-imports');
  });
});

describe('Code that keeps the rules passes', () => {
  it.each([
    [ENGINE, "import { point } from './pixels/geometry.ts';\nexport const origin = point(0, 0);\n"],
    [CODECS, "import { Bitmap } from '@app/engine';\nexport const dot = new Bitmap(1, 1);\n"],
    [
      APP,
      "import { Bitmap } from '@app/engine';\nimport { APP_NAME } from './brand.ts';\nexport const a = [new Bitmap(1, 1), APP_NAME];\n",
    ],
  ])('%s', async (file, code) => {
    expect(await problems(file, code)).toEqual([]);
  });
});
