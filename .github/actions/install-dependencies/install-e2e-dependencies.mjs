import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Apps install their own dependencies later; this installation prepares SDK builds and test helpers.
const { workspaces } = JSON.parse(readFileSync('package.json', 'utf8'));
const directories = [...workspaces.filter(directory => directory.startsWith('packages/')), 'dev-packages/test-utils'];
const filters = ['--filter', 'sentry-javascript'];
for (const directory of directories) {
  const { name } = JSON.parse(readFileSync(`${directory}/package.json`, 'utf8'));
  filters.push('--filter', `${name}...`);
}

const result = spawnSync('pnpm', [...filters, 'install', '--frozen-lockfile'], { stdio: 'inherit' });
if (result.error) {
  throw result.error;
}
process.exit(result.status ?? 1);
