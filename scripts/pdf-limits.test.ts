import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const PDFJS = 'packages/codecs/node_modules/pdfjs-dist/';
const text = read('docs/PDF_LIMITS.md');

/** The line of every function and method, as "name" or "Class.name". */
function places(source: string): Map<string, number> {
  const found = new Map<string, number>();
  let owner = '';
  source.split('\n').forEach((line, i) => {
    const outer = /^(?:class|(?:async )?function\*?) (\w+)/.exec(line)?.[1];
    if (outer !== undefined) owner = outer;
    const method = /^ {2}(?:async |static |get |set |\*)*([#\w]+)\(.*\{$/.exec(line)?.[1];
    const name = outer ?? (method === undefined ? undefined : `${owner}.${method}`);
    if (name !== undefined && !found.has(name)) found.set(name, i + 1);
  });
  return found;
}

it('The list of what a PDF decides is for the pdf.js that is installed', () => {
  const { version } = JSON.parse(read(`${PDFJS}package.json`)) as { version: string };
  expect(text.replace(/\s+/g, ' ')).toContain(`every loop of pdf.js ${version} that`);
  for (const file of ['pdf.worker.mjs', 'pdf.mjs']) {
    const table = text.split(`, \`${file}\`\n`)[1]!.split('\n## ')[0]!;
    const rows = [...table.matchAll(/^\| (\d+) +\| `([^`]+)`/gm)];
    expect(rows.length).toBeGreaterThan(20);
    const lines = places(read(`${PDFJS}build/${file}`));
    const wrong = rows.filter(([, line, name]) => lines.get(name!) !== Number(line));
    expect(wrong.map(([row]) => row)).toEqual([]);
  }
});
