// Fails if a package that ships has a license that is not permissive:
//
//   pnpm -r licenses list --prod --json | node deploy/check-licenses.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ALLOWED = new Set([
  '0BSD',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC0-1.0',
  'ISC',
  'MIT',
  'OFL-1.1',
  'Unlicense',
  'Zlib',
]);

/** Reads "MIT", "(MIT OR GPL-3.0)" and "MIT AND ISC". Anything else fails. */
export function isAllowed(license) {
  const bare = license.replace(/^\((.*)\)$/, '$1');
  if (/[()]/.test(bare)) return false;
  return bare.split(' OR ').some((choice) => choice.split(' AND ').every((id) => ALLOWED.has(id)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const licenses = Object.entries(JSON.parse(readFileSync(0, 'utf8')));
  let count = 0;
  for (const [license, packages] of licenses) {
    count += packages.length;
    if (isAllowed(license)) continue;
    console.error(`${license}: ${packages.map(({ name }) => name).join(', ')}`);
    process.exitCode = 1;
  }
  if (count === 0) {
    console.error('no packages were listed, so nothing was checked');
    process.exitCode = 1;
  } else {
    console.log(`${count} packages checked`);
  }
}
