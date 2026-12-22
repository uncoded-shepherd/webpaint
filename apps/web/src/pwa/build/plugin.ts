import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { HtmlTagDescriptor, Plugin, Rolldown } from 'vite';
import { build } from 'vite';
import { APP_NAME, DOCUMENT_EXTENSION, DOCUMENT_MIME_TYPE, storageKey } from '../../brand.ts';
import type { BuildFile, BuildList } from '../protocol.ts';

// Makes the build installable and usable offline: the icons, the manifest, the
// tags in the page's head, and sw.js with the list of every other file in it.

/** Stands in the page until its build is known. */
const BUILD_ID = '%BUILD_ID%';
const THEME = { light: '#f7f7f9', dark: '#1f2024' } as const;

/**
 * Not needed to start or to draw, and most of the weight: AVIF, and the parts of
 * pdf.js. Whatever is not named here is fetched before offline use starts.
 */
const REST = /\.(?:wasm|bcmap|pfb|ttf|icc|txt)$|\/(?:avif|pdf)[^/]*\.m?js$/;

const ICONS = {
  tab: 'favicon.svg',
  tab16: 'favicon-16.png',
  tab32: 'favicon-32.png',
  tab48: 'favicon-48.png',
  tab96: 'favicon-96.png',
  small: 'icon-192.png',
  large: 'icon-512.png',
  maskable: 'icon-maskable-512.png',
  monochrome: 'icon-mono-512.png',
  apple: 'icon-apple-180.png',
} as const;
/** By this name at the top, where browsers look for it unasked. It holds 16, 32 and 48. */
const FAVICON = 'favicon.ico';
const NOTICES = new URL('../../../../../THIRD_PARTY_NOTICES.md', import.meta.url);
/** What every server sends with these files. The tests build with others. */
const HEADERS = new URL('../../../../../deploy/headers.json', import.meta.url);
type Icons = Record<keyof typeof ICONS, string>;

const PICTURES = {
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'image/gif': ['.gif'],
  'image/bmp': ['.bmp'],
  'image/tiff': ['.tif', '.tiff'],
  'image/avif': ['.avif'],
  'image/x-icon': ['.ico'],
  'application/pdf': ['.pdf'],
};

const manifest = (icons: Icons) => ({
  name: APP_NAME,
  short_name: APP_NAME,
  description: 'Draw, mark up screenshots and edit pictures. Everything stays on your computer.',
  lang: 'en-US',
  // Relative to the manifest, so the app may live in any folder.
  start_url: './',
  scope: './',
  display: 'standalone',
  background_color: THEME.light,
  theme_color: THEME.light,
  icons: [
    { src: icons.small, type: 'image/png', sizes: '192x192' },
    { src: icons.large, type: 'image/png', sizes: '512x512' },
    { src: icons.maskable, type: 'image/png', sizes: '512x512', purpose: 'maskable' },
    { src: icons.monochrome, type: 'image/png', sizes: '512x512', purpose: 'monochrome' },
  ],
  file_handlers: [
    { action: './', accept: { [DOCUMENT_MIME_TYPE]: [DOCUMENT_EXTENSION], ...PICTURES } },
  ],
  // A window of its own for each file, never one with unsaved work in it.
  launch_handler: { client_mode: 'navigate-new' },
});

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data);
const bytesOf = (file: Rolldown.OutputAsset | Rolldown.OutputChunk): Uint8Array =>
  Buffer.from(file.type === 'chunk' ? file.code : file.source);

/** One classic script: not every browser takes a module as a service worker. */
async function compile(entry: string, list: BuildList): Promise<string> {
  const result = (await build({
    configFile: false,
    logLevel: 'error',
    define: { __BUILD_LIST__: JSON.stringify(list) },
    build: {
      write: false,
      target: 'es2023',
      lib: {
        entry: fileURLToPath(new URL(`../${entry}`, import.meta.url)),
        formats: ['iife'],
        name: 'worker',
      },
    },
  })) as Rolldown.RolldownOutput[];
  return result[0]!.output[0].code;
}

/**
 * `isOn: false` (OFFLINE=off in the environment) builds the way out: sw.js then
 * removes the worker and the files that earlier visitors have.
 */
