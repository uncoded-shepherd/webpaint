import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

// The hard rules of AGENTS.md, as lint. scripts/rules.test.ts plants a
// violation of each one and checks that it is caught.
const NETWORK = 'The app makes no network calls (AGENTS.md, hard rule).';
const SAVE = 'Every save is a browser download (AGENTS.md, hard rule).';
const banned = [
  ['fetch', NETWORK],
  ['XMLHttpRequest', NETWORK],
  ['WebSocket', NETWORK],
  ['WebTransport', NETWORK],
  ['EventSource', NETWORK],
  ['RTCPeerConnection', NETWORK],
  ['sendBeacon', NETWORK],
  ['importScripts', NETWORK],
  ['showSaveFilePicker', SAVE],
  ['showDirectoryPicker', SAVE],
  ['createWritable', SAVE],
  ['createSyncAccessHandle', SAVE],
  ['FileSystemWritableFileStream', SAVE],
];

// One selector per name, so window.fetch, globalThis['fetch'], a destructured
// alias and a bare call are all the same offence.
const syntaxWithout = (allowed) => [
  ...banned
    .filter(([name]) => name !== allowed)
    .flatMap(([name, message]) => [
      { selector: `Identifier[name='${name}']`, message },
      { selector: `Literal[value='${name}']`, message },
      { selector: `TemplateElement[value.cooked='${name}']`, message },
    ]),
  {
    selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
    message: 'No injected HTML: the page allows no inline scripts.',
  },
  {
    selector: "JSXOpeningElement[name.name='script']",
    message: 'No inline scripts (AGENTS.md, hard rule).',
  },
];
const bannedSyntax = syntaxWithout(null);

const engineGlobals = [
  'window',
  'document',
  'navigator',
  'self',
  'globalThis',
  'location',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'caches',
  'Image',
  'ImageData',
  'HTMLElement',
  'HTMLCanvasElement',
  'OffscreenCanvas',
  'Path2D',
  'DOMMatrix',
  'Blob',
  'File',
  'FileReader',
  'URL',
  'Worker',
  'postMessage',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'setTimeout',
  'setInterval',
  'queueMicrotask',
  'performance',
  'process',
  'Buffer',
  'require',
].map((name) => ({ name, message: 'The engine is pure: no DOM, no timers, no platform.' }));

/** Imports a folder may not make. Arrows run web -> codecs -> engine only. */
const boundary = (patterns, message) => ['error', { patterns: [{ regex: patterns, message }] }];

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/dist-test/**',
      'reference/**',
      'server/**',
      'deploy/**',
      'test-results/**',
      'playwright-report/**',
    ],
  },
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    rules: {
      eqeqeq: 'error',
      'no-console': 'error',
      // Pixel loops index arrays whose bounds the loop already proves.
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    files: ['apps/**/*.{ts,tsx,js,mjs}', 'packages/**/*.{ts,tsx,js,mjs}'],
    // An inline "eslint-disable" would be an exception, and there are none.
    linterOptions: { noInlineConfig: true },
    rules: { 'no-restricted-syntax': ['error', ...bannedSyntax] },
  },
  {
    // One of two exceptions. pdf.js asks for the font and table files it ships with
    // through a method it calls "fetch"; this file maps a closed list of names to
    // our own bundled files and can reach nothing else.
    files: ['packages/codecs/src/pdfAssets.ts'],
    rules: { 'no-restricted-syntax': ['error', ...syntaxWithout('fetch')] },
  },
  {
    // The other exception. When a file is not in its cache, the service worker
    // hands the browser's own request on, unchanged, and only to our own origin.
    files: ['apps/web/src/pwa/sw.ts'],
    rules: { 'no-restricted-syntax': ['error', ...syntaxWithout('fetch')] },
  },
  {
    files: ['packages/engine/src/**'],
    rules: {
      'no-restricted-globals': ['error', ...engineGlobals],
      'no-restricted-imports': boundary(
        '^(?!\\.{1,2}/)|(^|/)(codecs|apps|web)(/|$)|\\.\\./\\.\\./\\.\\./',
        'The engine imports nothing outside itself.',
      ),
    },
  },
  {
    files: ['packages/codecs/src/**'],
    rules: {
      'no-restricted-imports': boundary(
        '^@app/(?!engine$)|(^|/)(apps|web)/|\\.\\./\\.\\./|^react',
        'codecs may import @app/engine and its own files only.',
      ),
    },
  },
  {
    files: ['apps/web/src/**'],
    ...reactHooks.configs.flat['recommended-latest'],
  },
  {
    files: ['apps/web/**'],
    rules: {
      'no-restricted-imports': boundary(
        '^@app/(engine|codecs)/|packages/',
        'Import a package by its public name only.',
      ),
    },
  },
  {
    files: ['**/*.{js,mjs}', 'scripts/**'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly', URL: 'readonly' } },
    rules: { 'no-console': 'off' },
  },
);
