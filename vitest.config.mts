import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Fail tests on any Node deprecation (e.g. DEP0005 Buffer()) so we never ship deprecated API use.
    pool: 'forks',
    poolOptions: { forks: { execArgv: ['--throw-deprecation'] } },
  },
});
