// node --test deploy/*.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isAllowed } from './check-licenses.mjs';
import { cloudFrontPolicy, fillTemplate, pagesHeaders, policy } from './generate.mjs';
import { checkHtml, packageDist } from './package-dist.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const PATHS = ['/', '/index.html', '/sw.js', '/manifest.webmanifest', '/assets/a-1.js', '/icon.png'];

function expected(path) {
  const cache = policy.cacheControl;
  return {
    ...policy.headers,
    'Cache-Control': cache[path] ?? (path.startsWith('/assets/') ? cache['/assets/*'] : cache['/*']),
  };
}

/** Applies a _headers file the way Cloudflare Pages documents it. */
function pagesAnswer(file, path) {
  const answer = new Map([['Access-Control-Allow-Origin', '*']]);
  let matches = false;
  const set = new Set();
  for (const line of file.split('\n')) {
    if (line === '' || line.startsWith('#')) continue;
    if (!line.startsWith(' ')) {
      matches = line.endsWith('*') ? path.startsWith(line.slice(0, -1)) : path === line;
    } else if (matches && line.startsWith('  ! ')) {
      answer.delete(line.slice(4));
    } else if (matches) {
      const [, name, value] = /^ {2}([^:]+): (.*)$/.exec(line);
      const joined = set.has(name) && answer.has(name);
      answer.set(name, joined ? `${answer.get(name)}, ${value}` : value);
      set.add(name);
    }
  }
  return Object.fromEntries(answer);
}

/** Turns a CloudFront policy back into plain headers. */
function cloudFrontAnswer({ SecurityHeadersConfig: s, CustomHeadersConfig: c }) {
  const hsts = s.StrictTransportSecurity;
  for (const entry of [...Object.values(s), ...c.Items]) assert.equal(entry.Override, true);
  return {
    'Content-Security-Policy': s.ContentSecurityPolicy.ContentSecurityPolicy,
    'Strict-Transport-Security': `max-age=${hsts.AccessControlMaxAgeSec}${hsts.IncludeSubdomains ? '; includeSubDomains' : ''}${hsts.Preload ? '; preload' : ''}`,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': s.ReferrerPolicy.ReferrerPolicy,
    ...Object.fromEntries(c.Items.map(({ Header, Value }) => [Header, Value])),
  };
}

test('the committed Cloudflare file answers with the shared headers', () => {
  for (const path of PATHS) {
    assert.deepEqual(pagesAnswer(read('cloudflare/_headers'), path), expected(path), path);
  }
});

test('the committed CloudFront policy has the shared headers', () => {
  const template = read('cloudfront/template.yaml');
  const block = /# BEGIN GENERATED[^\n]*\n(.*?)\n\s*# END GENERATED/s.exec(template)[1];
  const [, security, custom] =
    /^\s*SecurityHeadersConfig: (\{.*\})\n\s*CustomHeadersConfig: (\{.*\})$/s.exec(block);
  const committed = {
    SecurityHeadersConfig: JSON.parse(security),
    CustomHeadersConfig: JSON.parse(custom),
  };
  assert.deepEqual(cloudFrontAnswer(committed), policy.headers);
});

test('the copy inside the server is the shared file', () => {
  assert.equal(read('../server/headers.json'), read('headers.json'));
});

test('every generated file is up to date', () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('generate.mjs', import.meta.url)), '--check']);
});

test('a change to the source changes every target', () => {
  const changed = structuredClone(policy);
  changed.headers['Referrer-Policy'] = 'origin';
  assert.notEqual(pagesHeaders(changed), pagesHeaders());
  assert.notDeepEqual(cloudFrontPolicy(changed), cloudFrontPolicy());
  const template = read('cloudfront/template.yaml');
  assert.notEqual(fillTemplate(template, changed), template);
});

