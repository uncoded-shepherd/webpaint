// Holds the throughput of a commit against the one it builds on, both measured
// on the same machine in the same job, and fails when anything got more than a
// quarter slower. Several files a side are merged by their best time.
//   node scripts/compare-bench.mjs --base a.json b.json --head c.json d.json
import { readFileSync } from 'node:fs';

const LIMIT = 1.25;
/** Below this many milliseconds the timer is noisier than the code. */
const NOISE = 0.5;

export function findRegressions(base, head) {
  return Object.keys(head)
    .filter((name) => name in base)
    .filter((name) => head[name] > base[name] * LIMIT && head[name] - base[name] > NOISE)
    .map((name) => `${name}: ${base[name].toFixed(1)} ms -> ${head[name].toFixed(1)} ms`);
}

export function mergeBest(runs) {
  const best = {};
  for (const run of runs) {
    for (const [name, ms] of Object.entries(run)) best[name] = Math.min(best[name] ?? ms, ms);
  }
  return best;
}

if (process.argv[1]?.endsWith('compare-bench.mjs')) {
  const args = process.argv.slice(2);
  const split = args.indexOf('--head');
  if (args[0] !== '--base' || split < 2 || split === args.length - 1) {
    console.error('usage: compare-bench.mjs --base <files> --head <files>');
    process.exit(2);
  }
  const read = (files) => mergeBest(files.map((file) => JSON.parse(readFileSync(file, 'utf8'))));
  const slower = findRegressions(read(args.slice(1, split)), read(args.slice(split + 1)));
  for (const line of slower) console.error(`Slower by more than 25%: ${line}`);
  process.exit(slower.length > 0 ? 1 : 0);
}
