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
  assert.equal(packageDist(dist, manifest), 4);
  const first = readFileSync(manifest, 'utf8');
  assert.match(first, /^([0-9a-f]{64} {2}\S+\n){4}$/);
  assert.doesNotMatch(first, /_headers|404|\.br|\.gz/);
  assert.ok(existsSync(join(dist, 'assets/a-1.js.br')));
  assert.ok(existsSync(join(dist, 'assets/a-1.js.gz')));
  assert.ok(!existsSync(join(dist, 'icon.png.br')));
  assert.equal(readFileSync(join(dist, '_headers'), 'utf8'), pagesHeaders());
  assert.equal(packageDist(dist, manifest), 4);
  assert.equal(readFileSync(manifest, 'utf8'), first);
});

test('the third-party notices ship in every build', () => {
  const { dist, manifest } = build();
  packageDist(dist, manifest);
  const notices = readFileSync(join(dist, 'notices.txt'), 'utf8');
  assert.equal(notices, read('../THIRD_PARTY_NOTICES.md'));
  assert.match(notices, /pdf\.js|pdfjs/i);
  assert.match(readFileSync(manifest, 'utf8'), /^[0-9a-f]{64} {2}notices\.txt$/m);
  assert.ok(existsSync(join(dist, 'notices.txt.br')));
  assert.ok(policy.contentTypes['.txt']);

  const without = build();
  assert.throws(() => packageDist(without.dist, without.manifest, join(scratch, 'none.md')), /notices/);
  writeFileSync(join(scratch, 'empty.md'), ' \n');
  assert.throws(() => packageDist(without.dist, without.manifest, join(scratch, 'empty.md')), /notices/);
  assert.match(read('verify.sh'), /the manifest has no notices\.txt/);
});

// Every "docker run" a person is told to copy, as one line each.
function runCommands(text) {
  return [...text.matchAll(/^docker run (?:.*\\\n)*.*$/gm)].map(([command]) => command.replace(/\\\n\s*/g, ' '));
}

