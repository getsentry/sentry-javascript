import { spawnSync } from 'child_process';
import { join } from 'path';
import { expect, it } from 'vitest';
import { supports } from '../../../node-integration-tests/utils';

it.runIf(supports({ bunMin: '1.5.0' }))('does not transform excluded packages in `bun run` (Bun)', () => {
  const res = spawnSync('bun', ['run', join(__dirname, 'scenario.ts')], { cwd: __dirname, encoding: 'utf8' });

  expect(res.status, `run failed:\nstderr:\n${res.stderr}\nstdout:\n${res.stdout}`).toBe(0);
  expect(res.stdout).toContain('SCENARIO runtime=["mysql"]');
});