export function offline({
  isOn = process.env.OFFLINE !== 'off',
  headers = process.env.HEADERS_FILE ?? HEADERS,
} = {}): Plugin {
  const icons = {} as Icons;
  // Browsers keep these files for a year, with the headers they came with, and use them
  // without asking. So new headers have to give every file, the workers' code too, a new
  // address, or a person would go on with the old ones.
  const sentWith = sha256(readFileSync(headers)).digest('hex').slice(0, 8);
  const folder = `assets/${sentWith}`;
  const output = {
    entryFileNames: `${folder}/[name]-[hash].js`,
    chunkFileNames: `${folder}/[name]-[hash].js`,
    assetFileNames: `${folder}/[name]-[hash][extname]`,
  };
  return {
    name: 'offline',
    apply: 'build',
    enforce: 'post',

    config: () => ({
      build: { rolldownOptions: { output } },
      worker: { rolldownOptions: { output } },
    }),

    buildStart() {
      for (const [key, name] of Object.entries(ICONS)) {
        const source = readFileSync(new URL(`../icons/${name}`, import.meta.url));
        const hash = sha256(source).digest('hex').slice(0, 8);
        const fileName = `${folder}/${name.replace('.', `-${hash}.`)}`;
        icons[key as keyof Icons] = fileName;
        this.emitFile({ type: 'asset', fileName, source });
      }
      const favicon = readFileSync(new URL(`../icons/${FAVICON}`, import.meta.url));
      this.emitFile({ type: 'asset', fileName: FAVICON, source: favicon });
      // deploy/package-dist.mjs writes the same file. It is here to be in the list, or
      // the copy on this computer would come without its licenses.
      this.emitFile({ type: 'asset', fileName: 'notices.txt', source: readFileSync(NOTICES) });
      this.emitFile({
        type: 'asset',
        fileName: 'manifest.webmanifest',
        source: JSON.stringify(manifest(icons)),
      });
    },

    transformIndexHtml() {
      // At the end of the head: the page's encoding has to come first.
      const tag = (name: string) => (attrs: Record<string, string>) =>
        ({ tag: name, attrs, injectTo: 'head' }) satisfies HtmlTagDescriptor;
      const link = tag('link');
      const meta = tag('meta');
      return [
        link({ rel: 'manifest', href: './manifest.webmanifest' }),
        link({ rel: 'icon', href: `./${FAVICON}`, sizes: '16x16 32x32 48x48' }),
        ...([16, 32, 48, 96] as const).map((size) =>
          link({
            rel: 'icon',
            href: `./${icons[`tab${size}`]}`,
            type: 'image/png',
            sizes: `${size}x${size}`,
          }),
        ),
        link({ rel: 'icon', href: `./${icons.tab}`, type: 'image/svg+xml', sizes: 'any' }),
        link({ rel: 'apple-touch-icon', href: `./${icons.apple}` }),
        ...Object.entries(THEME).map(([scheme, content]) =>
          meta({ name: 'theme-color', content, media: `(prefers-color-scheme: ${scheme})` }),
        ),
        ...(isOn ? [meta({ name: 'build', content: BUILD_ID })] : []),
      ];
    },

    generateBundle: {
      order: 'post',
      async handler(_, bundle) {
        const page = bundle['index.html'];
        if (page?.type !== 'asset') throw new Error('The page is not in the build yet.');

        const prefix = storageKey('offline:');
        const nothing: BuildList = { id: '', prefix, core: [], rest: [] };
        const entry = isOn ? 'sw.ts' : 'remove.ts';

        // The page and the worker name the build, so the name is made from
        // everything else, the page and the worker without it included.
        const whole = sha256(await compile(entry, nothing));
        const names = Object.keys(bundle).sort();
        for (const name of names) {
          whole.update(`\0${name}\0`).update(sha256(bytesOf(bundle[name]!)).digest());
        }
        // Kept files are kept with their headers, and those of the page and the manifest
        // are not in their addresses. So the name of the build says which headers it has.
        const id = `${whole.digest('hex').slice(0, 16)}-${sentWith}`;
        page.source = Buffer.from(bytesOf(page)).toString('utf8').replaceAll(BUILD_ID, id);

        const files = names.map((name): BuildFile => {
          const bytes = bytesOf(bundle[name]!);
          // Hosts send /index.html on to the folder, and offline use needs that answer.
          const path = name === 'index.html' ? './' : name;
          return [path, sha256(bytes).digest('base64'), bytes.length];
        });
        this.emitFile({
          type: 'asset',
          fileName: 'sw.js',
          source: await compile(entry, {
            id,
            prefix,
            core: files.filter(([path]) => !REST.test(path)),
            rest: files.filter(([path]) => REST.test(path)),
          }),
        });
      },
    },
  };
}