test('every run command we give limits the log, the memory, the processor and the rights', () => {
  for (const path of ['README.md', '../docs/SERVER_AND_DEPLOY.md']) {
    const commands = runCommands(read(path)).filter((command) => !command.includes('--volume'));
    assert.ok(commands.length > 0, path);
    for (const command of commands) {
      for (const flag of [
        '--read-only',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--pids-limit=100',
        '--memory=128m',
        '--cpus 1',
        '--log-opt max-size=10m',
        '--log-opt max-file=3',
      ]) {
        assert.ok(command.includes(flag), `${path}: ${flag} is missing from: ${command}`);
      }
    }
  }
  const tested = runCommands(read('container-test.sh').replace(/"\$\(docker run/, '\ndocker run'));
  assert.ok(tested.some((command) => command.includes('--log-opt max-file=3') && command.includes('--cpus 1')));
});

test('the proxy is told to limit each address, with samples that do', () => {
  const guide = read('README.md');
  assert.match(guide, /### The proxy must limit each address/);
  assert.match(guide, /\*\*Limit the connections and the request rate of each client\s+address in the proxy\.\*\*/);
  const nginx = read('proxy/nginx.conf');
  assert.match(nginx, /^limit_conn_zone \$client_network zone=per_address:/m);
  assert.match(nginx, /^\s+limit_conn per_address \d+;/m);
  assert.match(nginx, /^limit_req_zone \$client_network /m);
  // One IPv6 customer is one client, whichever of its addresses it uses.
  const patterns = [...nginx.matchAll(/^ {4}"~(.+)" \$network;$/gm)].map(([, source]) => new RegExp(source));
  assert.equal(patterns.length, 2);
  const network = (address) => patterns.map((p) => p.exec(address)?.groups.network).find(Boolean) ?? address;
  assert.equal(network('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), network('2001:db8:1:2::7'));
  assert.equal(network('2001:db8::aaaa:bbbb:cccc:dddd'), network('2001:db8::7'));
  assert.notEqual(network('2001:db8:1:2::7'), network('2001:db8:1:3::7'));
  assert.equal(network('203.0.113.9'), '203.0.113.9');
  assert.notEqual(network('203.0.113.9'), network('203.0.113.10'));
  assert.match(nginx, /^\s+limit_req zone=request_rate /m);
  const caddy = read('proxy/Caddyfile');
  assert.match(caddy, /rate_limit \{[^}]*key \{client_network\}/);
  assert.match(caddy, /map \{remote_host\} \{client_network\} \{/);
  assert.match(caddy, /^\t\tdefault \{remote_host\}$/m);
  // The same two patterns as in nginx.conf, without their names.
  const plain = patterns.map(({ source }) => source.replace('?<network>', ''));
  assert.deepEqual([...caddy.matchAll(/^\t\t~(\S+) "\$\{1\}"$/gm)].map(([, source]) => source), plain);
  assert.match(caddy, /idle 15s/);
  // Caddy cannot limit open connections, so the firewall does: both address
  // families, both protocols, and the chain a published container port uses.
  const firewall = read('proxy/limit-addresses.sh');
  assert.match(firewall, /^limit_family iptables 32$/m);
  assert.match(firewall, /^limit_family ip6tables 64$/m);
  assert.match(firewall, /-p tcp --syn -m conntrack --ctorigdstport/);
  assert.match(firewall, /-p udp -m conntrack --ctstate NEW --ctorigdstport/);
  assert.match(guide, /limit-addresses\.sh DOCKER-USER 443/);
  assert.match(guide, /unused for 75 seconds/);
  // What the samples show in the guide is what the files hold.
  for (const line of ['limit_conn per_address 64;', 'limit_req zone=request_rate burst=1000 nodelay;']) {
    assert.ok(guide.includes(line) && nginx.includes(line), line);
  }
});

test('probes ask the port that no visitor can fill', () => {
  const k8s = read('k8s/app.yaml');
  assert.match(k8s, /\{ name: health, containerPort: 8081 \}/);
  assert.equal(k8s.match(/httpGet: \{ path: \/healthz, port: health \}/g)?.length, 2);
  // The Service and the policy open the app's port only.
  assert.doesNotMatch(k8s.slice(k8s.indexOf('kind: Service')), /health|8081/);
  assert.match(read('README.md'), /Point health probes at port 8081 and do not publish it/);
  for (const file of ['../compose.yaml', 'proxy/compose.yaml', '../Dockerfile']) {
    assert.doesNotMatch(read(file), /8081/, file);
  }
});

test('the compose sample behind a proxy leaves the server no way out', () => {
  const sample = read('proxy/compose.yaml');
  const app = sample.slice(sample.indexOf('\n  app:'), sample.indexOf('\nnetworks:'));
  assert.match(app, /^ {4}networks: \[inside\]$/m);
  assert.doesNotMatch(app, /ports:|outside|volumes:|network_mode/);
  assert.match(sample.slice(sample.indexOf('\nnetworks:')), /^ {2}inside:\n {4}internal: true$/m);
  for (const setting of ['read_only: true', 'cap_drop: [ALL]', 'pids_limit: 100', 'mem_limit: 128m', 'cpus: 1']) {
    assert.ok(app.includes(setting), setting);
    assert.ok(read('../compose.yaml').includes(setting), setting);
  }
  assert.match(read('README.md'), /### Outgoing connections/);
});

test('the package manager is pinned by its hash', () => {
  const { packageManager } = JSON.parse(read('../package.json'));
  assert.match(packageManager, /^pnpm@\d+\.\d+\.\d+\+sha512\.[0-9a-f]{128}$/);
});

test('a release runs every browser test that a pull request runs', () => {
  const release = read('../.github/workflows/release.yml');
  const verify = release.slice(release.indexOf('\n  verify:'), release.indexOf('\n  build:'));
  for (const run of [
    'pnpm test:e2e',
    'pnpm exec playwright test --config packages/codecs/e2e/playwright.config.ts',
    'node apps/web/e2e/offline/prepare.mjs && apps/web/e2e/offline/compile.sh',
    'pnpm exec playwright test --config apps/web/e2e/offline/playwright.config.ts',
  ]) {
    assert.ok(read('../.github/workflows/ci.yml').includes(run), run);
    assert.match(verify, new RegExp(`run: ${run.replace(/[.]/g, '\\.')}$`, 'm'), run);
  }
});

test('the image is tested wherever it is built, with node there first', () => {
  for (const [file, job] of [['ci.yml', 'image'], ['release.yml', 'container']]) {
    const flow = read(`../.github/workflows/${file}`);
    const steps = flow.slice(flow.indexOf(`\n  ${job}:\n`));
    const node = steps.indexOf('uses: actions/setup-node@');
    const check = steps.indexOf('deploy/container-test.sh app:test ');
    assert.ok(node > 0 && check > node, file);
  }
});

test('every action is pinned by its hash', () => {
  for (const file of ['ci.yml', 'release.yml']) {
    const uses = [...read(`../.github/workflows/${file}`).matchAll(/uses: (\S+)(.*)/g)];
    assert.ok(uses.length > 5, file);
    for (const [, action, note] of uses) {
      assert.match(`${action}${note}`, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d/, file);
    }
  }
});

test('no worker may come from a blob', () => {
  const directives = policy.headers['Content-Security-Policy'].split(';').map((part) => part.trim());
  assert.ok(directives.includes("worker-src 'self'"), directives.join('; '));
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
