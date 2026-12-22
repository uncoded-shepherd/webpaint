// Gets a finished build ready to ship. Run it after "pnpm build":
//
//   node deploy/package-dist.mjs <dist> <manifest>
//
// It checks the files, adds what the hosts need (_headers, 404.html, .br and
// .gz copies) and what the licenses need (notices.txt), and writes the SHA-256
// manifest that deploy/verify.sh compares every deployment with. Running it twice gives the same result.
import { createHash } from 'node:crypto';
import { copyFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  brotliCompressSync,
  brotliDecompressSync,
  constants,
  gunzipSync,
  gzipSync,
} from 'node:zlib';
import { pagesHeaders, policy } from './generate.mjs';

// Host configuration and the error page. No host serves them under these names.
const NOT_IN_MANIFEST = new Set(['_headers', '404.html']);
const PACKED = new Set(['.br', '.gz']);
// Formats that are not compressed already.
const COMPRESSIBLE = new Set(
  '.bcmap .css .html .icc .js .json .map .mjs .pfb .svg .ttf .txt .wasm .webmanifest'.split(' '),
);

export function listFiles(root, folder = '') {
  return readdirSync(join(root, folder), { withFileTypes: true })
    .flatMap((entry) => {
      const name = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory()) return listFiles(root, name);
      // A symbolic link could pull any file of the build machine into the app.
      if (!entry.isFile()) throw new Error(`${name} is not a regular file`);
      return [name];
    })
    .sort();
}

function checkFile(name) {
  // The server knows each path in one spelling only, the one without escapes.
  if (!/^([A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(name)) {
    throw new Error(`${name}: use letters, digits, ".", "-" and "_", and no leading "."`);
  }
  if (name !== '_headers' && !(extname(name) in policy.contentTypes)) {
    throw new Error(`${name}: this file type is not in deploy/headers.json`);
  }
  if (name.startsWith('functions/') || name === '_worker.js' || name === '_routes.json') {
    throw new Error(`${name} would run code on Cloudflare Pages`);
  }
  if (name === '_redirects') throw new Error('_redirects would change what Cloudflare serves');
}

/** The policy blocks all of these in the browser. Better to find out here. */
export function checkHtml(name, html) {
  const code = html.replace(/<!--.*?-->/gs, '');
  if (/<script(?![^>]*\ssrc=)/i.test(code) || /<script[^>]*>\s*[^<\s]/i.test(code)) {
    throw new Error(`${name} has an inline script`);
  }
  if (/<style/i.test(code) || /<[^>]+\sstyle\s*=/i.test(code)) {
    throw new Error(`${name} has inline styles`);
  }
  if (/<[^>]+\son[a-z]+\s*=/i.test(code)) throw new Error(`${name} has an inline event handler`);
  if (/<(script|link|img|iframe)[^>]*\s(src|href)=["']?(https?:)?\/\//i.test(code)) {
    throw new Error(`${name} loads something from another host`);
  }
}

function compress(path, body) {
  const brotli = brotliCompressSync(body, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
      [constants.BROTLI_PARAM_SIZE_HINT]: body.length,
    },
  });
  const gzip = gzipSync(body, { level: 9 });
  for (const [packed, unpack, extension] of [
    [brotli, brotliDecompressSync, '.br'],
    [gzip, gunzipSync, '.gz'],
  ]) {
    if (!unpack(packed).equals(body)) throw new Error(`${path}${extension} does not unpack`);
    if (packed.length < body.length * 0.95) writeFileSync(path + extension, packed);
  }
}

const NOTICES = fileURLToPath(new URL('../THIRD_PARTY_NOTICES.md', import.meta.url));

export function packageDist(dist, manifest, notices = NOTICES) {
  for (const name of listFiles(dist)) {
    if (PACKED.has(extname(name))) rmSync(join(dist, name));
  }
  writeFileSync(join(dist, '_headers'), pagesHeaders());
  copyFileSync(fileURLToPath(new URL('404.html', import.meta.url)), join(dist, '404.html'));
  // The licenses of what is inside ask for their notices to travel with every copy.
  let text = '';
  try {
    text = readFileSync(notices, 'utf8');
  } catch {
    // Reported below, with the same words as an empty file.
  }
  if (!text.trim()) throw new Error(`${notices}: the third-party notices are missing or empty`);
  writeFileSync(join(dist, 'notices.txt'), text);

  const lines = [];
  const names = listFiles(dist);
  if (!names.includes('index.html')) throw new Error(`${dist} has no index.html`);
  for (const name of names) {
    checkFile(name);
    const body = readFileSync(join(dist, name));
    if (extname(name) === '.html') checkHtml(name, body.toString('utf8'));
    if (NOT_IN_MANIFEST.has(name)) continue;
    lines.push(`${createHash('sha256').update(body).digest('hex')}  ${name}`);
    if (COMPRESSIBLE.has(extname(name))) compress(join(dist, name), body);
  }
  writeFileSync(manifest, `${lines.join('\n')}\n`);
  return lines.length;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dist, manifest] = process.argv.slice(2);
  if (!dist || !manifest) {
    console.error('usage: node deploy/package-dist.mjs <dist> <manifest>');
    process.exit(2);
  }
  console.log(`${packageDist(dist, manifest)} files ready to ship`);
}
