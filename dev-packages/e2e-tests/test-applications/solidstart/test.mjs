import { execFileSync } from 'node:child_process';
import globalTeardown from './global-teardown.mjs';

const [environment, ...args] = process.argv.slice(2);
const environments = environment ? [environment] : ['production', 'development'];

try {
  for (const testEnvironment of environments) {
    execFileSync(
      'pnpm',
      ['exec', 'playwright', 'test', ...(testEnvironment === 'development' ? ['db'] : []), ...args],
      {
        stdio: 'inherit',
        env: { ...process.env, TEST_ENV: testEnvironment },
      },
    );
  }
} finally {
  await globalTeardown();
}
