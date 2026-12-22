// Builds the app the ways the offline tests need it, as it ships: production
// mode, packaged by deploy/. Then compile.sh puts each one in the real server.
//
//   one      the build itself
//   next     the version after it: other code, also in a file that loads late
//   altered  the next version with one file changed on its way to the server
//   missing  the next version with one file lost
//   off      the next version with offline use switched off for good
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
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
      ...(name === 'one' ? [] : ['--config', 'e2e/offline/next.config.ts']),
    ],
    env,
  );

rmSync(out, { recursive: true, force: true });
mkdirSync(out);
build('one');
build('next');
build('off', { OFFLINE: 'off' });
for (const name of ['altered', 'missing']) {
  cpSync(`${out}next`, `${out}${name}`, { recursive: true });
}
/** The app's own script, which no older build has. */
const script = (name) => {
  const folder = `${out}${name}/dist/assets/`;
  return folder + readdirSync(folder).find((file) => /^index-.*\.js$/.test(file));
};
appendFileSync(script('altered'), '\n// changed on the way\n');
rmSync(script('missing'));
for (const name of readdirSync(out)) {
  run(['node', 'deploy/package-dist.mjs', `${out}${name}/dist`, `${out}${name}/manifest.txt`]);
}
