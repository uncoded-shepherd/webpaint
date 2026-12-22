import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const results: Record<string, number> = {};

/**
 * The best of several runs, in milliseconds. The best run is the one the machine
 * interfered with least, so it moves with the code and not with the load.
 */
export function bestOf(name: string, runs: number, body: () => void, prepare?: () => void): number {
  let best = Infinity;
  for (let run = 0; run < runs; run++) {
    prepare?.();
    const start = performance.now();
    body();
    best = Math.min(best, performance.now() - start);
  }
  results[name] = best;
  return best;
}

/** For scripts/compare-bench.mjs, which holds two commits against each other. */
export function writeResults(): void {
  const path = process.env.BENCH_OUT;
  if (!path) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(results, null, 2));
}
