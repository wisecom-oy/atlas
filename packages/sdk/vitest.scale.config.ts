import { defineConfig } from 'vitest/config';
import package_config from './vitest.config';

/**
 * Runs `tests/scale/`, which generates chains of 500,000 entries and reads them in a heap of a fixed
 * size (issue #1169). A run takes too long for the unit suite, and a heap limit belongs to a whole
 * process, so it has a config of its own that `pnpm run test` and `test:coverage` do not pick up.
 */
const HEAP_LIMIT_MB = 224;

export default defineConfig({
  ...package_config,
  test: {
    globals: true,
    root: package_config.test!.root!,
    include: ['tests/scale/**/*.scale.ts'],
    pool: 'forks',
    // One process at a time, and a new one for each file, so no test inherits another's heap.
    maxWorkers: 1,
    execArgv: [`--max-old-space-size=${HEAP_LIMIT_MB}`],
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
});