test('a value CloudFront cannot send is an error, not a silent difference', () => {
  for (const [name, value] of [
    ['Strict-Transport-Security', 'max-age=1; other'],
    ['X-Content-Type-Options', 'none'],
  ]) {
    const changed = structuredClone(policy);
    changed.headers[name] = value;
    assert.throws(() => cloudFrontPolicy(changed));
    delete changed.headers[name];
    assert.throws(() => cloudFrontPolicy(changed));
  }
});

test('no Cloudflare Functions folder exists', () => {
  assert.equal(existsSync(new URL('../functions', import.meta.url)), false);
});

const scratch = mkdtempSync(join(tmpdir(), 'dist-'));
after(() => rmSync(scratch, { recursive: true }));
let builds = 0;

function build(extra = {}) {
  const dist = join(scratch, String(++builds));
  const files = {
    'index.html': '<!doctype html><script type="module" src="./assets/a-1.js"></script>',
    'assets/a-1.js': 'export const line = 1;\n'.repeat(100),
    'icon.png': 'png',
    ...extra,
  };
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dist, name)), { recursive: true });
    writeFileSync(join(dist, name), body);
  }
  return { dist, manifest: `${dist}.txt` };
}

test('a build is packed, and packing it again changes nothing', () => {
  const { dist, manifest } = build();
  assert.equal(packageDist(dist, manifest), 3);
  const first = readFileSync(manifest, 'utf8');
  assert.match(first, /^([0-9a-f]{64} {2}\S+\n){3}$/);
  assert.doesNotMatch(first, /_headers|404|\.br|\.gz/);
  assert.ok(existsSync(join(dist, 'assets/a-1.js.br')));
  assert.ok(existsSync(join(dist, 'assets/a-1.js.gz')));
  assert.ok(!existsSync(join(dist, 'icon.png.br')));
  assert.equal(readFileSync(join(dist, '_headers'), 'utf8'), pagesHeaders());
  assert.equal(packageDist(dist, manifest), 3);
  assert.equal(readFileSync(manifest, 'utf8'), first);
});

test('a build that must not ship is refused', () => {
  for (const name of [
    '.env',
    'assets/.hidden.js',
    'tool.exe',
    'a b.js',
    'a%2f.js',
    '_worker.js',
    '_routes.json',
    '_redirects',
    'functions/api.js',
  ]) {
    const { dist, manifest } = build({ [name]: '{}' });
    assert.throws(() => packageDist(dist, manifest), undefined, name);
  }
  const linked = build();
  symlinkSync('/etc/hostname', join(linked.dist, 'host.txt'));
  assert.throws(() => packageDist(linked.dist, linked.manifest), /regular file/);
  const empty = build();
  rmSync(join(empty.dist, 'index.html'));
  assert.throws(() => packageDist(empty.dist, empty.manifest), /no index.html/);
});

test('HTML that the policy would break is refused', () => {
  for (const html of [
    '<script>alert(1)</script>',
    '<script type="module">import "./a.js"</script>',
    '<script src="a.js">alert(1)</script>',
    '<style>body{}</style>',
    '<p style="color:red">x</p>',
    '<body onload="x()">',
    '<script src="https://cdn.example.com/a.js"></script>',
    '<link rel="stylesheet" href="//cdn.example.com/a.css">',
  ]) {
    assert.throws(() => checkHtml('index.html', html), undefined, html);
  }
  checkHtml('index.html', '<!-- <script>x</script> --><script type="module" crossorigin src="./a.js"></script>\n<link rel="stylesheet" href="./a.css">');
});

test('only permissive licenses pass', () => {
  for (const good of ['MIT', 'Apache-2.0', '(MIT OR GPL-3.0-only)', 'MIT AND ISC']) {
    assert.equal(isAllowed(good), true, good);
  }
  for (const bad of ['GPL-3.0', 'MIT AND GPL-3.0', 'Unknown', '', 'SEE LICENSE', '(MIT AND (GPL-3.0 OR ISC))']) {
    assert.equal(isAllowed(bad), false, bad);
  }
});
