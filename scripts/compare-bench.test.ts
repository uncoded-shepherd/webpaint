import { expect, it } from 'vitest';
import { findRegressions, mergeBest } from './compare-bench.mjs';

it('More than a quarter slower is a regression, less is not', () => {
  expect(findRegressions({ fill: 100 }, { fill: 126 })).toHaveLength(1);
  expect(findRegressions({ fill: 100 }, { fill: 124 })).toEqual([]);
});

it('A new measurement has nothing to regress from', () => {
  expect(findRegressions({}, { fill: 100 })).toEqual([]);
});

it('Differences too small to time are not regressions', () => {
  expect(findRegressions({ stamp: 0.1 }, { stamp: 0.3 })).toEqual([]);
});

it('Repeated runs count by their best time', () => {
  expect(mergeBest([{ fill: 9 }, { fill: 7 }, { fill: 8 }])).toEqual({ fill: 7 });
});
