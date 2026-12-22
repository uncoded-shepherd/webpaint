// Builds the app the ways the offline tests need it, as it ships: production
// mode, packaged by deploy/. Then compile.sh puts each one in the real server.
//
//   one      the build itself
//   next     the version after it: other code, also in a file that loads late
//   altered  the next version with one file changed on its way to the server
//   missing  the next version with one file lost
//   policy   the first build again, sent with another Content-Security-Policy
//   off      the next version with offline use switched off for good
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const out = fileURLToPath(new URL('dist-test/', import.meta.url));
const run = (args, env = {}) =>
  execFileSync(args[0], args.slice(1), {
    cwd: root,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, ...env },
  });
const build = (name, env) =>
  run(
    [
      ...['pnpm', '--filter', '@app/web', 'exec', 'vite', 'build', '--logLevel', 'error'],
      ...['--outDir', `${out}${name}/dist`],
      ...(name === 'one' || name === 'policy' ? [] : ['--config', 'e2e/offline/next.config.ts']),
    ],
    env,
  );

rmSync(out, { recursive: true, force: true });
mkdirSync(out);
build('one');
build('next');
build('off', { OFFLINE: 'off' });
const headers = JSON.parse(readFileSync(`${root}deploy/headers.json`, 'utf8'));
headers.headers['Content-Security-Policy'] += "; frame-src 'none'";
mkdirSync(`${out}policy`, { recursive: true });
writeFileSync(`${out}policy/headers.json`, JSON.stringify(headers));
build('policy', { HEADERS_FILE: `${out}policy/headers.json` });
for (const name of ['altered', 'missing']) {
  cpSync(`${out}next`, `${out}${name}`, { recursive: true });
}
/** The app's own script, which no older build has. */
const script = (name) => {
  const folder = `${out}${name}/dist/assets/`;
  return (
    folder +
    readdirSync(folder, { recursive: true }).find((file) => /^\w+\/index-.*\.js$/.test(file))
  );
};
appendFileSync(script('altered'), '\n// changed on the way\n');
rmSync(script('missing'));
for (const name of readdirSync(out)) {
  run(['node', 'deploy/package-dist.mjs', `${out}${name}/dist`, `${out}${name}/manifest.txt`]);
}
