import { spawnSync } from 'node:child_process';

const result = spawnSync(process.execPath, ['--test', 'test/perf/perf.test.mjs'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    PERF_ROWS: '100000',
    PERF_BUDGET_MS: '2000',
  },
});
process.exit(result.status ?? 1);
