import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

// A browser test that no configuration picks up is never run, and nobody notices.

interface Suite {
  readonly file: string;
}
const find = (pattern: string): string[] =>
  globSync(pattern, { exclude: (name) => /node_modules|dist|reference/.test(name) }).sort();

const configs = find('**/playwright.config.ts');

function specsOf(config: string): string[] {
  const output = execFileSync(
    'node_modules/.bin/playwright',
    ['test', '--list', '--reporter=json', '--config', config],
    { encoding: 'utf8', maxBuffer: 1 << 26 },
  );
  const { config: resolved, suites } = JSON.parse(output) as {
    config: { rootDir: string };
    suites: Suite[];
  };
  return suites.map(({ file }) => resolve(resolved.rootDir, file));
}

it('Every browser test belongs to exactly one configuration', () => {
  expect(configs.length).toBeGreaterThan(1);
  const listed = configs.flatMap(specsOf).sort();
  expect(listed).toEqual(find('{apps,packages}/**/*.spec.{ts,tsx}').map((file) => resolve(file)));
});
