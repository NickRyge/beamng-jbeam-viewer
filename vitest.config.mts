import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Fail tests on any Node deprecation (e.g. DEP0005 Buffer()) so we never ship deprecated API use.
    pool: 'forks',
    poolOptions: { forks: { execArgv: ['--throw-deprecation'] } },
    // *.probe.test.ts are investigations that derived conventions from game data (evidence, slow).
    // Run them with BEAMNG_PROBES=1; their conclusions are locked in by regular unit tests.
    exclude: process.env.BEAMNG_PROBES ? configDefaults.exclude : [...configDefaults.exclude, '**/*.probe.test.ts'],
  },
});
