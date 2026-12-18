import { execFileSync } from 'node:child_process';
import globalTeardown from './global-teardown.mjs';

const options = {
  stdio: 'inherit',
  env: { ...process.env, SENTRY_E2E_REUSE_DATABASES: '1' },
};

try {
  execFileSync('pnpm', ['test:prod'], options);
  execFileSync('pnpm', ['test:dev'], options);
} finally {
  await globalTeardown();
}
