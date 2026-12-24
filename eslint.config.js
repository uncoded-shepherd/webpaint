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

// The content security policy cannot stop the page from going somewhere, and an
// address is a way out for whatever is put into it. So the page never leaves, never
// opens a window and never writes its own address. `location.reload()` carries
// nothing and stays allowed; a link may only point at a blob made on the spot (the
// download) or, in markup, at a file of the app. The one way out is SOURCE_CODE, a link a
// person clicks: that name always stands for the plain address of a repository.
const NAVIGATION =
  'The page goes nowhere else and puts nothing into an address (AGENTS.md, hard rule).';
const navigation = [
  "MemberExpression[object.name='location'][property.name!='reload']",
  "MemberExpression[property.name='location']",
  "MemberExpression[property.value='location']",
  "AssignmentExpression[left.name='location']",
  "VariableDeclarator[init.name='location']",
  "Property[key.name='location']",
  "MemberExpression[object.name=/^(window|globalThis|self|top|parent)$/][property.name='open']",
  "MemberExpression[object.name=/^(window|globalThis|self|top|parent)$/][property.value='open']",
  'Identifier[name=/^(pushState|replaceState)$/]',
  'Literal[value=/^(pushState|replaceState)$/]',
  "AssignmentExpression[left.property.name='href']:not([right.callee.property.name='createObjectURL'])",
  "AssignmentExpression[left.property.value='href']",
  "CallExpression[callee.property.name='setAttribute'][arguments.0.value=/^(href|action|formaction|ping)$/i]",
  "JSXAttribute[name.name='href']:not([value.value=/^\\.\\//]):not([value.expression.name='SOURCE_CODE'])",
  "VariableDeclarator[id.name='SOURCE_CODE']:not([init.value=/^https:\\u002F\\u002Fgithub\\.com\\u002F[\\w-]+\\u002F[\\w-]+$/])",
  "ImportSpecifier[local.name='SOURCE_CODE']:not([imported.name='SOURCE_CODE'])",
  "ImportDefaultSpecifier[local.name='SOURCE_CODE']",
  ":function > Identifier.params[name='SOURCE_CODE']",
  "Property[value.name='SOURCE_CODE']",
  "Property[value.left.name='SOURCE_CODE']",
  'JSXAttribute[name.name=/^(action|formAction|ping)$/]',
].map((selector) => ({ selector, message: NAVIGATION }));
// By scope and not by name: a function of our own may well be called `open`.
const navigationGlobals = ['open', 'history'].map((name) => ({ name, message: NAVIGATION }));

// One selector per name, so window.fetch, globalThis['fetch'], a destructured
// alias and a bare call are all the same offence.
const syntaxWithout = (allowed) => [
  ...navigation,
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
    rules: {
      'no-restricted-syntax': ['error', ...bannedSyntax],
      'no-restricted-globals': ['error', ...navigationGlobals],
    },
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
      'no-restricted-globals': ['error', ...engineGlobals, ...navigationGlobals],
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
    ignores: ['apps/web/e2e/**'],
    rules: {
      'no-restricted-imports': boundary(
        '^@app/(engine|codecs)/|packages/',
        'Import a package by its public name only.',
      ),
    },
  },
  {
    // The app's tests make and read their PDFs with the codecs' pdf-lib, through the
    // one file of the codecs' tests that is there for it.
    files: ['apps/web/e2e/**'],
    rules: {
      'no-restricted-imports': boundary(
        '^@app/(engine|codecs)/|packages/(?!codecs/e2e/pdfPages\\.ts$)',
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
