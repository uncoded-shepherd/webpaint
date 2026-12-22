import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, relative } from 'node:path';

// Serves the built test page with the app's own content policy, and keeps a list of
// every request. A second server plays "somebody else's": nothing may ever ask it
// for anything.

const root = join(import.meta.dirname, 'dist-test');
const files = new Map(
  readdirSync(root, { recursive: true })
    .map((name) => join(root, String(name)))
    .filter((path) => statSync(path).isFile())
    .map((path) => [`/${relative(root, path)}`, path]),
);
files.set('/', join(root, 'index.html'));

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
};
const policy =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; " +
  "img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; worker-src 'self'; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";

/** @type {{ server: string, method: string, path: string, known: boolean }[]} */
let requests = [];

createServer((request, response) => {
  const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
  if (path === '/__requests') {
    response.end(JSON.stringify(requests));
    if (request.method === 'DELETE') requests = [];
    return;
  }
  // The same page without the policy shows that the code itself asks for nothing,
  // not just that the browser would have stopped it.
  const open = path.startsWith('/open/');
  const name = open ? path.slice('/open'.length) : path;
  const file = files.get(name);
  requests.push({ server: 'own', method: request.method ?? '', path: name, known: Boolean(file) });
  if (!file) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    'Content-Type': types[extname(file)] ?? 'application/octet-stream',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    ...(!open && { 'Content-Security-Policy': policy }),
  });
  response.end(readFileSync(file));
}).listen(4183, '127.0.0.1');

createServer((request, response) => {
  requests.push({
    server: 'foreign',
    method: request.method ?? '',
    path: request.url ?? '',
    known: false,
  });
  response.writeHead(200, { 'Access-Control-Allow-Origin': '*' }).end('x');
}).listen(4184, '127.0.0.1');
