import { defineConfig } from 'vitest/config';

// The throughput budgets run alone: beside other test files they would measure
// how busy the machine is.
export default defineConfig({
  test: {
    name: 'budgets',
    environment: 'node',
    include: ['packages/engine/bench/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
  },
});
