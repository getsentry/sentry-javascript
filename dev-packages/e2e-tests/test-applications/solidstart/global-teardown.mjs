import { execSync } from 'child_process';
import { dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export default async function globalTeardown() {
  // The combined runner cleans up after both production and development.
  if (process.env.SENTRY_E2E_REUSE_DATABASES) {
    return;
  }

  execSync('docker compose down --volumes', {
    cwd: __dirname,
    stdio: 'inherit',
  });
}
